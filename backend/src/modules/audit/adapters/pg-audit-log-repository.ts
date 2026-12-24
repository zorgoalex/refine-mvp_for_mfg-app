import type { QueryResultRow } from 'pg';
import { BITRIX_AUDIT_PREDICATE, BITRIX_RECONCILE_EVENTS, bitrixClassificationSql, bitrixEventDefinition, isBitrixAuditEvent } from '../application/bitrix-audit-events';
import { BITRIX_OBJECT_IDS_SQL, BITRIX_REFS_SQL, BITRIX_REQUEST_ORDER_SQL } from '../application/bitrix-audit-identities';
import { sanitizeBitrixAudit } from '../application/bitrix-audit-sanitization';
import type { DatabaseClient } from '../../../database/database.types';
import { redactLogValue } from '../../../common/logging/redaction';
import { loadCutJobAuditIdentities } from '../../cut/adapters/cut-job-audit-identity';
import type {
  AuditFilterOptionsDto,
  AuditFilterOptionsResponseDto,
  AuditLogEventDto,
  AuditLogListResponseDto,
  AuditOrderFilterOptionDto,
  AuditOrderFilterOptionsResponseDto,
  AuditParticipantFilterOptionDto,
  AuditParticipantFilterOptionsResponseDto,
  AuditRelatedEntityFilterOptionDto,
  AuditUserFilterOptionDto,
} from '../dto/audit.dto';
import type {
  AuditFilterOptionsCommand,
  AuditLogFilters,
  AuditLogRepositoryPort,
  AuditLookupOptionsCommand,
  ListAuditCommand,
} from '../application/audit-query.types';
import {
  BUSINESS_HISTORY_EVENT_LIKE_PATTERNS,
  BUSINESS_HISTORY_EXCLUDED_EVENT_LIKE_PATTERNS,
  FINANCIAL_AUDIT_PREDICATE,
  PAYMENT_HISTORY_PREDICATE,
} from '../application/business-history-events';

const FILTER_OPTIONS_RECENT_LIMIT = 5000;
const FILTER_OPTION_LIMIT = 200;

interface CountRow extends QueryResultRow {
  total: number | string;
}
interface AuditRow extends QueryResultRow {
  bitrix_refs?: Array<{ type: string; id: string; identitySource: string }>;
  bitrix_current_order_id?: number | string | null;
  audit_id: string;
  event: string;
  entity_type: string | null;
  entity_id: string | null;
  entity_name: string | null;
  entity_detail_number: string | number | null;
  user_id: string | number | null;
  username: string | null;
  role: string | null;
  source: string | null;
  related_order_id: string | number | null;
  related_client_id: string | number | null;
  related_order_name: string | null;
  related_client_name: string | null;
  related_payment_id: string | number | null;
  related_deadline_id: string | number | null;
  related_production_event_id: string | number | null;
  related_user_id: string | number | null;
  related_user_name?: string | null;
  status_field: string | null;
  status_id: string | number | null;
  status_name: string | null;
  status_code: string | null;
  stage_code: string | null;
  request_id: string;
  ip_address: string | null;
  user_agent: string | null;
  before_json: unknown;
  after_json: unknown;
  diff_json: unknown;
  metadata_json: unknown;
  related_entities: unknown;
  created_at: string | Date;
}

interface StatusCommandAuditRow extends QueryResultRow {
  audit_id: string;
  event: string;
  status_field: string | null;
  status_id: string | number | null;
  status_name: string | null;
  status_code: string | null;
  before_json: unknown;
  after_json: unknown;
  diff_json: unknown;
}

interface StatusCatalogRow extends QueryResultRow {
  status_kind: 'order' | 'production';
  status_id: string | number;
  status_name: string;
  status_code: string | null;
}

interface AuditFilterOptionsRow extends QueryResultRow {
  events: unknown;
  entity_types: unknown;
  entity_ids: unknown;
  users: unknown;
  roles: unknown;
  sources: unknown;
  related_order_ids: unknown;
  related_client_ids: unknown;
  related_payment_ids: unknown;
  related_deadline_ids: unknown;
  related_production_event_ids: unknown;
  related_user_ids: unknown;
  related_entity_types: unknown;
  related_entities: unknown;
  request_ids: unknown;
}

interface AuditOrderOptionRow extends QueryResultRow {
  order_id: string | number;
  order_name: string;
}

interface AuditParticipantOptionRow extends QueryResultRow {
  user_id: string | number;
  username: string;
  role: string | null;
}

const SELECT_COLUMNS = `
  audit_log.audit_id, audit_log.event, audit_log.entity_type, audit_log.entity_id,
  COALESCE(
    CASE WHEN audit_log.entity_type = 'order' THEN entity_order.order_name END,
    CASE WHEN audit_log.entity_type = 'client' THEN entity_client.client_name::text END
  ) AS entity_name,
  CASE
    WHEN audit_log.entity_type IN ('order_detail', 'detail') THEN entity_detail.detail_number
    ELSE NULL
  END AS entity_detail_number,
  audit_log.user_id, audit_log.username, audit_log.role, audit_log.source,
  audit_log.related_order_id, related_order.order_name AS related_order_name,
  audit_log.related_client_id, related_client.client_name::text AS related_client_name,
  audit_log.related_payment_id, audit_log.related_deadline_id, audit_log.related_production_event_id,
  audit_log.related_user_id,
  COALESCE(NULLIF(btrim(related_user.full_name), ''), NULLIF(btrim(related_user_employee.full_name), ''), related_user.username)
    AS related_user_name,
  audit_log.status_field, audit_log.status_id, audit_log.status_name, audit_log.status_code, audit_log.stage_code,
  audit_log.request_id, audit_log.ip_address, audit_log.user_agent,
  audit_log.before_json, audit_log.after_json, audit_log.diff_json, audit_log.metadata_json,
  COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'entityType', r.entity_type,
          'entityId', r.entity_id,
          'entityName', CASE
            WHEN r.entity_type = 'order' THEN related_entity_order.order_name
            WHEN r.entity_type = 'client' THEN related_entity_client.client_name::text
            ELSE NULL
          END,
          'detailNumber', CASE
            WHEN r.entity_type IN ('order_detail', 'detail') THEN related_entity_detail.detail_number
            ELSE NULL
          END
        )
      )
      FROM audit_log_related_entity r
      LEFT JOIN orders related_entity_order
        ON r.entity_type = 'order' AND related_entity_order.order_id = r.entity_id
      LEFT JOIN clients related_entity_client
        ON r.entity_type = 'client' AND related_entity_client.client_id = r.entity_id
      LEFT JOIN order_details related_entity_detail
        ON r.entity_type IN ('order_detail', 'detail') AND related_entity_detail.detail_id = r.entity_id
      WHERE r.audit_id = audit_log.audit_id
    ),
    '[]'::json
  ) AS related_entities,
  audit_log.created_at
`;

const AUDIT_LABEL_JOINS = `
  LEFT JOIN orders related_order ON related_order.order_id = audit_log.related_order_id
  LEFT JOIN clients related_client ON related_client.client_id = audit_log.related_client_id
  LEFT JOIN users related_user ON related_user.user_id = audit_log.related_user_id
  LEFT JOIN employees related_user_employee ON related_user_employee.employee_id = related_user.employee_id
  LEFT JOIN orders entity_order
    ON entity_order.order_id = CASE
      WHEN audit_log.entity_type = 'order' AND audit_log.entity_id ~ '^[0-9]{1,18}$'
        THEN audit_log.entity_id::bigint
      ELSE NULL
    END
  LEFT JOIN clients entity_client
    ON entity_client.client_id = CASE
      WHEN audit_log.entity_type = 'client' AND audit_log.entity_id ~ '^[0-9]{1,18}$'
        THEN audit_log.entity_id::bigint
      ELSE NULL
    END
  LEFT JOIN order_details entity_detail
    ON entity_detail.detail_id = CASE
      WHEN audit_log.entity_type IN ('order_detail', 'detail') AND audit_log.entity_id ~ '^[0-9]{1,18}$'
        THEN audit_log.entity_id::bigint
      ELSE NULL
    END
`;

function filterOptionsSql(where: string, recentLimitParam: number, optionLimitParam: number): string {
  return `
WITH recent AS (
  SELECT audit_id, event, entity_type, entity_id, user_id, username, role, source,
         related_order_id, related_client_id, related_payment_id, related_deadline_id,
         related_production_event_id, related_user_id, request_id, created_at
  FROM audit_log
  ${where}
  ORDER BY created_at DESC, audit_id DESC
  LIMIT $${recentLimitParam}
),
related AS (
  SELECT r.entity_type, r.entity_id, max(recent.created_at) AS latest
  FROM audit_log_related_entity r
  JOIN recent ON recent.audit_id = r.audit_id AND recent.entity_type IS DISTINCT FROM 'cad_sheet_plan'
    AND recent.entity_type IS DISTINCT FROM 'cad_sheet_drawing'
    AND recent.entity_type IS DISTINCT FROM 'cad_sheet_binding' AND recent.entity_type IS DISTINCT FROM 'cad_sheet_binding_import'
    AND recent.entity_type IS DISTINCT FROM 'cnc_chat_message' AND r.entity_type <> 'cnc_chat_sawn_signal'
  GROUP BY r.entity_type, r.entity_id
),
related_enriched AS (
  SELECT
    related.entity_type,
    related.entity_id,
    related.latest,
    CASE
      WHEN related.entity_type = 'order' THEN related_order.order_name
      WHEN related.entity_type = 'client' THEN related_client.client_name::text
      ELSE NULL
    END AS entity_name,
    CASE
      WHEN related.entity_type IN ('order_detail', 'detail') THEN related_detail.detail_number
      ELSE NULL
    END AS detail_number
  FROM related
  LEFT JOIN orders related_order
    ON related.entity_type = 'order' AND related_order.order_id = related.entity_id
  LEFT JOIN clients related_client
    ON related.entity_type = 'client' AND related_client.client_id = related.entity_id
  LEFT JOIN order_details related_detail
    ON related.entity_type IN ('order_detail', 'detail') AND related_detail.detail_id = related.entity_id
)
SELECT
  COALESCE((SELECT jsonb_agg(event ORDER BY latest DESC, event)
    FROM (SELECT event, max(created_at) AS latest FROM recent WHERE event IS NOT NULL GROUP BY event ORDER BY latest DESC, event LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS events,
  COALESCE((SELECT jsonb_agg(entity_type ORDER BY latest DESC, entity_type)
    FROM (SELECT entity_type, max(created_at) AS latest FROM recent WHERE entity_type IS NOT NULL GROUP BY entity_type ORDER BY latest DESC, entity_type LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS entity_types,
  COALESCE((SELECT jsonb_agg(entity_id ORDER BY latest DESC, entity_id)
    FROM (SELECT entity_id, max(created_at) AS latest FROM recent WHERE entity_id IS NOT NULL AND entity_type IS DISTINCT FROM 'corel_connection' AND entity_type IS DISTINCT FROM 'cad_sheet_plan' AND entity_type IS DISTINCT FROM 'cad_sheet_drawing' AND entity_type IS DISTINCT FROM 'cad_sheet_binding' AND entity_type IS DISTINCT FROM 'cad_sheet_binding_import' AND entity_type IS DISTINCT FROM 'cnc_chat_message' AND entity_type IS DISTINCT FROM 'db_reader_agent' GROUP BY entity_id ORDER BY latest DESC, entity_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS entity_ids,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('userId', user_id, 'username', username, 'role', role) ORDER BY created_at DESC, user_id)
    FROM (
      SELECT user_id, username, role, created_at
      FROM (SELECT DISTINCT ON (user_id) user_id, username, role, created_at FROM recent WHERE user_id IS NOT NULL ORDER BY user_id, created_at DESC) distinct_users
      ORDER BY created_at DESC, user_id
      LIMIT $${optionLimitParam}
    ) s), '[]'::jsonb) AS users,
  COALESCE((SELECT jsonb_agg(role ORDER BY latest DESC, role)
    FROM (SELECT role, max(created_at) AS latest FROM recent WHERE role IS NOT NULL GROUP BY role ORDER BY latest DESC, role LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS roles,
  COALESCE((SELECT jsonb_agg(source ORDER BY latest DESC, source)
    FROM (SELECT source, max(created_at) AS latest FROM recent WHERE source IS NOT NULL GROUP BY source ORDER BY latest DESC, source LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS sources,
  COALESCE((SELECT jsonb_agg(related_order_id ORDER BY latest DESC, related_order_id)
    FROM (SELECT related_order_id, max(created_at) AS latest FROM recent WHERE related_order_id IS NOT NULL AND entity_type IS DISTINCT FROM 'corel_connection' AND entity_type IS DISTINCT FROM 'cad_sheet_plan' AND entity_type IS DISTINCT FROM 'cad_sheet_drawing' AND entity_type IS DISTINCT FROM 'cad_sheet_binding' AND entity_type IS DISTINCT FROM 'cad_sheet_binding_import' GROUP BY related_order_id ORDER BY latest DESC, related_order_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_order_ids,
  COALESCE((SELECT jsonb_agg(related_client_id ORDER BY latest DESC, related_client_id)
    FROM (SELECT related_client_id, max(created_at) AS latest FROM recent WHERE related_client_id IS NOT NULL GROUP BY related_client_id ORDER BY latest DESC, related_client_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_client_ids,
  COALESCE((SELECT jsonb_agg(related_payment_id ORDER BY latest DESC, related_payment_id)
    FROM (SELECT related_payment_id, max(created_at) AS latest FROM recent WHERE related_payment_id IS NOT NULL GROUP BY related_payment_id ORDER BY latest DESC, related_payment_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_payment_ids,
  COALESCE((SELECT jsonb_agg(related_deadline_id ORDER BY latest DESC, related_deadline_id)
    FROM (SELECT related_deadline_id, max(created_at) AS latest FROM recent WHERE related_deadline_id IS NOT NULL GROUP BY related_deadline_id ORDER BY latest DESC, related_deadline_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_deadline_ids,
  COALESCE((SELECT jsonb_agg(related_production_event_id ORDER BY latest DESC, related_production_event_id)
    FROM (SELECT related_production_event_id, max(created_at) AS latest FROM recent WHERE related_production_event_id IS NOT NULL GROUP BY related_production_event_id ORDER BY latest DESC, related_production_event_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_production_event_ids,
  COALESCE((SELECT jsonb_agg(id ORDER BY latest DESC, id)
    FROM (
      SELECT id, max(latest) AS latest
      FROM (
        SELECT related_user_id AS id, created_at AS latest FROM recent WHERE related_user_id IS NOT NULL
        UNION ALL
        SELECT entity_id AS id, latest FROM related WHERE entity_type = 'user'
      ) related_users
      GROUP BY id
      ORDER BY latest DESC, id
      LIMIT $${optionLimitParam}
    ) s), '[]'::jsonb) AS related_user_ids,
  COALESCE((SELECT jsonb_agg(entity_type ORDER BY latest DESC, entity_type)
    FROM (SELECT entity_type, max(latest) AS latest FROM related_enriched GROUP BY entity_type ORDER BY latest DESC, entity_type LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_entity_types,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('entityType', entity_type, 'entityId', entity_id, 'entityName', entity_name, 'detailNumber', detail_number) ORDER BY latest DESC, entity_type, entity_id)
    FROM (SELECT entity_type, entity_id, entity_name, detail_number, latest FROM related_enriched ORDER BY latest DESC, entity_type, entity_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS related_entities,
  COALESCE((SELECT jsonb_agg(request_id ORDER BY latest DESC, request_id)
    FROM (SELECT request_id, max(created_at) AS latest FROM recent WHERE request_id IS NOT NULL AND entity_type IS DISTINCT FROM 'corel_connection' AND entity_type IS DISTINCT FROM 'cad_sheet_plan' AND entity_type IS DISTINCT FROM 'cad_sheet_drawing' AND entity_type IS DISTINCT FROM 'cad_sheet_binding' AND entity_type IS DISTINCT FROM 'cad_sheet_binding_import' GROUP BY request_id HAVING NOT EXISTS (SELECT 1 FROM audit_log message_event WHERE message_event.request_id = recent.request_id AND message_event.entity_type = 'cnc_chat_message') ORDER BY latest DESC, request_id LIMIT $${optionLimitParam}) s), '[]'::jsonb) AS request_ids
`;
}

function buildWhere(filters: AuditLogFilters): {
  where: string;
  params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (column: string, op: string, value: unknown) => {
    params.push(value);
    clauses.push(`${column} ${op} $${params.length}`);
  };
  const addArrayParam = (value: readonly number[] | readonly string[]): number => {
    params.push(value);
    return params.length;
  };
  if (filters.scope === 'bitrix24') clauses.push(BITRIX_AUDIT_PREDICATE);
  if (filters.excludeBitrix24) {
    // «История бизнеса» hides the Bitrix24 audit except the payment facts (who/what changed a payment).
    clauses.push(filters.scope === 'business'
      ? `(NOT ${BITRIX_AUDIT_PREDICATE} OR ${PAYMENT_HISTORY_PREDICATE})`
      : `NOT ${BITRIX_AUDIT_PREDICATE}`);
  }
  if (filters.hideFinancial) clauses.push(`NOT ${FINANCIAL_AUDIT_PREDICATE}`);
  if (filters.bitrixDirection) add(bitrixClassificationSql('direction'), '=', filters.bitrixDirection);
  if (filters.bitrixCategory) add(bitrixClassificationSql('category'), '=', filters.bitrixCategory);
  if (filters.bitrixOutcome === 'attention') clauses.push(`${bitrixClassificationSql('outcome')} IN ('error','conflict')`);
  else if (filters.bitrixOutcome) add(bitrixClassificationSql('outcome'), '=', filters.bitrixOutcome);
  if (filters.bitrixReconcile) {
    const p = addArrayParam(BITRIX_RECONCILE_EVENTS);
    clauses.push(`${filters.bitrixReconcile === 'exclude' ? 'NOT ' : ''}(audit_log.event = ANY($${p}::text[]))`);
  }
  if (filters.bitrixObject) {
    const identity = BITRIX_OBJECT_IDS_SQL[filters.bitrixObject].id;
    if (filters.bitrixId) add(identity, '=', filters.bitrixId);
    else clauses.push(`${identity} IS NOT NULL`);
  }
  if (filters.scope === 'business') {
    const includeParam = addArrayParam(BUSINESS_HISTORY_EVENT_LIKE_PATTERNS);
    const excludeParam = addArrayParam(BUSINESS_HISTORY_EXCLUDED_EVENT_LIKE_PATTERNS);
    clauses.push(
      `(audit_log.event LIKE ANY($${includeParam}::text[]) ` +
        `AND NOT (audit_log.event LIKE ANY($${excludeParam}::text[])))`,
    );
  }
  if (filters.events && filters.events.length > 0) {
    const p = addArrayParam(filters.events);
    clauses.push(`audit_log.event = ANY($${p}::text[])`);
  } else if (filters.event) add('audit_log.event', '=', filters.event);
  if (filters.entityType) add('audit_log.entity_type', '=', filters.entityType);
  if (filters.entityId) add('audit_log.entity_id', '=', filters.entityId);
  if (filters.userId != null) add('audit_log.user_id', '=', filters.userId);
  const selectedOrders = filters.orderIds ?? (filters.relatedOrderId != null ? [filters.relatedOrderId] : []);
  if (selectedOrders.length > 0) {
    const p = addArrayParam(selectedOrders);
    // Collect matching audit IDs through each indexed relation first. An OR
    // across correlated relations forces scanning unrelated payment history.
    // UNION deduplicates events with more than one matching order dimension.
    clauses.push(
      `audit_log.audit_id IN (` +
        `SELECT candidate.audit_id FROM audit_log candidate WHERE candidate.related_order_id = ANY($${p}::bigint[]) UNION ` +
        `SELECT candidate.audit_id FROM audit_log candidate WHERE candidate.entity_type = 'order' ` +
        `AND candidate.entity_id ~ '^[0-9]{1,18}$' AND candidate.entity_id::bigint = ANY($${p}::bigint[]) UNION ` +
        `SELECT r.audit_id FROM audit_log_related_entity r WHERE r.entity_type = 'order' AND r.entity_id = ANY($${p}::bigint[])` +
        (filters.scope === 'bitrix24'
          ? ` UNION SELECT candidate.audit_id FROM audit_log candidate JOIN bitrix24_incoming_request r ` +
            `ON candidate.entity_id=r.request_id::text WHERE candidate.entity_type='bitrix24_incoming_request' ` +
            `AND r.linked_order_id = ANY($${p}::bigint[])`
          : '') +
      `)`,
    );
  }
  if (filters.participantUserIds && filters.participantUserIds.length > 0) {
    const p = addArrayParam(filters.participantUserIds);
    clauses.push(
      `(` +
        `audit_log.user_id = ANY($${p}::bigint[]) OR ` +
        `audit_log.related_user_id = ANY($${p}::bigint[]) OR ` +
        `EXISTS (SELECT 1 FROM audit_log_related_entity r ` +
        `WHERE r.audit_id = audit_log.audit_id AND r.entity_type = 'user' AND r.entity_id = ANY($${p}::bigint[]))` +
      `)`,
    );
  }
  if (filters.role) add('audit_log.role', '=', filters.role);
  if (filters.source) add('audit_log.source', '=', filters.source);
  if (filters.relatedClientId != null) add('audit_log.related_client_id', '=', filters.relatedClientId);
  if (filters.relatedPaymentId != null) add('audit_log.related_payment_id', '=', filters.relatedPaymentId);
  if (filters.relatedDeadlineId != null) add('audit_log.related_deadline_id', '=', filters.relatedDeadlineId);
  if (filters.relatedProductionEventId != null)
    add('audit_log.related_production_event_id', '=', filters.relatedProductionEventId);
  if (filters.relatedUserId != null) {
    params.push(filters.relatedUserId);
    const p = params.length;
    clauses.push(
      `(audit_log.related_user_id = $${p} OR EXISTS (SELECT 1 FROM audit_log_related_entity r ` +
        `WHERE r.audit_id = audit_log.audit_id AND r.entity_type = 'user' AND r.entity_id = $${p}))`
    );
  }
  if (filters.relatedEntityType && filters.relatedEntityId != null) {
    params.push(filters.relatedEntityType);
    const pt = params.length;
    params.push(filters.relatedEntityId);
    const pid = params.length;
    clauses.push(
      `EXISTS (SELECT 1 FROM audit_log_related_entity r ` +
        `WHERE r.audit_id = audit_log.audit_id AND r.entity_type = $${pt} AND r.entity_id = $${pid})`
    );
  }
  if (filters.requestId) add('audit_log.request_id', '=', filters.requestId);
  if (filters.createdFrom) add('audit_log.created_at', '>=', filters.createdFrom);
  if (filters.createdTo) add('audit_log.created_at', '<=', filters.createdTo);
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function num(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

const CHAT_MESSAGE_AUDIT_FIELDS = ['reactions', 'reactorName', 'reactorUsername', 'reactedAt', 'origin', 'messageRole',
  'thumbsCount', 'authorsState', 'closedEpisodes'] as const;

function mapRow(row: AuditRow, statusCommand?: Record<string, unknown>): AuditLogEventDto {
  const rawMetadata = jsonObject(row.metadata_json);
  // The trace and exact bigint key remain available to server-side audit queries.
  // A transferred position can have a new order and number. Keep the historical
  // associations in storage for filtering. Only expose snapshot counters.
  if (row.entity_type === 'cad_sheet_plan' || row.entity_type === 'cad_sheet_drawing') {
    const fields = row.entity_type === 'cad_sheet_drawing' ? ['itemCount'] : ['revision', 'orders', 'sheets', 'placements'];
    const counters = Object.fromEntries(fields
      .filter(field => Number.isSafeInteger(rawMetadata?.[field])).map(field => [field, rawMetadata?.[field]]));
    row = { ...row, entity_id: null, request_id: '', related_order_id: null, related_order_name: null,
      related_entities: [], metadata_json: counters, before_json: null, after_json: null, diff_json: null };
  }
  const binding = row.entity_type === 'cad_sheet_binding' || row.entity_type === 'cad_sheet_binding_import';
  if (binding) {
    // Associations stay searchable in storage. The UI only receives the business
    // order name, original position/count and the public catalog title/version.
    const counters = Object.fromEntries(['position', 'count']
      .filter(field => Number.isSafeInteger(rawMetadata?.[field])).map(field => [field, rawMetadata?.[field]]));
    const after = jsonObject(row.after_json);
    row = { ...row, entity_id: null, request_id: '', related_order_id: null, related_entities: [],
      metadata_json: counters, before_json: null, diff_json: null,
      after_json: { title: str(after?.title), version: str(after?.version) } };
  }
  const chatMessage = row.entity_type === 'cnc_chat_message';
  if (chatMessage) {
    // Chat, message, packet, claim and signal ids stay in storage for lookups; the journal gets the facts only.
    const facts = Object.fromEntries(CHAT_MESSAGE_AUDIT_FIELDS
      .filter(field => rawMetadata?.[field] != null).map(field => [field, rawMetadata?.[field]]));
    if (Array.isArray(rawMetadata?.changes)) {
      facts.changes = rawMetadata.changes.map((change) => {
        const value = jsonObject(change);
        return { before: value?.before ?? null, after: value?.after ?? null };
      });
    }
    row = { ...row, entity_id: null, request_id: '', related_entities: [], metadata_json: facts,
      before_json: null, after_json: null, diff_json: null };
  }
  const corel = row.entity_type === 'corel_connection';
  const metadata = corel && rawMetadata
    ? Object.fromEntries(Object.entries(rawMetadata).filter(([field]) => field !== 'orderKey'))
    : binding || chatMessage || row.entity_type === 'cad_sheet_plan' || row.entity_type === 'cad_sheet_drawing' || statusCommand === undefined
    ? row.metadata_json
    : { ...(rawMetadata ?? {}), statusCommand };
  return {
    auditId: row.audit_id,
    event: row.event,
    entityType: row.entity_type,
    entityId: corel ? null : row.entity_id,
    entityName: str(row.entity_name),
    entityDetailNumber: num(row.entity_detail_number),
    userId: num(row.user_id),
    username: row.username,
    role: row.role,
    source: row.source,
    relatedOrderId: corel && !Number.isSafeInteger(num(row.related_order_id)) ? null : num(row.related_order_id),
    relatedOrderName: str(row.related_order_name),
    relatedClientId: num(row.related_client_id),
    relatedClientName: str(row.related_client_name),
    relatedPaymentId: num(row.related_payment_id),
    relatedDeadlineId: num(row.related_deadline_id),
    relatedProductionEventId: num(row.related_production_event_id),
    relatedUserId: num(row.related_user_id),
    relatedUserName: str(row.related_user_name ?? null),
    statusField: row.status_field,
    statusId: num(row.status_id),
    statusName: row.status_name,
    statusCode: row.status_code,
    stageCode: row.stage_code,
    requestId: row.request_id,
    ip: row.ip_address,
    userAgent: row.user_agent,
    before: row.before_json == null ? null : redactLogValue(row.before_json),
    after: row.after_json == null ? null : redactLogValue(row.after_json),
    diff: row.diff_json == null ? null : redactLogValue(row.diff_json),
    metadata: metadata == null ? null : redactLogValue(metadata),
    relatedEntities: Array.isArray(row.related_entities)
      ? (
          row.related_entities as Array<{
            entityType: string;
            entityId: unknown;
            entityName?: unknown;
            detailNumber?: unknown;
          }>
        ).map((e) => {
          const entity: AuditLogEventDto['relatedEntities'][number] = {
            entityType: e.entityType,
            entityId: num(e.entityId as string | number | null) ?? 0,
          };
          const entityName = str(e.entityName);
          const detailNumber = num(e.detailNumber as string | number | null);
          if (entityName) entity.entityName = entityName;
          if (detailNumber != null) entity.detailNumber = detailNumber;
          return entity;
        })
      : [],
    createdAt: typeof row.created_at === 'string' ? row.created_at : row.created_at.toISOString(),
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function linkedStatusCommandAuditId(row: AuditRow): string | null {
  const value = jsonObject(row.metadata_json)?.statusCommandAuditId;
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function addStatusId(target: Set<number>, value: unknown): void {
  const statusId = num(value as string | number | null);
  if (statusId != null && Number.isSafeInteger(statusId) && statusId > 0) target.add(statusId);
}

function addDistributionStatusIds(target: Set<number>, value: unknown): void {
  const distribution = jsonObject(value);
  if (!distribution) return;
  for (const statusId of Object.keys(distribution)) addStatusId(target, statusId);
}

function collectStatusCatalogIds(rows: readonly StatusCommandAuditRow[]): {
  orderStatusIds: number[];
  productionStatusIds: number[];
} {
  const orderStatusIds = new Set<number>();
  const productionStatusIds = new Set<number>();
  for (const row of rows) {
    const before = jsonObject(row.before_json) ?? {};
    const after = jsonObject(row.after_json) ?? {};
    const diff = jsonObject(row.diff_json) ?? {};
    if (row.status_field === 'orderStatus') {
      const pair = jsonObject(diff.orderStatusId) ?? {};
      addStatusId(orderStatusIds, row.status_id);
      addStatusId(orderStatusIds, before.orderStatusId);
      addStatusId(orderStatusIds, after.orderStatusId);
      addStatusId(orderStatusIds, pair.before);
      addStatusId(orderStatusIds, pair.after);
      continue;
    }

    const productionPair = jsonObject(diff.productionStatusId) ?? {};
    const orderProductionPair = jsonObject(diff.orderProductionStatusId) ?? {};
    addStatusId(productionStatusIds, row.status_id);
    addStatusId(productionStatusIds, before.productionStatusId);
    addStatusId(productionStatusIds, after.productionStatusId);
    addStatusId(productionStatusIds, before.orderProductionStatusId);
    addStatusId(productionStatusIds, after.orderProductionStatusId);
    addStatusId(productionStatusIds, productionPair.before);
    addStatusId(productionStatusIds, productionPair.after);
    addStatusId(productionStatusIds, orderProductionPair.before);
    addStatusId(productionStatusIds, orderProductionPair.after);
    addDistributionStatusIds(productionStatusIds, before.detailStatusDistribution);
    addDistributionStatusIds(productionStatusIds, after.detailStatusDistribution);
    addDistributionStatusIds(productionStatusIds, diff.beforeStatusDistribution);
    addDistributionStatusIds(productionStatusIds, diff.afterStatusDistribution);
  }
  return {
    orderStatusIds: Array.from(orderStatusIds).sort((left, right) => left - right),
    productionStatusIds: Array.from(productionStatusIds).sort((left, right) => left - right),
  };
}

function buildStatusCatalog(rows: readonly StatusCatalogRow[]): Map<string, Record<string, unknown>> {
  const catalog = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    catalog.set(`${row.status_kind}:${String(row.status_id)}`, {
      name: row.status_name,
      code: row.status_code,
    });
  }
  return catalog;
}

function mapStatusCommand(
  row: StatusCommandAuditRow,
  catalog: ReadonlyMap<string, Record<string, unknown>>,
): Record<string, unknown> {
  const statusKind = row.status_field === 'orderStatus' ? 'order' : 'production';
  const statusCatalog: Record<string, unknown> = {};
  const ids = collectStatusCatalogIds([row]);
  const relevantIds = statusKind === 'order' ? ids.orderStatusIds : ids.productionStatusIds;
  for (const statusId of relevantIds) {
    const status = catalog.get(`${statusKind}:${statusId}`);
    if (status) statusCatalog[String(statusId)] = status;
  }
  return {
    auditId: row.audit_id,
    event: row.event,
    statusField: row.status_field,
    statusId: num(row.status_id),
    statusName: row.status_name,
    statusCode: row.status_code,
    before: row.before_json,
    after: row.after_json,
    diff: row.diff_json,
    statusCatalog,
  };
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function numberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const item of value) {
    const next = num(item as string | number | null);
    if (next == null || seen.has(next)) continue;
    seen.add(next);
    result.push(next);
  }
  return result;
}

function userOptions(value: unknown): AuditUserFilterOptionDto[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  const result: AuditUserFilterOptionDto[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as {
      userId?: unknown;
      username?: unknown;
      role?: unknown;
    };
    const userId = num(row.userId as string | number | null);
    if (userId == null || seen.has(userId)) continue;
    seen.add(userId);
    result.push({
      userId,
      username: typeof row.username === 'string' ? row.username : null,
      role: typeof row.role === 'string' ? row.role : null,
    });
  }
  return result;
}

function relatedEntityOptions(value: unknown): AuditRelatedEntityFilterOptionDto[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: AuditRelatedEntityFilterOptionDto[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as {
      entityType?: unknown;
      entityId?: unknown;
      entityName?: unknown;
      detailNumber?: unknown;
    };
    if (typeof row.entityType !== 'string' || row.entityType.trim().length === 0) continue;
    const entityId = num(row.entityId as string | number | null);
    if (entityId == null) continue;
    const key = `${row.entityType}:${entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const option: AuditRelatedEntityFilterOptionDto = {
      entityType: row.entityType,
      entityId,
    };
    const entityName = str(row.entityName);
    const detailNumber = num(row.detailNumber as string | number | null);
    if (entityName) option.entityName = entityName;
    if (detailNumber != null) option.detailNumber = detailNumber;
    result.push(option);
  }
  return result;
}

function mapFilterOptions(row: AuditFilterOptionsRow | undefined): AuditFilterOptionsDto {
  return {
    events: stringArray(row?.events),
    entityTypes: stringArray(row?.entity_types),
    entityIds: stringArray(row?.entity_ids),
    users: userOptions(row?.users),
    roles: stringArray(row?.roles),
    sources: stringArray(row?.sources),
    relatedOrderIds: numberArray(row?.related_order_ids),
    relatedClientIds: numberArray(row?.related_client_ids),
    relatedPaymentIds: numberArray(row?.related_payment_ids),
    relatedDeadlineIds: numberArray(row?.related_deadline_ids),
    relatedProductionEventIds: numberArray(row?.related_production_event_ids),
    relatedUserIds: numberArray(row?.related_user_ids),
    relatedEntityTypes: stringArray(row?.related_entity_types),
    relatedEntities: relatedEntityOptions(row?.related_entities),
    requestIds: stringArray(row?.request_ids),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function buildLookupParams(query: AuditLookupOptionsCommand['query']): {
  ids: readonly number[];
  search: string | null;
  limit: number;
} {
  return {
    ids: query.ids ?? [],
    search: query.search ? `%${escapeLike(query.search)}%` : null,
    limit: query.limit,
  };
}

function mapOrderOption(row: AuditOrderOptionRow): AuditOrderFilterOptionDto {
  return {
    orderId: num(row.order_id) ?? 0,
    orderName: row.order_name,
  };
}

function mapParticipantOption(row: AuditParticipantOptionRow): AuditParticipantFilterOptionDto {
  return {
    userId: num(row.user_id) ?? 0,
    username: row.username,
    role: row.role,
  };
}

export class PgAuditLogRepository implements AuditLogRepositoryPort {
  constructor(private readonly database: DatabaseClient) {}

  async list(command: ListAuditCommand): Promise<AuditLogListResponseDto> {
    const { where, params } = buildWhere(command.filters);
    const countResult = await this.database.query<CountRow>(
      `SELECT COUNT(*)::int AS total FROM audit_log ${where}`,
      params
    );
    const total = Number(countResult.rows[0]?.total ?? 0);
    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    const rowsResult = await this.database.query<AuditRow>(
      `SELECT ${SELECT_COLUMNS}${command.filters.scope === 'bitrix24' ? `, ${BITRIX_REFS_SQL} AS bitrix_refs, ${BITRIX_REQUEST_ORDER_SQL} AS bitrix_current_order_id` : ''} FROM audit_log ${AUDIT_LABEL_JOINS} ${where} ORDER BY audit_log.created_at DESC, audit_log.audit_id DESC LIMIT $${limitParam} OFFSET $${offsetParam}`,
      [...params, command.pageSize, (command.page - 1) * command.pageSize]
    );
    // Older events kept only the job PK. Enrich the response, never rewrite history.
    const legacyCutRows = rowsResult.rows.filter((row) =>
      row.entity_type === 'cut_job' && /^[0-9]+$/.test(row.entity_id ?? '')
      && Number.isSafeInteger(Number(row.entity_id)) && Number(row.entity_id) > 0
      && !str(jsonObject(row.metadata_json)?.cutJobDisplayNumber),
    );
    const cutIdentities = await loadCutJobAuditIdentities(this.database, legacyCutRows.map((row) => Number(row.entity_id)));
    for (const row of legacyCutRows) {
      const identity = cutIdentities.get(Number(row.entity_id));
      if (identity) row.metadata_json = {
        ...jsonObject(row.metadata_json), ...identity, cutJobIdentitySource: 'current_record',
      };
    }
    const linkedAuditIds = Array.from(new Set(
      rowsResult.rows.map(linkedStatusCommandAuditId).filter((value): value is string => value !== null),
    ));
    const statusCommands = new Map<string, Record<string, unknown>>();
    if (linkedAuditIds.length > 0) {
      const linkedResult = await this.database.query<StatusCommandAuditRow>(
        `SELECT audit_id, event, status_field, status_id, status_name, status_code,
                before_json, after_json, diff_json
         FROM audit_log
         WHERE audit_id = ANY($1::uuid[])`,
        [linkedAuditIds],
      );
      const { orderStatusIds, productionStatusIds } = collectStatusCatalogIds(linkedResult.rows);
      const catalogResult = await this.database.query<StatusCatalogRow>(
        `SELECT 'order'::text AS status_kind, order_status_id AS status_id,
                order_status_name AS status_name, NULL::text AS status_code
         FROM order_statuses
         WHERE order_status_id = ANY($1::bigint[])
         UNION ALL
         SELECT 'production'::text AS status_kind, production_status_id AS status_id,
                production_status_name AS status_name, production_status_code AS status_code
         FROM production_statuses
         WHERE production_status_id = ANY($2::bigint[])`,
        [orderStatusIds, productionStatusIds],
      );
      const catalog = buildStatusCatalog(catalogResult.rows);
      for (const row of linkedResult.rows) {
        statusCommands.set(row.audit_id, mapStatusCommand(row, catalog));
      }
    }
    return {
      data: rowsResult.rows.map((row) => {
        const linkedAuditId = linkedStatusCommandAuditId(row);
        const mapped = mapRow(row, linkedAuditId === null ? undefined : statusCommands.get(linkedAuditId));
        if (command.filters.scope === 'bitrix24') {
          const semantic = bitrixEventDefinition(row.event, row.entity_type);
          mapped.bitrix = { ...semantic, refs: row.bitrix_refs ?? [], currentRequestOrderId: num(row.bitrix_current_order_id ?? null) };
        }
        // Bitrix24-owned rows are sanitized in every tab (they now also appear in «История бизнеса»); payment
        // rows too, since their free-text notes may hold a pasted webhook URL (also in historical records).
        if (command.filters.scope === 'bitrix24' || isBitrixAuditEvent(row.event, row.source) || row.event?.startsWith('payments.')) {
          mapped.before = sanitizeBitrixAudit(mapped.before);
          mapped.after = sanitizeBitrixAudit(mapped.after);
          mapped.diff = sanitizeBitrixAudit(mapped.diff);
          mapped.metadata = sanitizeBitrixAudit(mapped.metadata);
        }
        return mapped;
      }),
      pagination: {
        page: command.page,
        pageSize: command.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / command.pageSize)),
      },
      requestId: command.requestId,
    };
  }

  async filterOptions(command: AuditFilterOptionsCommand): Promise<AuditFilterOptionsResponseDto> {
    const { where, params } = buildWhere({
      scope: command.scope,
      excludeBitrix24: command.excludeBitrix24,
      hideFinancial: command.hideFinancial,
    });
    const recentLimitParam = params.length + 1;
    const optionLimitParam = params.length + 2;
    const result = await this.database.query<AuditFilterOptionsRow>(filterOptionsSql(where, recentLimitParam, optionLimitParam), [
      ...params,
      FILTER_OPTIONS_RECENT_LIMIT,
      FILTER_OPTION_LIMIT,
    ]);
    return {
      data: mapFilterOptions(result.rows[0]),
      requestId: command.requestId,
    };
  }

  async orderOptions(command: AuditLookupOptionsCommand): Promise<AuditOrderFilterOptionsResponseDto> {
    const lookup = buildLookupParams(command.query);
    const result = await this.database.query<AuditOrderOptionRow>(
      `
      WITH selected AS (
        SELECT o.order_id, o.order_name, o.order_date, 0 AS selected_rank
        FROM orders o
        WHERE o.order_id = ANY($1::bigint[])
      ),
      searched AS (
        SELECT o.order_id, o.order_name, o.order_date, 1 AS selected_rank
        FROM orders o
        WHERE NOT (o.order_id = ANY($1::bigint[]))
          AND ($2::text IS NULL OR o.order_id::text ILIKE $2 ESCAPE '\\' OR o.order_name ILIKE $2 ESCAPE '\\')
        ORDER BY o.order_date DESC NULLS LAST, o.order_id DESC
        LIMIT $3
      )
      SELECT order_id, order_name
      FROM (
        SELECT * FROM selected
        UNION ALL
        SELECT * FROM searched
      ) options
      ORDER BY selected_rank ASC, order_date DESC NULLS LAST, order_id DESC
      `,
      [lookup.ids, lookup.search, lookup.limit],
    );
    return {
      data: result.rows.map(mapOrderOption),
      requestId: command.requestId,
    };
  }

  async participantOptions(command: AuditLookupOptionsCommand): Promise<AuditParticipantFilterOptionsResponseDto> {
    const lookup = buildLookupParams(command.query);
    const result = await this.database.query<AuditParticipantOptionRow>(
      `
      WITH selected AS (
        SELECT u.user_id, u.username::text AS username, r.role_code AS role, u.is_active, 0 AS selected_rank
        FROM users u
        LEFT JOIN roles r ON r.role_id = u.role_id
        WHERE u.user_id = ANY($1::bigint[])
      ),
      searched AS (
        SELECT u.user_id, u.username::text AS username, r.role_code AS role, u.is_active, 1 AS selected_rank
        FROM users u
        LEFT JOIN roles r ON r.role_id = u.role_id
        WHERE NOT (u.user_id = ANY($1::bigint[]))
          AND (
            $2::text IS NULL
            OR u.user_id::text ILIKE $2 ESCAPE '\\'
            OR u.username::text ILIKE $2 ESCAPE '\\'
            OR COALESCE(r.role_code, '') ILIKE $2 ESCAPE '\\'
          )
        ORDER BY u.is_active DESC, u.username ASC, u.user_id ASC
        LIMIT $3
      )
      SELECT user_id, username, role
      FROM (
        SELECT * FROM selected
        UNION ALL
        SELECT * FROM searched
      ) options
      ORDER BY selected_rank ASC, is_active DESC, username ASC, user_id ASC
      `,
      [lookup.ids, lookup.search, lookup.limit],
    );
    return {
      data: result.rows.map(mapParticipantOption),
      requestId: command.requestId,
    };
  }
}
