import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { auditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import { decideCuttings } from '../domain/bazis-cutting-choice';
import type { BazisOrderMaterial, BazisXbirFile, ParsedBazisOrder } from '../domain/bazis-order-document';
import type { PairingOrder, SourceRole } from '../domain/bazis-source-pairing';

export const BAZIS_AGENT_AUDIT_SOURCE = 'bazis_agent';
export const BAZIS_SAW_OUTBOX_AGGREGATE = 'bazis_saw_order';

export interface BazisAgentContext {
  agentId: string;
  machineName: string;
  isNewWorkshop: boolean;
  managerUserId: number | null;
  mode: 'normal' | 'pause_delivery' | 'disabled';
  requestId: string;
}

export interface SourceRow {
  sourceId: number;
  orderId: number;
  agentId: string;
  rootId: string;
  orderKey: string;
  role: SourceRole;
  partFingerprint: string | null;
  copyState: 'same' | 'differs' | null;
  attachBasis: 'own' | 'fingerprint' | 'successor' | 'manual';
  pairingBasis: 'auto' | 'manual' | null;
  pairingState: 'confirmed' | 'ambiguous' | null;
  latestRevisionNo: number;
}

export interface OrderRow {
  orderId: number;
  folderName: string;
  bazisOrderNumber: string | null;
  numberPrefix: string;
  numberValue: number | null;
  partFingerprint: string | null;
  orderDate: string;
  orderDateSource: 'received' | 'files';
  primarySourceId: number | null;
  mergedIntoOrderId: number | null;
  version: number;
}

export interface RevisionRow {
  revisionNo: number;
  revisionHash: string;
  receipt: Record<string, unknown>;
  bodyGzip: Buffer;
}

export interface AuditInput {
  event: string;
  entityId: number | string;
  entityType?: string;
  actor: { kind: 'agent'; agent: BazisAgentContext } | { kind: 'service'; userId: number | null; requestId: string }
    | { kind: 'user'; userId: number; username: string | null; role: string | null; requestId: string };
  source: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  diff?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  dims?: {
    orderId?: number | null; relatedOrderId?: number | null; sourceId?: number | null; revisionNo?: number | null;
    linkId?: number | null; onecSourceId?: number | null; onecRefKey?: string | null; clientId?: number | null;
    agentId?: string | null; correlationId?: string | null; cause?: Record<string, unknown> | null;
  };
}

/** A person's choice of the cutting that counts for a material folder. */
export interface ManualCuttingChoice { orderId: number; folder: string; materialKey: string; chosenBy: number | null; chosenAt: Date }

/** The cutting that counts for a material folder holding several of them. */
export interface CuttingState { folder: string; activeMaterialKey: string; basis: 'auto' | 'manual' }

export interface OutboxEnvelope {
  requestId: string;
  actor: 'agent' | 'user' | 'service';
  actorUserId: number | null;
  /** The agent whose request caused the event (it may differ from the agent owning the source). */
  agentId?: string | null;
  correlationId?: string | null;
  /** Where the change came from; the agent intake when not given. */
  source?: string;
}

/** The envelope of an event an agent request caused. */
export const agentEnvelope = (agent: BazisAgentContext): OutboxEnvelope =>
  ({ requestId: agent.requestId, actor: 'agent', actorUserId: null, agentId: agent.agentId });

const SOURCE_COLUMNS = `s.bazis_saw_order_source_id AS "sourceId", s.bazis_saw_order_id AS "orderId", s.agent_id AS "agentId",
  s.root_id AS "rootId", s.order_key AS "orderKey", s.role, s.part_fingerprint AS "partFingerprint",
  s.copy_state AS "copyState", s.attach_basis AS "attachBasis", s.pairing_basis AS "pairingBasis",
  s.pairing_state AS "pairingState", s.latest_revision_no AS "latestRevisionNo"`;

const ORDER_COLUMNS = `o.bazis_saw_order_id AS "orderId", o.folder_name AS "folderName",
  o.bazis_order_number AS "bazisOrderNumber", o.number_prefix AS "numberPrefix", o.number_value AS "numberValue",
  o.part_fingerprint AS "partFingerprint", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
  o.order_date_source AS "orderDateSource", o.primary_source_id AS "primarySourceId",
  o.merged_into_order_id AS "mergedIntoOrderId", o.version`;

/**
 * A source (alias `s`) whose stored cutting files must be taken again from its latest revision: they come from an
 * older revision, or were written without the label numbers of the parts (`part_labels` NULL — a backend older
 * than migration 309 wrote the row; this backend always writes an array, empty when there are no labels).
 */
const SOURCE_FILES_LAG = `(s.files_revision_no IS DISTINCT FROM s.latest_revision_no
  OR EXISTS (SELECT 1 FROM bazis_saw_order_source_files lf
              WHERE lf.bazis_saw_order_source_id = s.bazis_saw_order_source_id AND lf.part_labels IS NULL))`;

const toInt = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

function mapOrder(row: Record<string, unknown>): OrderRow {
  return { ...(row as unknown as OrderRow), orderId: Number(row.orderId), numberValue: toInt(row.numberValue),
    primarySourceId: toInt(row.primarySourceId), mergedIntoOrderId: toInt(row.mergedIntoOrderId), version: Number(row.version) };
}

function mapSource(row: Record<string, unknown>): SourceRow {
  return { ...(row as unknown as SourceRow), sourceId: Number(row.sourceId), orderId: Number(row.orderId),
    latestRevisionNo: Number(row.latestRevisionNo) };
}

/** SQL of the «Заказы Базис-распила» intake. Every method takes the caller's client: the caller owns the transaction. */
@Injectable()
export class PgBazisSawRepository {
  constructor(@Inject(DatabaseService) readonly db: DatabaseService) {}

  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.db.transaction(handler);
  }

  /**
   * Serializes everything that decides which order a folder name belongs to. Taken by every revision upload — for
   * a known key too: under it the fields the candidate search reads (sets of parts, their history, the sources of
   * an order) change, and under it the candidates are searched.
   */
  async lockFolderName(tx: DatabaseClient, folderName: string): Promise<void> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('bazis_saw:name:' || lower($1), 0))`, [folderName]);
  }

  /** Every live order of the folder name, locked in id order (the one lock order of the intake). */
  async lockOrdersOfName(tx: DatabaseClient, folderName: string): Promise<OrderRow[]> {
    const result = await tx.query(
      `SELECT ${ORDER_COLUMNS} FROM bazis_saw_orders o
        WHERE lower(o.folder_name) = lower($1) AND o.merged_into_order_id IS NULL
        ORDER BY o.bazis_saw_order_id FOR UPDATE`, [folderName]);
    return result.rows.map(mapOrder);
  }

  async lockOrder(tx: DatabaseClient, orderId: number): Promise<OrderRow | null> {
    const result = await tx.query(
      `SELECT ${ORDER_COLUMNS} FROM bazis_saw_orders o WHERE o.bazis_saw_order_id = $1 FOR UPDATE`, [orderId]);
    return result.rows[0] ? mapOrder(result.rows[0]) : null;
  }

  async findSource(tx: DatabaseClient, agentId: string, rootId: string, orderKey: string, lock = false): Promise<SourceRow | null> {
    const result = await tx.query(
      `SELECT ${SOURCE_COLUMNS} FROM bazis_saw_order_sources s
        WHERE s.agent_id = $1 AND s.root_id = $2 AND s.order_key = $3${lock ? ' FOR UPDATE' : ''}`,
      [agentId, rootId, orderKey]);
    return result.rows[0] ? mapSource(result.rows[0]) : null;
  }

  /** Working sources of the given orders (a source replaced by its successor is history). */
  async activeSources(tx: DatabaseClient, orderIds: readonly number[]): Promise<SourceRow[]> {
    if (orderIds.length === 0) return [];
    const result = await tx.query(
      `SELECT ${SOURCE_COLUMNS} FROM bazis_saw_order_sources s
        WHERE s.bazis_saw_order_id = ANY($1::bigint[]) AND s.replaced_by_source_id IS NULL
        ORDER BY s.bazis_saw_order_source_id`, [orderIds]);
    return result.rows.map(mapSource);
  }

  /**
   * The source of an agent this agent replaced (the same computer registered again), for the same catalog and
   * folder: the new key takes its place in the same order. Follows the whole chain of replacements.
   */
  async findPredecessorSource(tx: DatabaseClient, agentId: string, rootId: string, orderKey: string): Promise<SourceRow | null> {
    const result = await tx.query(
      `WITH RECURSIVE chain AS (
         SELECT a.agent_id FROM bazis_agents a WHERE a.superseded_by = $1 AND a.revoked_reason = 'superseded'
         UNION
         SELECT a.agent_id FROM bazis_agents a JOIN chain c ON a.superseded_by = c.agent_id
          WHERE a.revoked_reason = 'superseded'
       )
       SELECT ${SOURCE_COLUMNS} FROM bazis_saw_order_sources s
         JOIN chain USING (agent_id)
         JOIN bazis_saw_orders o ON o.bazis_saw_order_id = s.bazis_saw_order_id AND o.merged_into_order_id IS NULL
        WHERE s.root_id = $2 AND s.order_key = $3 AND s.replaced_by_source_id IS NULL
        ORDER BY s.bazis_saw_order_source_id DESC LIMIT 1`, [agentId, rootId, orderKey]);
    return result.rows[0] ? mapSource(result.rows[0]) : null;
  }

  /** What the pairing rules need about the orders of one folder name (already locked by the caller). */
  async pairingState(tx: DatabaseClient, orders: readonly OrderRow[]): Promise<PairingOrder[]> {
    const ids = orders.map((order) => order.orderId);
    if (ids.length === 0) return [];
    // One client, one query at a time.
    const sources = await this.activeSources(tx, ids);
    // With the sources an earlier merge left on the orders merged into a live one: their history is that order's.
    const history = await tx.query<{ orderId: string; fingerprint: string }>(
      `SELECT DISTINCT COALESCE(o.merged_into_order_id, o.bazis_saw_order_id) AS "orderId", r.part_fingerprint AS fingerprint
         FROM bazis_saw_order_revisions r
         JOIN bazis_saw_order_sources s USING (bazis_saw_order_source_id)
         JOIN bazis_saw_orders o ON o.bazis_saw_order_id = s.bazis_saw_order_id
        WHERE (o.bazis_saw_order_id = ANY($1::bigint[]) OR o.merged_into_order_id = ANY($1::bigint[]))
          AND r.part_fingerprint IS NOT NULL`, [ids]);
    const manual = await tx.query<{ orderId: string }>(
      `SELECT bazis_saw_order_id AS "orderId" FROM bazis_saw_order_onec_links
        WHERE bazis_saw_order_id = ANY($1::bigint[]) AND removed_at IS NULL AND origin = 'manual'`, [ids]);
    const manualIds = new Set(manual.rows.map((row) => Number(row.orderId)));
    return orders.map((order) => ({
      orderId: order.orderId,
      orderDay: dayNumber(order.orderDate),
      sources: sources.filter((source) => source.orderId === order.orderId).map((source) => ({
        sourceId: source.sourceId, role: source.role, fingerprint: source.partFingerprint,
        pairingBasis: source.pairingBasis, pairingState: source.pairingState,
      })),
      history: new Set(history.rows.filter((row) => Number(row.orderId) === order.orderId).map((row) => row.fingerprint)),
      hasManualOnecDecision: manualIds.has(order.orderId),
    }));
  }

  async insertOrder(tx: DatabaseClient, order: ParsedBazisOrder, orderDate: { date: string; source: 'received' | 'files' }): Promise<number> {
    const result = await tx.query<{ id: string }>(
      `INSERT INTO bazis_saw_orders (folder_name, bazis_order_number, order_number_base, order_number_suffix,
                                     number_prefix, number_value, part_fingerprint, totals, material_count,
                                     order_date, order_date_source, order_created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::date, $11, COALESCE($12::timestamptz, now()))
       RETURNING bazis_saw_order_id AS id`,
      [order.orderKey, order.bazisOrderNumber, order.orderNumberBase, order.orderNumberSuffix, order.numberPrefix,
        order.numberValue, order.partFingerprint, JSON.stringify(order.totals), order.materials.length,
        orderDate.date, orderDate.source, order.filesModifiedMin ? order.filesModifiedMin.toISOString() : null]);
    return Number(result.rows[0]!.id);
  }

  async insertSource(
    tx: DatabaseClient,
    input: { orderId: number; agentId: string; rootId: string; orderKey: string; role: SourceRole;
      attachBasis: SourceRow['attachBasis']; pairingBasis?: SourceRow['pairingBasis']; pairingState?: SourceRow['pairingState'] },
  ): Promise<SourceRow> {
    const result = await tx.query(
      `INSERT INTO bazis_saw_order_sources AS s (bazis_saw_order_id, agent_id, root_id, order_key, role, attach_basis,
                                                 pairing_basis, pairing_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${SOURCE_COLUMNS}`,
      [input.orderId, input.agentId, input.rootId, input.orderKey, input.role, input.attachBasis,
        input.pairingBasis ?? null, input.pairingState ?? null]);
    return mapSource(result.rows[0]!);
  }

  /** The receipt of a stored revision, as answered once the revision has settled in its order. */
  async updateReceipt(tx: DatabaseClient, sourceId: number, revisionNo: number, receipt: Record<string, unknown>): Promise<void> {
    await tx.query(
      `UPDATE bazis_saw_order_revisions SET receipt = $3::jsonb WHERE bazis_saw_order_source_id = $1 AND revision_no = $2`,
      [sourceId, revisionNo, JSON.stringify(receipt)]);
  }

  async markReplaced(tx: DatabaseClient, sourceId: number, replacedBy: number): Promise<void> {
    await tx.query(`UPDATE bazis_saw_order_sources SET replaced_by_source_id = $2 WHERE bazis_saw_order_source_id = $1`,
      [sourceId, replacedBy]);
  }

  async findRevision(tx: DatabaseClient, sourceId: number, revisionNo: number): Promise<RevisionRow | null> {
    const result = await tx.query<{ revisionNo: number; revisionHash: string; receipt: Record<string, unknown>; bodyGzip: Buffer }>(
      `SELECT revision_no AS "revisionNo", revision_hash AS "revisionHash", receipt, body_gzip AS "bodyGzip"
         FROM bazis_saw_order_revisions WHERE bazis_saw_order_source_id = $1 AND revision_no = $2`, [sourceId, revisionNo]);
    return result.rows[0] ?? null;
  }

  /** The manual cutting choices of the given orders, as they are now. */
  async cuttingChoicesOf(tx: DatabaseClient, orderIds: readonly number[]): Promise<ManualCuttingChoice[]> {
    if (orderIds.length === 0) return [];
    const result = await tx.query<{ orderId: string; folder: string; materialKey: string; chosenBy: string | null; chosenAt: Date }>(
      `SELECT bazis_saw_order_id AS "orderId", cutting_folder AS folder, material_key AS "materialKey",
              chosen_by AS "chosenBy", chosen_at AS "chosenAt"
         FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = ANY($1::bigint[]) ORDER BY 1, 2`, [orderIds]);
    return result.rows.map((row) => ({ ...row, orderId: Number(row.orderId), chosenBy: row.chosenBy === null ? null : Number(row.chosenBy) }));
  }

  /** The live order an order is now: itself, or the one it was merged into. */
  async liveOrderOf(tx: DatabaseClient, orderId: number): Promise<number | null> {
    const result = await tx.query<{ id: string }>(
      `SELECT COALESCE(merged_into_order_id, bazis_saw_order_id) AS id FROM bazis_saw_orders WHERE bazis_saw_order_id = $1`, [orderId]);
    return result.rows[0] ? Number(result.rows[0].id) : null;
  }

  /**
   * Puts a manual cutting choice on a live order when it applies there by the rule of `decideCuttings`: the chosen
   * cutting is in the folder and the folder has more than one cutting. `replace` — the choice wins over one the order
   * holds for the folder now (its own earlier choice over one carried in from a merged order). Returns the choice it
   * replaced (`replaced`), or whether it was put at all.
   */
  async restoreCuttingChoice(
    tx: DatabaseClient, orderId: number, choice: ManualCuttingChoice, replace: boolean,
  ): Promise<{ put: boolean; replaced: string | null }> {
    const applies = await tx.query<{ n: string }>(
      `SELECT count(*) AS n FROM bazis_saw_order_materials
        WHERE bazis_saw_order_id = $1 AND cutting_folder = $2
       HAVING count(*) > 1 AND bool_or(material_key = $3)`, [orderId, choice.folder, choice.materialKey]);
    if (!applies.rows.length) return { put: false, replaced: null };
    const held = await tx.query<{ materialKey: string }>(
      `SELECT material_key AS "materialKey" FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1 AND cutting_folder = $2`,
      [orderId, choice.folder]);
    const current = held.rows[0]?.materialKey ?? null;
    if (current === choice.materialKey || (current !== null && !replace)) return { put: false, replaced: null };
    await tx.query(
      `INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (bazis_saw_order_id, cutting_folder)
       DO UPDATE SET material_key = EXCLUDED.material_key, chosen_by = EXCLUDED.chosen_by, chosen_at = EXCLUDED.chosen_at`,
      [orderId, choice.folder, choice.materialKey, choice.chosenBy, choice.chosenAt]);
    return { put: true, replaced: current };
  }

  /** The latest revision of each given source: its body and when it arrived. */
  async latestRevisions(tx: DatabaseClient, sourceIds: readonly number[]): Promise<Map<number, { bodyGzip: Buffer; receivedAt: Date }>> {
    if (sourceIds.length === 0) return new Map();
    const result = await tx.query<{ sourceId: string; bodyGzip: Buffer; receivedAt: Date }>(
      `SELECT DISTINCT ON (bazis_saw_order_source_id) bazis_saw_order_source_id AS "sourceId", body_gzip AS "bodyGzip",
              received_at AS "receivedAt"
         FROM bazis_saw_order_revisions WHERE bazis_saw_order_source_id = ANY($1::bigint[])
        ORDER BY bazis_saw_order_source_id, revision_no DESC`, [sourceIds]);
    return new Map(result.rows.map((row) => [Number(row.sourceId), { bodyGzip: row.bodyGzip, receivedAt: new Date(row.receivedAt) }]));
  }

  async latestRevisionBody(tx: DatabaseClient, sourceId: number): Promise<Buffer | null> {
    const result = await tx.query<{ bodyGzip: Buffer }>(
      `SELECT body_gzip AS "bodyGzip" FROM bazis_saw_order_revisions
        WHERE bazis_saw_order_source_id = $1 ORDER BY revision_no DESC LIMIT 1`, [sourceId]);
    return result.rows[0]?.bodyGzip ?? null;
  }

  async insertRevision(
    tx: DatabaseClient,
    input: { sourceId: number; revisionNo: number; revisionHash: string; contentSha256: string; partFingerprint: string | null;
      body: Buffer; uncompressedSize: number; receipt: Record<string, unknown>; requestId: string },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO bazis_saw_order_revisions (bazis_saw_order_source_id, revision_no, revision_hash, content_sha256,
                                              part_fingerprint, body_gzip, uncompressed_size, receipt, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [input.sourceId, input.revisionNo, input.revisionHash, input.contentSha256, input.partFingerprint, input.body,
        input.uncompressedSize, JSON.stringify(input.receipt), input.requestId]);
    await tx.query(
      `UPDATE bazis_saw_order_sources SET latest_revision_no = $2, part_fingerprint = $3, last_seen_at = now()
        WHERE bazis_saw_order_source_id = $1`, [input.sourceId, input.revisionNo, input.partFingerprint]);
  }

  /**
   * The cutting files of a source as of its revision: the whole set is replaced, and the source remembers the
   * revision the set was taken from (a source whose mark lags behind its latest revision is filled in later).
   */
  async replaceSourceFiles(tx: DatabaseClient, sourceId: number, revisionNo: number, files: readonly BazisXbirFile[]): Promise<void> {
    await tx.query(`DELETE FROM bazis_saw_order_source_files WHERE bazis_saw_order_source_id = $1`, [sourceId]);
    if (files.length > 0) {
      await tx.query(
        // The label numbers go as one JSON text per file: unnest() cannot take an array of arrays of unequal length.
        `INSERT INTO bazis_saw_order_source_files (bazis_saw_order_source_id, relative_path, sha256, material_key, part_labels)
         SELECT $1, f.path, f.sha256, f.material_key,
                ARRAY(SELECT jsonb_array_elements_text(f.labels::jsonb)::int ORDER BY 1)
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS f(path, sha256, material_key, labels)`,
        [sourceId, files.map((file) => file.relativePath), files.map((file) => file.sha256), files.map((file) => file.materialKey),
          files.map((file) => JSON.stringify(file.partLabels))]);
    }
    await tx.query(`UPDATE bazis_saw_order_sources SET files_revision_no = $2 WHERE bazis_saw_order_source_id = $1`, [sourceId, revisionNo]);
  }

  /**
   * Sources whose cutting files were not taken from their latest revision yet (received before the files were
   * kept), or were taken without the label numbers of the parts (by a backend older than migration 309).
   */
  async sourcesWithoutFiles(limit: number): Promise<number[]> {
    const result = await this.db.query<{ id: string }>(
      `SELECT s.bazis_saw_order_source_id AS id FROM bazis_saw_order_sources s
        WHERE s.latest_revision_no > 0 AND ${SOURCE_FILES_LAG}
        ORDER BY s.bazis_saw_order_source_id LIMIT $1`, [limit]);
    return result.rows.map((row) => Number(row.id));
  }

  /** The latest revision of a lagging source with its stored document, read without any lock. */
  async laggingSourceDocument(sourceId: number): Promise<{ revisionNo: number; bodyGzip: Buffer | null } | null> {
    const result = await this.db.query<{ revisionNo: number; bodyGzip: Buffer | null }>(
      `SELECT s.latest_revision_no AS "revisionNo", r.body_gzip AS "bodyGzip"
         FROM bazis_saw_order_sources s
         LEFT JOIN bazis_saw_order_revisions r ON r.bazis_saw_order_source_id = s.bazis_saw_order_source_id
                                              AND r.revision_no = s.latest_revision_no
        WHERE s.bazis_saw_order_source_id = $1 AND s.latest_revision_no > 0
          AND ${SOURCE_FILES_LAG}`, [sourceId]);
    return result.rows[0] ?? null;
  }

  /**
   * Writes the files taken from `revisionNo` only if that is still the latest revision of the source and its files
   * still lag behind: a revision that arrived meanwhile has already written its own. The lock is held for the
   * write alone, the document was unpacked before it.
   */
  async writeLaggingSourceFiles(tx: DatabaseClient, sourceId: number, revisionNo: number, files: readonly BazisXbirFile[]): Promise<boolean> {
    const source = await tx.query<{ latest: number; lagging: boolean }>(
      `SELECT s.latest_revision_no AS latest, ${SOURCE_FILES_LAG} AS lagging FROM bazis_saw_order_sources s
        WHERE s.bazis_saw_order_source_id = $1 FOR UPDATE OF s`, [sourceId]);
    const row = source.rows[0];
    if (!row || row.latest !== revisionNo || !row.lagging) return false;
    await this.replaceSourceFiles(tx, sourceId, revisionNo, files);
    return true;
  }

  /** Order fields and materials from a document of its primary source. Returns what changed for the audit diff. */
  async applyPrimaryDocument(
    tx: DatabaseClient, orderId: number, order: ParsedBazisOrder, primarySourceId: number, seen = true,
  ): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }> {
    const before = await this.orderSnapshot(tx, orderId);
    // The order date follows the file times once the agent sends them; a received-date order keeps its first day.
    const filesDate = order.filesModifiedMin ? order.filesModifiedMin.toISOString().slice(0, 10) : null;
    await tx.query(
      `UPDATE bazis_saw_orders SET
         bazis_order_number = $2, order_number_base = $3, order_number_suffix = $4, number_prefix = $5,
         number_value = $6, part_fingerprint = $7, totals = $8::jsonb, material_count = $9,
         order_date = COALESCE($10::date, order_date),
         order_date_source = CASE WHEN $10::date IS NULL THEN order_date_source ELSE 'files' END,
         order_created_at = COALESCE($12::timestamptz, order_created_at),
         primary_source_id = $11, last_seen_at = CASE WHEN $13::boolean THEN now() ELSE last_seen_at END, version = version + 1
       WHERE bazis_saw_order_id = $1`,
      [orderId, order.bazisOrderNumber, order.orderNumberBase, order.orderNumberSuffix, order.numberPrefix,
        order.numberValue, order.partFingerprint, JSON.stringify(order.totals), order.materials.length, filesDate,
        primarySourceId, order.filesModifiedMin ? order.filesModifiedMin.toISOString() : null, seen]);
    await tx.query(`DELETE FROM bazis_saw_order_materials WHERE bazis_saw_order_id = $1`, [orderId]);
    let position = 0;
    for (const material of order.materials) {
      position += 1;
      await this.insertMaterial(tx, orderId, position, material);
    }
    // Several cuttings of one material: only the active ones count in the number of materials and the totals.
    await this.recomputeCuttings(tx, orderId);
    return { before, after: await this.orderSnapshot(tx, orderId) };
  }

  private async insertMaterial(tx: DatabaseClient, orderId: number, position: number, material: BazisOrderMaterial): Promise<void> {
    const variant = material.cuttingVariant ?? null;
    const modified = variant?.modifiedUtc ? Date.parse(variant.modifiedUtc) : Number.NaN;
    await tx.query(
      `INSERT INTO bazis_saw_order_materials (bazis_saw_order_id, position, material_key, name, article, thickness,
                                              sheet_length, sheet_width, sheets_used, sheets_area_m2, parts_area_m2,
                                              waste_percent, cut_length_m, part_count, piece_count,
                                              cutting_folder, cutting_source_file, cutting_modified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
      [orderId, position, material.materialKey, material.name ?? null, material.article ?? null, material.thickness ?? null,
        material.sheetLength ?? null, material.sheetWidth ?? null, material.sheetsUsed ?? null, material.sheetsAreaM2 ?? null,
        material.partsAreaM2 ?? null, material.wastePercent ?? null, material.cutLengthM ?? null, material.partCount ?? null,
        material.pieceCount ?? null, variant?.folder ?? null, variant?.sourceFile ?? null,
        Number.isFinite(modified) ? new Date(modified).toISOString() : null]);
  }

  /**
   * Decides which cuttings of the order count (see `decideCuttings`) and writes the result: the marks on the
   * materials and the number of active materials. A stored choice whose cutting is no longer in its folder is
   * removed here, so a saved choice and the cutting that counts never disagree. Called after the materials are
   * rebuilt, after a merge and after a person changes a choice: every path ends in the same state.
   */
  async recomputeCuttings(tx: DatabaseClient, orderId: number): Promise<CuttingState[]> {
    const rows = await tx.query<{
      id: string; materialKey: string; folder: string | null; modifiedAt: Date | null; isActive: boolean; basis: 'auto' | 'manual' | null;
    }>(
      `SELECT bazis_saw_order_material_id AS id, material_key AS "materialKey", cutting_folder AS folder,
              cutting_modified_at AS "modifiedAt", is_active AS "isActive", active_basis AS basis
         FROM bazis_saw_order_materials WHERE bazis_saw_order_id = $1 ORDER BY position`, [orderId]);
    const choices = await tx.query<{ folder: string; materialKey: string }>(
      `SELECT cutting_folder AS folder, material_key AS "materialKey" FROM bazis_saw_order_cutting_choices
        WHERE bazis_saw_order_id = $1`, [orderId]);
    const decisions = decideCuttings(
      rows.rows.map((row) => ({ materialKey: row.materialKey, folder: row.folder, modifiedAt: row.modifiedAt ? new Date(row.modifiedAt).toISOString() : null })),
      new Map(choices.rows.map((row) => [row.folder, row.materialKey])));
    const decided = rows.rows.map((row, index) => ({ ...row, isActive: decisions[index]!.isActive, basis: decisions[index]!.basis,
      changed: row.isActive !== decisions[index]!.isActive || row.basis !== decisions[index]!.basis }));
    for (const row of decided.filter((item) => item.changed)) {
      await tx.query(`UPDATE bazis_saw_order_materials SET is_active = $2, active_basis = $3 WHERE bazis_saw_order_material_id = $1`,
        [row.id, row.isActive, row.basis]);
    }
    const states = decided.filter((row) => row.isActive && row.basis !== null)
      .map((row) => ({ folder: row.folder!, activeMaterialKey: row.materialKey, basis: row.basis! }));
    // A choice applies only when it names the cutting that counts on the manual basis; anything else is stale.
    const applied = new Set(states.filter((state) => state.basis === 'manual').map((state) => state.folder));
    const stale = choices.rows.filter((choice) => !applied.has(choice.folder)).map((choice) => choice.folder);
    if (stale.length) {
      await tx.query(`DELETE FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1 AND cutting_folder = ANY($2::text[])`,
        [orderId, stale]);
    }
    await tx.query(`UPDATE bazis_saw_orders SET material_count = $2 WHERE bazis_saw_order_id = $1`,
      [orderId, decided.filter((row) => row.isActive).length]);
    return states;
  }

  /** The cutting a person chose for the folder, or null when the latest one is taken automatically. */
  async storedCuttingChoice(tx: DatabaseClient, orderId: number, folder: string): Promise<string | null> {
    const result = await tx.query<{ materialKey: string }>(
      `SELECT material_key AS "materialKey" FROM bazis_saw_order_cutting_choices
        WHERE bazis_saw_order_id = $1 AND cutting_folder = $2`, [orderId, folder]);
    return result.rows[0]?.materialKey ?? null;
  }

  /**
   * A merged order hands its manual choices to the order it joined. The receiving order keeps its own choice for a
   * folder; a handed choice whose cutting the receiving order does not have is dropped by the recompute. Returns
   * what was taken over and what was left behind, for the audit of the merge.
   */
  async carryCuttingChoices(
    tx: DatabaseClient, fromOrderId: number, toOrderId: number,
  ): Promise<{ carried: { folder: string; materialKey: string }[]; dropped: { folder: string; materialKey: string }[] }> {
    const taken = await tx.query<{ folder: string; materialKey: string }>(
      `INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by, chosen_at)
       SELECT $2, c.cutting_folder, c.material_key, c.chosen_by, c.chosen_at
         FROM bazis_saw_order_cutting_choices c WHERE c.bazis_saw_order_id = $1
       ON CONFLICT (bazis_saw_order_id, cutting_folder) DO NOTHING
       RETURNING cutting_folder AS folder, material_key AS "materialKey"`, [fromOrderId, toOrderId]);
    const own = await tx.query<{ folder: string; materialKey: string }>(
      `DELETE FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1
       RETURNING cutting_folder AS folder, material_key AS "materialKey"`, [fromOrderId]);
    if (!own.rows.length) return { carried: [], dropped: [] };
    await this.recomputeCuttings(tx, toOrderId);
    const left = await tx.query<{ folder: string; materialKey: string }>(
      `SELECT cutting_folder AS folder, material_key AS "materialKey" FROM bazis_saw_order_cutting_choices
        WHERE bazis_saw_order_id = $1`, [toOrderId]);
    const same = (a: { folder: string; materialKey: string }, b: { folder: string; materialKey: string }) =>
      a.folder === b.folder && a.materialKey === b.materialKey;
    const carried = taken.rows.filter((row) => left.rows.some((kept) => same(kept, row)));
    return { carried, dropped: own.rows.filter((row) => !carried.some((kept) => same(kept, row))) };
  }

  /** The cuttings of one material folder of the order (two or more when there is something to choose). */
  async cuttingsOfFolder(tx: DatabaseClient, orderId: number, folder: string): Promise<string[]> {
    const result = await tx.query<{ materialKey: string }>(
      `SELECT material_key AS "materialKey" FROM bazis_saw_order_materials
        WHERE bazis_saw_order_id = $1 AND cutting_folder = $2 ORDER BY position`, [orderId, folder]);
    return result.rows.map((row) => row.materialKey);
  }

  /** `materialKey = null` takes the manual choice back: the latest cutting counts again. */
  async setCuttingChoice(tx: DatabaseClient, orderId: number, folder: string, materialKey: string | null, userId: number): Promise<void> {
    if (materialKey === null) {
      await tx.query(`DELETE FROM bazis_saw_order_cutting_choices WHERE bazis_saw_order_id = $1 AND cutting_folder = $2`, [orderId, folder]);
      return;
    }
    await tx.query(
      `INSERT INTO bazis_saw_order_cutting_choices (bazis_saw_order_id, cutting_folder, material_key, chosen_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (bazis_saw_order_id, cutting_folder)
       DO UPDATE SET material_key = EXCLUDED.material_key, chosen_by = EXCLUDED.chosen_by, chosen_at = now()`,
      [orderId, folder, materialKey, userId]);
  }

  /** A change made by a person: the version moves, the time the agent last saw the folder does not. */
  async bumpOrderVersionByUser(tx: DatabaseClient, orderId: number): Promise<number> {
    const result = await tx.query<{ version: string }>(
      `UPDATE bazis_saw_orders SET version = version + 1 WHERE bazis_saw_order_id = $1 RETURNING version`, [orderId]);
    return Number(result.rows[0]!.version);
  }

  /** The business fields of an order, for audit before/after (no paths, no document body). */
  async orderSnapshot(tx: DatabaseClient, orderId: number): Promise<Record<string, unknown>> {
    const result = await tx.query(
      `SELECT o.bazis_order_number AS "bazisOrderNumber", o.number_prefix AS "numberPrefix",
              o.number_value AS "numberValue", to_char(o.order_date, 'YYYY-MM-DD') AS "orderDate",
              to_char(o.order_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "orderCreatedAt",
              o.material_count AS "materialCount", o.primary_source_id AS "primarySourceId", o.version,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('name', m.name, 'sheetsUsed', m.sheets_used) ORDER BY m.position)
                          FROM bazis_saw_order_materials m WHERE m.bazis_saw_order_id = o.bazis_saw_order_id), '[]'::jsonb) AS materials,
              -- Manual cutting choices: a revision that removes the chosen cutting drops the choice, and the audit shows it.
              COALESCE((SELECT jsonb_agg(jsonb_build_object('folder', c.cutting_folder, 'materialKey', c.material_key) ORDER BY c.cutting_folder)
                          FROM bazis_saw_order_cutting_choices c WHERE c.bazis_saw_order_id = o.bazis_saw_order_id), '[]'::jsonb) AS "cuttingChoices"
         FROM bazis_saw_orders o WHERE o.bazis_saw_order_id = $1`, [orderId]);
    const row = result.rows[0] ?? {};
    return { ...row, numberValue: toInt(row.numberValue), primarySourceId: toInt(row.primarySourceId) };
  }

  /** `seen` false — a change ERP made itself (the periodic pass): the version moves, the time the order was last seen does not. */
  async bumpOrderVersion(tx: DatabaseClient, orderId: number, seen = true): Promise<number> {
    const result = await tx.query<{ version: number }>(
      `UPDATE bazis_saw_orders SET version = version + 1, last_seen_at = CASE WHEN $2::boolean THEN now() ELSE last_seen_at END
        WHERE bazis_saw_order_id = $1
       RETURNING version`, [orderId, seen]);
    return Number(result.rows[0]!.version);
  }

  async setPrimary(tx: DatabaseClient, orderId: number, sourceId: number | null): Promise<void> {
    await tx.query(`UPDATE bazis_saw_orders SET primary_source_id = $2 WHERE bazis_saw_order_id = $1`, [orderId, sourceId]);
  }

  async updateSourcePairing(
    tx: DatabaseClient, sourceId: number,
    patch: { orderId?: number; attachBasis?: SourceRow['attachBasis']; pairingBasis?: SourceRow['pairingBasis'];
      pairingState?: SourceRow['pairingState']; copyState?: SourceRow['copyState'] },
  ): Promise<void> {
    await tx.query(
      `UPDATE bazis_saw_order_sources SET
         bazis_saw_order_id = COALESCE($2, bazis_saw_order_id),
         attach_basis = COALESCE($3, attach_basis),
         pairing_basis = CASE WHEN $4::boolean THEN $5 ELSE pairing_basis END,
         pairing_state = CASE WHEN $4::boolean THEN $6 ELSE pairing_state END,
         copy_state = CASE WHEN $7::boolean THEN $8 ELSE copy_state END
       WHERE bazis_saw_order_source_id = $1`,
      [sourceId, patch.orderId ?? null, patch.attachBasis ?? null,
        patch.pairingBasis !== undefined || patch.pairingState !== undefined, patch.pairingBasis ?? null,
        patch.pairingState ?? null, patch.copyState !== undefined, patch.copyState ?? null]);
  }

  /** Fingerprints of every revision of one source. */
  async sourceHistory(tx: DatabaseClient, sourceId: number): Promise<Set<string>> {
    const result = await tx.query<{ fingerprint: string }>(
      `SELECT DISTINCT part_fingerprint AS fingerprint FROM bazis_saw_order_revisions
        WHERE bazis_saw_order_source_id = $1 AND part_fingerprint IS NOT NULL`, [sourceId]);
    return new Set(result.rows.map((row) => row.fingerprint));
  }

  /**
   * Every source of an order, replaced ones too (the history of a computer goes with it), moves to another order.
   * The working ones are marked as joined by the set of parts; a copy's pairing is automatic and confirmed.
   * Returns every source that moved, the replaced ones marked.
   */
  async moveAllSources(
    tx: DatabaseClient, fromOrderId: number, toOrderId: number,
  ): Promise<Array<{ sourceId: number; active: boolean; previousOrderId: number }>> {
    const result = await tx.query<{ id: string; active: boolean; previous: string }>(
      `UPDATE bazis_saw_order_sources s
          SET bazis_saw_order_id = $2,
              attach_basis = CASE WHEN s.replaced_by_source_id IS NULL THEN 'fingerprint' ELSE s.attach_basis END,
              pairing_basis = CASE WHEN s.replaced_by_source_id IS NULL AND s.role = 'workshop_copy' THEN 'auto' ELSE s.pairing_basis END,
              pairing_state = CASE WHEN s.replaced_by_source_id IS NULL AND s.role = 'workshop_copy' THEN 'confirmed' ELSE s.pairing_state END
         FROM (SELECT p.bazis_saw_order_source_id AS id, p.bazis_saw_order_id AS previous FROM bazis_saw_order_sources p
                -- With the order, the replaced sources an earlier merge left on the orders merged into it (that merge
                -- moved only the working source): the whole history ends on the order that stays.
                WHERE p.bazis_saw_order_id = $1
                   OR (p.replaced_by_source_id IS NOT NULL AND p.bazis_saw_order_id IN (
                         SELECT o.bazis_saw_order_id FROM bazis_saw_orders o WHERE o.merged_into_order_id = $1))
                FOR UPDATE) prev
        WHERE s.bazis_saw_order_source_id = prev.id
        RETURNING s.bazis_saw_order_source_id AS id, s.replaced_by_source_id IS NULL AS active, prev.previous`, [fromOrderId, toOrderId]);
    return result.rows.map((row) => ({ sourceId: Number(row.id), active: row.active, previousOrderId: Number(row.previous) }))
      .sort((a, b) => a.sourceId - b.sourceId);
  }

  /**
   * Lower-cased folder names the periodic pass looks at: more than one live order, or a live order with an automatic
   * pairing the earlier rules left «не подтверждено».
   */
  /**
   * Names the periodic pass looks at. `everyOriginal` (the first pass after a start) adds every order the main source
   * is chosen among several sources of — more than one working original, or only copies and more than one: its
   * freshest version may be another one than the main source an earlier backend chose.
   */
  async namesToReconcile(everyOriginal = false): Promise<string[]> {
    const result = await this.db.query<{ name: string }>(
      `SELECT lower(folder_name) AS name FROM bazis_saw_orders WHERE merged_into_order_id IS NULL
        GROUP BY lower(folder_name) HAVING count(*) > 1
       UNION
       SELECT lower(o.folder_name) FROM bazis_saw_orders o
         JOIN bazis_saw_order_sources s ON s.bazis_saw_order_id = o.bazis_saw_order_id AND s.replaced_by_source_id IS NULL
        WHERE o.merged_into_order_id IS NULL AND s.pairing_basis = 'auto' AND s.pairing_state = 'ambiguous'
       UNION
       -- An order whose working folders hold different sets of parts: its main source and copy states are checked again.
       SELECT lower(o.folder_name) FROM bazis_saw_orders o
         JOIN bazis_saw_order_sources s ON s.bazis_saw_order_id = o.bazis_saw_order_id AND s.replaced_by_source_id IS NULL
        WHERE o.merged_into_order_id IS NULL
        GROUP BY o.bazis_saw_order_id, lower(o.folder_name)
       HAVING count(DISTINCT COALESCE(s.part_fingerprint, '')) > 1
           OR ($1::boolean AND (count(*) FILTER (WHERE s.role = 'intake') > 1
                                OR (count(*) FILTER (WHERE s.role = 'intake') = 0 AND count(*) > 1)))
        ORDER BY 1`, [everyOriginal]);
    return result.rows.map((row) => row.name);
  }

  async markMerged(tx: DatabaseClient, orderId: number, intoOrderId: number): Promise<{ closedAutoLinkId: number | null }> {
    await tx.query(
      `UPDATE bazis_saw_orders SET merged_into_order_id = $2, merged_at = now(), primary_source_id = NULL,
                                   version = version + 1 WHERE bazis_saw_order_id = $1`, [orderId, intoOrderId]);
    // Orders merged into this one earlier now point straight at the one that stays: everything that follows a merge
    // (the card of the board, the runs of its rules, a redirect of the card) looks one step only.
    await tx.query(
      `UPDATE bazis_saw_orders SET merged_into_order_id = $2 WHERE merged_into_order_id = $1`, [orderId, intoOrderId]);
    const link = await tx.query<{ id: string }>(
      `UPDATE bazis_saw_order_onec_links SET removed_at = now(), removed_reason = 'merged'
        WHERE bazis_saw_order_id = $1 AND removed_at IS NULL AND origin = 'auto'
        RETURNING bazis_saw_order_onec_link_id AS id`, [orderId]);
    await tx.query(`DELETE FROM bazis_saw_match_queue WHERE kind = 'order' AND key = $1`, [String(orderId)]);
    return { closedAutoLinkId: link.rows[0] ? Number(link.rows[0].id) : null };
  }

  /** A repeated signal bumps the generation: a row the worker has taken and that is signalled again is not lost. */
  async enqueueMatch(tx: DatabaseClient, kind: 'order' | 'onec_doc', key: string, cause: Record<string, unknown>): Promise<void> {
    await tx.query(
      `INSERT INTO bazis_saw_match_queue (kind, key, cause) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (kind, key) DO UPDATE SET generation = bazis_saw_match_queue.generation + 1,
                                             cause = EXCLUDED.cause, enqueued_at = now()`,
      [kind, key, JSON.stringify(cause)]);
  }

  /** Other live orders with the same set of parts: «возможный дубль» in the receipt. */
  async possibleDuplicates(tx: DatabaseClient, orderId: number, fingerprint: string | null): Promise<string[]> {
    if (!fingerprint) return [];
    const result = await tx.query<{ id: string }>(
      `SELECT bazis_saw_order_id AS id FROM bazis_saw_orders
        WHERE part_fingerprint = $2 AND bazis_saw_order_id <> $1 AND merged_into_order_id IS NULL
        ORDER BY bazis_saw_order_id LIMIT 20`, [orderId, fingerprint]);
    return result.rows.map((row) => String(row.id));
  }

  /** Of the given order ids, the live ones other than the order itself: a stored receipt answered again. */
  async liveOthers(tx: DatabaseClient, orderId: number, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const result = await tx.query<{ id: string }>(
      `SELECT bazis_saw_order_id AS id FROM bazis_saw_orders
        WHERE bazis_saw_order_id = ANY($1::bigint[]) AND bazis_saw_order_id <> $2 AND merged_into_order_id IS NULL
        ORDER BY bazis_saw_order_id`, [ids.filter((id) => /^\d{1,18}$/.test(id)), orderId]);
    return result.rows.map((row) => String(row.id));
  }

  async currentOrderIdOfSource(tx: DatabaseClient, sourceId: number): Promise<number> {
    const result = await tx.query<{ id: string }>(
      `SELECT bazis_saw_order_id AS id FROM bazis_saw_order_sources WHERE bazis_saw_order_source_id = $1`, [sourceId]);
    return Number(result.rows[0]!.id);
  }

  /** Audit row with its normalized dimensions, in the caller's transaction. */
  async audit(tx: DatabaseClient, input: AuditInput): Promise<string> {
    const actor = input.actor;
    const requestId = actor.kind === 'agent' ? actor.agent.requestId : actor.requestId;
    const auditId = await auditService.record(tx, {
      event: input.event,
      entityType: input.entityType ?? 'bazis_saw_order',
      entityId: input.entityId,
      actorUserId: actor.kind === 'agent' ? null : actor.userId,
      actorUsername: actor.kind === 'agent' ? `bazis-agent:${actor.agent.machineName}` : actor.kind === 'user' ? actor.username : null,
      actorRole: actor.kind === 'user' ? actor.role : null,
      requestId,
      source: input.source,
      before: input.before ?? null,
      after: input.after ?? null,
      diff: input.diff ?? null,
      metadata: { ...(input.metadata ?? {}), correlationId: input.dims?.correlationId ?? requestId },
    });
    await tx.query(
      `INSERT INTO bazis_saw_audit_links (audit_id, actor_kind, agent_id, bazis_saw_order_id, related_order_id,
                                          bazis_saw_order_source_id, revision_no, link_id, onec_source_id, onec_ref_key,
                                          client_id, request_id, correlation_id, cause)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
      [auditId, actor.kind, input.dims?.agentId ?? (actor.kind === 'agent' ? actor.agent.agentId : null),
        input.dims?.orderId ?? null, input.dims?.relatedOrderId ?? null, input.dims?.sourceId ?? null,
        input.dims?.revisionNo ?? null, input.dims?.linkId ?? null, input.dims?.onecSourceId ?? null,
        input.dims?.onecRefKey ?? null, input.dims?.clientId ?? null, requestId, input.dims?.correlationId ?? requestId,
        input.dims?.cause ? JSON.stringify(input.dims.cause) : null]);
    return auditId;
  }

  /**
   * A domain event for subscribers, written with the change. The key names the transition, so a repeated request
   * writes nothing and two different transitions never share a key.
   */
  async outbox(
    tx: DatabaseClient, eventType: string, idempotencyKey: string, orderId: number,
    payload: Record<string, unknown>, context: OutboxEnvelope,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
       VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT DO NOTHING`,
      [eventType, BAZIS_SAW_OUTBOX_AGGREGATE, String(orderId), JSON.stringify({
        eventId: randomUUID(), eventType, bazisSawOrderId: orderId, ...payload,
        actor: context.actor, actorUserId: context.actorUserId, actorAgentId: context.agentId ?? null,
        requestId: context.requestId, correlationId: context.correlationId ?? context.requestId,
        source: context.source ?? BAZIS_AGENT_AUDIT_SOURCE, occurredAt: new Date().toISOString(),
      }), idempotencyKey]);
  }
}

/** Days since the epoch of a `YYYY-MM-DD` date. */
export function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}
