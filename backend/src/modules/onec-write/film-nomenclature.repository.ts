import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { auditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/errors/api-error';
import { DatabaseService } from '../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { PermissionsService } from '../../permissions/permissions.service';
import { assertNotHeldByOnecWrite } from '../onec-agent/onec-write-reservation';
import type { WriteLinkInput, WriteLinkResult } from './onec-write-kind';

const SOURCE = 'erp_onec_write';
const LINK_COMMAND = 'film.nomenclature_link';

export interface NomenclatureItem {
  refKey1c: string;
  name: string;
  code: string | null;
  /** The ERP film already linked to this nomenclature (its name), or null. */
  linkedFilmName: string | null;
}

const UUID_KEY = `lower(m.source_key) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;
/** Nomenclature of the 1C copy that may be linked: not a folder, not marked for deletion, still in the source. */
const LIVE_ITEM = `m.entity_code = 'items' AND NOT m.deleted AND m.missing_in_source_at IS NULL
  AND COALESCE(m.data->>'IsFolder', 'false') <> 'true' AND COALESCE(m.data->>'DeletionMark', 'false') <> 'true'
  AND ${UUID_KEY}`;
/** The film `f` linked to the item `m`, by the unique index: a comparison as text reads every film for every item (seconds). */
const FILM_OF_ITEM = `f.ref_key_1c = CASE WHEN ${UUID_KEY} THEN m.source_key::uuid END`;
const ITEM_COLUMNS = `lower(m.source_key) AS ref, COALESCE(NULLIF(btrim(m.data->>'Description'), ''), '—') AS name,
  NULLIF(btrim(m.data->>'Code'), '') AS code,
  (SELECT f.film_name FROM films f WHERE ${FILM_OF_ITEM}) AS film_name`;
/** The comparison of 1C (`NAME_EXISTS`): the case and extra spaces do not matter. */
const plainName = (expr: string) => `lower(btrim(regexp_replace(coalesce(${expr}, ''), '\\s+', ' ', 'g')))`;

/** A 1C key anywhere in a text. */
const KEY_SHAPED = /[\s_:;,([{-]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}\]]?/gi;

interface ItemRow { ref: string; name: string; code: string | null; film_name: string | null }
const toItem = (row: ItemRow): NomenclatureItem => ({ refKey1c: row.ref, name: row.name, code: row.code, linkedFilmName: row.film_name });

/**
 * The link of a film to its 1C nomenclature (`films.ref_key_1c`): one nomenclature for a film, one film for a nomenclature.
 * Writers: the catalog import, the manual link of this class and the result of `nomenclature.create`.
 */
@Injectable()
export class FilmNomenclatureRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
  ) {}

  /** The same name in any group of the base (that is what 1C refuses too). */
  async sameName(db: DatabaseClient, sourceId: number, name: string): Promise<NomenclatureItem[]> {
    return (await db.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM onec_etl_mirror_rows m WHERE m.source_id = $1 AND ${LIVE_ITEM}
          AND ${plainName("m.data->>'Description'")} = ${plainName('$2::text')} ORDER BY 1 LIMIT 10`, [sourceId, name])).rows.map(toItem);
  }

  /** Everything the film may be compared with: the film group of the base when it is mapped, otherwise all nomenclature. */
  async filmItems(db: DatabaseClient, sourceId: number): Promise<NomenclatureItem[]> {
    return (await db.query<ItemRow>(
      `WITH g AS (SELECT lower(onec_ref::text) AS ref FROM onec_write_mappings WHERE source_id = $1 AND kind = 'film_group' AND erp_key = 'films:group' AND onec_ref IS NOT NULL)
       SELECT ${ITEM_COLUMNS} FROM onec_etl_mirror_rows m WHERE m.source_id = $1 AND ${LIVE_ITEM}
          AND (NOT EXISTS (SELECT 1 FROM g) OR lower(m.data->>'Parent_Key') IN (SELECT ref FROM g)
               OR EXISTS (SELECT 1 FROM films f WHERE ${FILM_OF_ITEM}))`, [sourceId])).rows.map(toItem);
  }

  /** Search for «Связать»: by name or code within the bases of the active agents. */
  async search(text: string): Promise<NomenclatureItem[]> {
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    return (await this.database.query<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM onec_etl_mirror_rows m WHERE ${LIVE_ITEM}
          AND m.source_id IN (SELECT source_id FROM onec_agents WHERE status = 'active')
          AND (m.data->>'Description' ILIKE $1 ESCAPE '\\' OR m.data->>'Code' ILIKE $1 ESCAPE '\\')
        ORDER BY 2, 1 LIMIT 30`, [like])).rows.map(toItem);
  }

  /**
   * What a linked film is linked to, in words. The item of the 1C copy; while the copy does not have it yet (created a
   * moment ago, the next read brings it) — the name and the code of ERP's own creation that 1C confirmed (a write closed by
   * a manual «Связать» names another object, so it is not used). Null: not linked or unknown.
   */
  async linkedItem(filmId: number): Promise<{ name: string; code: string | null } | null> {
    const row = (await this.database.query<{ name: string | null; code: string | null }>(
      `SELECT x.name, x.code FROM films f CROSS JOIN LATERAL (
          (SELECT NULLIF(btrim(m.data->>'Description'), '') AS name, NULLIF(btrim(m.data->>'Code'), '') AS code, 0 AS ord
             FROM onec_etl_mirror_rows m
            WHERE ${LIVE_ITEM} AND lower(m.source_key) = f.ref_key_1c::text
              AND m.source_id IN (SELECT source_id FROM onec_agents WHERE status = 'active')
            ORDER BY m.source_id LIMIT 1)
          UNION ALL
          (SELECT NULLIF(btrim(i.approved_payload->>'name'), ''), NULLIF(btrim(i.result_facts->>'objectCode'), ''), 1
             FROM onec_write_intents i
            WHERE i.entity_type = 'film' AND i.entity_id = f.film_id AND i.state = 'succeeded' AND i.result_ref = f.ref_key_1c
              AND i.result_facts->>'via' IN ('created', 'duplicate_key')
            ORDER BY i.updated_at DESC LIMIT 1)) x
        WHERE f.film_id = $1 AND f.ref_key_1c IS NOT NULL ORDER BY x.ord LIMIT 1`, [filmId])).rows[0];
    if (!row) return null;
    // Names and codes only: a value shaped like a 1C key (1C may answer with it in place of a code) never leaves the backend.
    // The key goes with the separators that led to it; a text without a key is returned as it is.
    const shown = (value: string | null) => (value === null ? null : value.replace(KEY_SHAPED, '').trim() || null);
    return { name: shown(row.name) ?? '—', code: shown(row.code) };
  }

  /** The row of the copy is held until the commit. `sourceId` null — any base of an active agent (a manual link). */
  async offers(tx: DatabaseClient, sourceId: number | null, ref: string): Promise<boolean> {
    return (await tx.query(
      `SELECT 1 FROM onec_etl_mirror_rows m WHERE ${LIVE_ITEM} AND lower(m.source_key) = $1
          AND CASE WHEN $2::bigint IS NULL THEN m.source_id IN (SELECT source_id FROM onec_agents WHERE status = 'active') ELSE m.source_id = $2 END
        FOR SHARE OF m`, [ref, sourceId])).rows.length > 0;
  }

  /**
   * «Связать» of a person: compare-and-swap on the link they saw, audited. Refused while a write of the film into 1C is
   * live (its result decides the link) and for an alias — the canonical film carries the link. The right is read again in
   * the transaction; a repeat with the same `Idempotency-Key` returns the first answer and changes nothing.
   */
  async setLink(filmId: number, refKey1c: string, expected: string | null, idempotencyKey: string, user: CurrentUser, context: { requestId: string; correlationId: string | null }): Promise<{ filmId: number; refKey1c: string }> {
    const ref = refKey1c.toLowerCase();
    const answer = { filmId, refKey1c: ref };
    return this.database.transaction(async (tx) => {
      await tx.query('SELECT version FROM permissions_state WHERE id = true FOR SHARE');
      const snapshot = await this.permissions.loadUserAuthorization(Number(user.id), tx);
      if (!snapshot?.isActive || !snapshot.permissions.includes('references.manage')) throw new ApiError(403, 'FORBIDDEN', 'Недостаточно прав для связи плёнки с 1С');
      if (await this.replayed(tx, idempotencyKey, Number(user.id), { filmId, ref, expected }, answer)) return answer;
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`film-nomenclature:${ref}`]);
      const film = (await tx.query<{ ref: string | null; canonical_film_id: string | null }>(
        'SELECT lower(ref_key_1c::text) AS ref, canonical_film_id FROM films WHERE film_id = $1 FOR NO KEY UPDATE', [filmId])).rows[0];
      if (!film) throw new ApiError(404, 'FILM_NOT_FOUND', 'Плёнка не найдена');
      if (film.ref === ref) return answer;
      await assertNotHeldByOnecWrite(tx, 'film', [filmId]);
      if (film.ref !== expected) throw new ApiError(409, 'FILM_NOMENCLATURE_CONFLICT', 'Связь плёнки с 1С уже изменена — обновите страницу');
      if (film.canonical_film_id !== null) throw new ApiError(422, 'FILM_IS_ALIAS', 'Это дубль другой плёнки — связь с 1С хранится у основной');
      if (!(await this.offers(tx, null, ref))) throw new ApiError(422, 'FILM_NOMENCLATURE_UNKNOWN', 'Такой номенклатуры 1С нет в загруженных данных');
      const linked = await this.write(tx, { id: filmId, refKey1c: ref, code: null, requestedBy: Number(user.id), intentId: null, commandId: null, ...context,
        actor: { id: user.id, username: user.username, role: user.role } }, film.ref, 'card');
      if (typeof linked === 'object') throw filmConflict(linked.conflict);
      return answer;
    });
  }

  /**
   * Claims the key of a click with its only possible answer: a concurrent repeat waits here for the first one, a refused
   * command rolls the claim back. True — the command was done before.
   */
  private async replayed(tx: DatabaseClient, idempotencyKey: string, userId: number, request: Record<string, unknown>, answer: Record<string, unknown>): Promise<boolean> {
    const key = `${LINK_COMMAND}:${userId}:${idempotencyKey}`;
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const claimed = await tx.query(
      `INSERT INTO command_idempotency_keys (idempotency_key, command_name, actor_user_id, entity_type, entity_id, request_hash, response_json, status, completed_at)
       VALUES ($1, $2, $3, 'film', $4, $5, $6::jsonb, 'completed', now()) ON CONFLICT (idempotency_key) DO NOTHING RETURNING 1`,
      [key, LINK_COMMAND, userId, String(answer.filmId), hash, JSON.stringify(answer)]);
    if (claimed.rows.length > 0) return false;
    const stored = (await tx.query<{ request_hash: string }>('SELECT request_hash FROM command_idempotency_keys WHERE idempotency_key = $1', [key])).rows[0];
    if (stored?.request_hash !== hash) throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'Ключ запроса уже использован для другой связи');
    return true;
  }

  /**
   * The link by the result of a write or by a person's «Разрешить», inside the caller's transaction (it holds the intent).
   * The nomenclature need not be in the copy yet: its ref came from 1C in a checked result.
   */
  async linkInTx(tx: TransactionClient, input: WriteLinkInput): Promise<WriteLinkResult> {
    const ref = input.refKey1c.toLowerCase();
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`film-nomenclature:${ref}`]);
    const film = (await tx.query<{ ref: string | null; canonical_film_id: string | null }>(
      'SELECT lower(ref_key_1c::text) AS ref, canonical_film_id FROM films WHERE film_id = $1 FOR NO KEY UPDATE', [input.id])).rows[0];
    if (!film) return { conflict: 'film_missing' };
    if (film.ref === ref) return 'already';
    if (film.canonical_film_id !== null) return { conflict: 'film_alias' };
    if (film.ref !== null && !(input.allowReplace && input.actor)) return { conflict: 'film_has_other' };
    return this.write(tx, { ...input, refKey1c: ref }, film.ref, input.actor ? 'erp_resolved' : 'erp_created');
  }

  private async write(
    tx: TransactionClient, input: Omit<WriteLinkInput, 'intentId'> & { intentId: string | null }, before: string | null, via: 'card' | 'erp_created' | 'erp_resolved',
  ): Promise<WriteLinkResult> {
    await tx.query('SAVEPOINT film_link');
    try {
      await tx.query('UPDATE films SET ref_key_1c = $2::uuid, edited_by = $3 WHERE film_id = $1', [input.id, input.refKey1c, input.requestedBy]);
    } catch (error) {
      // The unique index: another film holds this nomenclature (the catalog import does not take the advisory key).
      if ((error as { code?: string }).code !== '23505') throw error;
      await tx.query('ROLLBACK TO SAVEPOINT film_link');
      return { conflict: 'ref_taken' };
    }
    const auditId = await auditService.record(tx, {
      event: 'film.nomenclature_linked', entityType: 'film', entityId: input.id,
      actorUserId: input.actor ? Number(input.actor.id) : null, actorUsername: input.actor?.username ?? 'system:onec-write',
      actorRole: input.actor?.role ?? 'system', requestId: input.requestId, source: SOURCE, relatedUserId: input.requestedBy,
      relatedEntities: [{ entityType: 'film', entityId: input.id }],
      before: { refKey1c: before }, after: { refKey1c: input.refKey1c },
      metadata: { nomenclatureCode: input.code, via, intentId: input.intentId, commandId: input.commandId, correlationId: input.correlationId },
    });
    // The domain event of the change, in the same transaction; keyed by the audit row of this very change.
    const eventType = 'film.nomenclature_linked';
    await tx.query(`INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
      VALUES ($1, 'film', $2, $3::jsonb, $4) ON CONFLICT DO NOTHING`, [
      eventType, String(input.id), JSON.stringify({
        eventId: randomUUID(), eventType, filmId: input.id, refKey1cBefore: before, refKey1c: input.refKey1c, via, auditId,
        actorUserId: input.actor ? Number(input.actor.id) : null, requestId: input.requestId, correlationId: input.correlationId ?? input.requestId, source: SOURCE,
      }), `${eventType}:${input.id}:${auditId}`,
    ]);
    return 'linked';
  }
}

export function filmConflict(conflict: string): ApiError {
  if (conflict === 'ref_taken') return new ApiError(409, 'FILM_NOMENCLATURE_TAKEN', 'Эта номенклатура 1С уже связана с другой плёнкой');
  if (conflict === 'film_alias') return new ApiError(409, 'FILM_IS_ALIAS', 'Это дубль другой плёнки — связь с 1С хранится у основной');
  return new ApiError(409, 'FILM_NOMENCLATURE_CONFLICT', 'Плёнка уже связана с другой номенклатурой 1С');
}
