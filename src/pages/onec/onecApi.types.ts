/**
 * Wire types for the 1C integration admin API (backend module
 * backend/src/modules/onec-agent/**). Shapes mirror
 * OnecAdminService (agentView/certificateView/getConfiguration/etc.) exactly.
 */

export const ONEC_AGENT_MODES = [
  'Normal',
  'PauseEtl',
  'PauseCommands',
  'Drain',
  'Maintenance',
  'Disabled',
] as const;
export type OnecAgentMode = (typeof ONEC_AGENT_MODES)[number];

export const ONEC_COMMAND_TYPES = [
  'integration_probe',
  'create_customer_order',
  'update_customer_order',
  'post_customer_order',
  'cancel_customer_order',
  'create_material_movement',
  'create_material_receipt',
  'create_material_writeoff',
  'create_payment_document',
  // ERP → 1C business commands, phase 1 (rc3): must match the backend allowlist, otherwise saving the configuration
  // editor would silently drop them (onecCommandTypes.parity.test.ts).
  'counterparty.ensure',
  'nomenclature.create',
  'customer_order.create',
  'customer_order.set_state',
  'customer_payment.create',
] as const;
export type OnecCommandType = (typeof ONEC_COMMAND_TYPES)[number];

/** Admin commands the agent executes itself (spec §4.6); reconcile_* are not implemented by the agent. */
export const ONEC_ADMIN_COMMAND_TYPES = [
  'start_full_sync',
  'reload_entity',
  'pause_etl',
  'resume_etl',
  'run_connectivity_test',
  'collect_diagnostics',
  'rotate_certificate_hint',
  // Agent 1.3.17: close stuck ETL runs and queue one new full run.
  'etl_reset',
] as const;
export type OnecAdminCommandType = (typeof ONEC_ADMIN_COMMAND_TYPES)[number];

/** Command types the "Отправить команду" dialog may send: admin commands + the business probe. */
export const ONEC_OPERATOR_COMMAND_TYPES = [...ONEC_ADMIN_COMMAND_TYPES, 'integration_probe'] as const;
export type OnecOperatorCommandType = (typeof ONEC_OPERATOR_COMMAND_TYPES)[number];

export type OnecCommandKind = 'admin' | 'business';

export const ONEC_COMMAND_STATUSES = [
  'queued',
  'leased',
  'received',
  'succeeded',
  'business_error',
  'dead_letter',
  'expired',
  'cancelled',
  'expired_undelivered',
] as const;
export type OnecCommandStatus = (typeof ONEC_COMMAND_STATUSES)[number];

export type OnecAgentStatus = 'active' | 'blocked';
export type OnecConnectionState = 'online' | 'silent' | 'never_seen';
export type OnecHeartbeatState =
  | 'healthy'
  | 'degraded'
  | 'offline_onec'
  | 'storage_critical'
  | 'maintenance'
  | 'incompatible_version';
export type OnecSourceIdentityStatus = 'unverified' | 'bound' | 'identity_changed';
export type OnecCertificateStatus = 'active' | 'revoked';
export type OnecAlertSeverity = 'info' | 'warning' | 'critical';
export type OnecAlertState = 'open' | 'acknowledged' | 'resolved';

export interface OnecSourceIdentity {
  databaseId: string;
  exportEpoch: string;
  environment: string;
}

export interface OnecAgentSource {
  sourceId: number;
  code: string;
  displayName: string;
  identityStatus: OnecSourceIdentityStatus;
  identity: OnecSourceIdentity | null;
  /** Identity the agent last reported; differs from `identity` exactly when `identityStatus === 'identity_changed'`. */
  observedIdentity: OnecSourceIdentity | null;
  /** Current source generation; the rebaseline call must echo it back as `expectedGeneration`. */
  generation: number;
}

export interface OnecAgentQueues {
  commandsPending?: number;
  resultsPending?: number;
  etlBatchesPending?: number;
  deadLetters?: number;
}

export interface OnecAgentOneCStatus {
  odataAvailable?: boolean;
  commandApiAvailable?: boolean;
  lastSuccessAtUtc?: string | null;
  lastError?: string | null;
}

export interface OnecAgentCertificateSummary {
  reportedExpiresAt: string | null;
  nearestRegisteredNotAfter: string | null;
  activeCount: number;
}

export interface OnecAgentConfigSummary {
  publishedVersion: number | null;
  activeVersion: number | null;
  rejectedVersion: number | null;
  rejectedReason: string | null;
  publishBlocked: boolean;
}

export interface OnecAgentView {
  agentId: string;
  displayName: string;
  siteId: string;
  status: OnecAgentStatus;
  version: number;
  minimumAgentVersion: string;
  /** Ожидаемое ежедневное молчание, UTC «ЧЧ:ММ-ЧЧ:ММ»; null — не задано. */
  expectedSilenceUtc: string | null;
  source: OnecAgentSource;
  connection: OnecConnectionState;
  lastHeartbeatAt: string | null;
  agentVersion: string | null;
  state: OnecHeartbeatState | null;
  stateReason: string | null;
  queues: OnecAgentQueues | null;
  oneC: OnecAgentOneCStatus | null;
  certificate: OnecAgentCertificateSummary;
  config: OnecAgentConfigSummary;
  openAlerts: number;
}

export interface OnecOverview {
  heartbeatIntervalMs: number;
  silentAfterMs: number;
  monitorOwner: string;
  openAlerts: number;
  agents: OnecAgentView[];
}

export interface OnecSourceListItem {
  sourceId: number;
  code: string;
  displayName: string;
  identity: OnecSourceIdentity | null;
  identityStatus: OnecSourceIdentityStatus;
  generation: number;
  agentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnecCertificate {
  certId: number;
  sha256Fingerprint: string;
  subject: string | null;
  notBefore: string | null;
  notAfter: string | null;
  status: OnecCertificateStatus;
  addedAt: string;
  revokedAt: string | null;
}

export interface OnecAgentHistoryItem {
  at: string;
  state: string;
  stateReason: string | null;
  /** Backend `historySummary()`: sampled heartbeat facts, not free text. */
  summary: OnecStatusHistorySummary | null;
}

export interface OnecAgentHeartbeatMachine {
  diskFreeBytes?: number;
  workingSetBytes?: number;
  cpuPercent?: number;
  sqliteSizeBytes?: number;
  spoolSizeBytes?: number;
}

export interface OnecAgentHeartbeatRaw {
  uptimeSeconds?: number;
  oneC?: OnecAgentOneCStatus;
  queues?: OnecAgentQueues;
  etl?: { lastSuccessAtUtc: string | null; currentRunId: string | null };
  machine?: OnecAgentHeartbeatMachine;
  certificate?: { expiresAtUtc: string | null };
  activeConfigVersion?: number | null;
  rejectedConfigVersion?: number | null;
  rejectedReason?: string | null;
}

export interface OnecAgentDetail extends OnecAgentView {
  heartbeat: OnecAgentHeartbeatRaw | null;
  certificates: OnecCertificate[];
  history: OnecAgentHistoryItem[];
}

export interface OnecEtlEntity {
  entityCode: string;
  oDataPath: string;
  keyField?: string;
  keyFields?: string[];
  updatedAtField?: string | null;
  updatedAtEdmType?: 'Edm.DateTimeOffset' | 'Edm.DateTime' | null;
  deletedField?: string | null;
  select: string[];
  syncMode: string;
  pageSize: number;
  overlapMinutes: number;
  schemaVersion?: number;
  oDataVersion?: 3 | 4;
  enabled?: boolean;
  /** Personal-data entities only: ask the agent to delete its local batch right after the ERP ack (E3b). */
  deleteBatchAfterAck?: boolean;
  /** Static OData $filter (part of the entity domain on the agent). */
  filter?: string;
}

export interface OnecAgentConfiguration {
  mode: OnecAgentMode;
  commandTypes: string[];
  etlIntervalMinutes: number;
  etlEntities: OnecEtlEntity[];
}

/**
 * Shape of a PUBLISHED configuration only: the backend stamps the source's
 * generation token onto it at publish time (`OnecAdminService.publish`). A
 * draft is validated against the strict `onecAgentConfigurationSchema` and
 * MUST NOT carry this field (see `onecStripSourceGeneration` in onecFormat.ts).
 */
export type OnecPublishedAgentConfiguration = OnecAgentConfiguration & { sourceGeneration?: string };

export interface OnecConfigDraft {
  revision: number;
  configHash: string;
  configuration: OnecAgentConfiguration;
  updatedAt: string;
}

export interface OnecPublishedConfig {
  configVersion: number;
  configHash: string;
  configuration: OnecPublishedAgentConfiguration;
}

export interface OnecAgentReportedConfig {
  activeConfigVersion: number | null;
  rejectedConfigVersion: number | null;
  rejectedReason: string | null;
}

/** An ETL entity ERP manages itself (the service set of stock snapshots): shown, never edited. */
export interface OnecManagedEntity {
  entityCode: string;
  enabled: boolean;
  oDataPath: string | null;
}

export interface OnecAgentConfigState {
  agentId: string;
  publishBlocked: boolean;
  draft: OnecConfigDraft | null;
  /** The published configuration as the operator works with it: without the managed entities. */
  published: OnecPublishedConfig | null;
  /** Absent on a backend before stock snapshots. */
  managedEntities?: OnecManagedEntity[];
  agentReported: OnecAgentReportedConfig;
  defaults: OnecAgentConfiguration;
}

export interface OnecConfigIssue {
  path: string;
  message: string;
}

export type OnecConfigValidationResult =
  | { ok: true; configHash: string; bytes: number; issues: [] }
  | { ok: false; issues: OnecConfigIssue[] };

export interface OnecConfigVersion {
  configVersion: number;
  status: 'published' | 'superseded';
  configHash: string;
  publishedFromRevision: number;
  publishedAt: string;
  publishedBy: string | null;
  configuration: OnecPublishedAgentConfiguration;
}

export interface OnecAlert {
  alertId: number;
  kind: string;
  agentId: string;
  agentName: string | null;
  certId: number | null;
  severity: OnecAlertSeverity;
  state: OnecAlertState;
  details: unknown;
  openedAt: string;
  lastSeenAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}

export interface OnecIncident {
  incidentId: number;
  agentId: string | null;
  kind: string;
  details: unknown;
  occurrences: number;
  firstAt: string;
  lastAt: string;
  resolvedAt: string | null;
}

export interface OnecCommandRequestedBy {
  userId: string;
  displayName: string;
}

/** Journal projection (`GET /onec/commands[/:commandId]`); mirrors backend `commandView()`. */
export interface OnecCommandView {
  commandId: string;
  agentId: string;
  commandType: string;
  commandKind: OnecCommandKind;
  status: OnecCommandStatus;
  priority: number;
  orderingKey: string | null;
  payloadHash: string;
  payloadBytes: number;
  notBeforeUtc: string | null;
  expiresAtUtc: string | null;
  requestedBy: OnecCommandRequestedBy | null;
  sourceModule: string;
  sourceEntityType: string | null;
  sourceEntityId: string | null;
  leaseCount: number;
  leasedAt: string | null;
  receivedAt: string | null;
  resultReceivedAt: string | null;
  resultErrorCode: string | null;
  cancelledAt: string | null;
  createdAt: string;
  /** A write of an ERP entity into 1C: the name of the entity (only with the rights to see it), shown instead of ids. */
  entityLabel?: string | null;
}

/**
 * `GET /onec/commands/:commandId` includes `payload`/`result` only when the
 * caller has onec.manage or onec.commands.send; both keys are absent otherwise.
 */
export interface OnecCommandDetail extends OnecCommandView {
  payload?: unknown;
  result?: unknown;
}

export interface OnecCommandSendResult extends OnecCommandDetail {
  created: boolean;
}

export interface OnecStatusHistorySummary {
  version?: string | null;
  odataAvailable?: boolean | null;
  commandApiAvailable?: boolean | null;
  queues?: {
    commandsPending?: number;
    resultsPending?: number;
    etlBatchesPending?: number;
    deadLetters?: number;
  } | null;
  diskFreeBytes?: number | null;
}

// ---------------------------------------------------------------- ETL tab (read-only journal, no row data)

export type OnecEtlLastStatus = 'done' | 'failed' | null;
export type OnecEtlReadScope = 'full' | 'delta' | null;
export type OnecEtlCompleteness = 'verified' | 'unverified' | 'not_checked' | null;

/** Why a received snapshot was rejected and the previous verified one was kept (E3b). */
export type OnecSnapshotRejectedReason =
  | 'FAILED'
  | 'NO_BATCH'
  | 'NOT_FULL'
  | 'NOT_VERIFIED'
  | 'NO_SNAPSHOT_TIME'
  | 'STALE'
  | null;

/** `GET /onec/etl/entities`; mirrors backend `OnecEtlAdminService.listEntities`. */
export interface OnecEtlEntityState {
  sourceId: number;
  entity: string;
  lastRunId: string | null;
  lastRunAt: string | null;
  lastStatus: OnecEtlLastStatus;
  lastReadScope: OnecEtlReadScope;
  lastCompleteness: OnecEtlCompleteness;
  lastCompletenessReason: string | null;
  lastSnapshotAt: string | null;
  lastFullAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  rowCount: number;
  deletedCount: number;
  missingCount: number;
  /** Personal-data revocation state (E3b): set once the operator revoked this entity's data. */
  revokedAt: string | null;
  /** Set once the revoked entity's data has been fully purged from ERP. */
  purgedAt: string | null;
  /** Verified-snapshot entities only (`stock_balances`, `counterparty_phones`): timestamp of the last accepted snapshot. */
  snapshotVersion: string | null;
  /** Why the last received snapshot batch was rejected (previous verified copy kept). */
  snapshotRejectedReason: OnecSnapshotRejectedReason;
}

// ---------------------------------------------------------------- «Данные 1С» (mirror tab)

export type OnecMirrorState = 'all' | 'active' | 'missing' | 'deleted';

/** `GET /onec/etl/mirror` row (no data body); mirrors backend `OnecEtlAdminService.listMirror`. */
export interface OnecMirrorRow {
  sourceKey: string;
  code: string | null;
  description: string | null;
  deleted: boolean;
  missingInSourceAt: string | null;
  sourceUpdatedAt: string | null;
  updatedAt: string;
}

export interface OnecMirrorListResult {
  total: number;
  rows: OnecMirrorRow[];
}

/** `GET /onec/etl/mirror/row`; mirrors backend `OnecEtlAdminService.getMirrorRow`. */
export interface OnecMirrorRowDetail {
  sourceKey: string;
  entity: string;
  deleted: boolean;
  data: Record<string, unknown>;
  sourceUpdatedAt: string | null;
  missingInSourceAt: string | null;
  firstSeenRun: string | null;
  lastRunId: string | null;
  updatedAt: string;
}

/** `POST /onec/agents/:agentId/etl/entities/:entity/revoke` result. */
export interface OnecEntityRevokeResult {
  entity: string;
  revoked: true;
  configVersion: number | null;
  clean: boolean;
}

/** `POST /onec/agents/:agentId/etl/entities/:entity/restore` result. */
export interface OnecEntityRestoreResult {
  entity: string;
  revoked: false;
}

/** `POST /onec/sources/:sourceId/rebaseline` result. */
export interface OnecSourceRebaselineResult {
  sourceId: number;
  generation: number;
  abandonedRuns: number;
  configVersion: number | null;
  publishPending: boolean;
  identityAccepted: boolean;
}

export type OnecEtlRunStatus = 'receiving' | 'completed' | 'abandoned';
export type OnecEtlRunMode = 'bootstrap_full' | 'entity_reload' | 'incremental' | null;

/** One entity's outcome inside a run's completion payload (agent RunCompletionV2/PartialV1). */
export interface OnecEtlRunEntitySummary {
  entity: string;
  status: 'done' | 'failed';
  readScope?: OnecEtlReadScope;
  completeness?: OnecEtlCompleteness;
  errorCode: string | null;
  errorMessage?: string | null;
  rows?: number;
  rowsRead?: number;
}

/** `GET /onec/etl/runs[?agentId=]`; mirrors backend `runView()`. */
export interface OnecEtlRun {
  runId: string;
  agentId: string;
  sourceId: number;
  sourceGeneration: number;
  status: OnecEtlRunStatus;
  mode: OnecEtlRunMode;
  modeOrigin: string | null;
  commandId: string | null;
  batchCount: number;
  rowTotal: number;
  entitiesFailed: number | null;
  entities: OnecEtlRunEntitySummary[] | null;
  createdAt: string;
  firstBatchAt: string | null;
  completedAt: string | null;
}

export type OnecEtlBatchStatus = 'receiving' | 'stored' | 'parsing' | 'parsed' | 'invalid' | 'discarded' | 'finalized';

export interface OnecEtlBatch {
  batchId: string;
  entity: string;
  status: OnecEtlBatchStatus;
  rowCount: number;
  parsedRows: number | null;
  invalidReason: string | null;
  parseAttempt: number;
  receivedAt: string | null;
  acknowledged: boolean;
}

/** `GET /onec/etl/runs/:runId`: the run plus its batches. */
export interface OnecEtlRunDetail extends OnecEtlRun {
  batches: OnecEtlBatch[];
}

// ---------------------------------------------------------------- «Сопоставление» (matching tab, E3c, read-only)

export type OnecMatchStatus = 'matched' | 'ambiguous' | 'unmatched';
export type OnecMatchStatusFilter = 'all' | OnecMatchStatus;
export type OnecMatchRoleFilter = 'all' | 'buyer' | 'supplier';
export type OnecMatchKind = 'client' | 'supplier';
export type OnecMatchBy = 'ref_key' | 'name' | 'phone';

export interface OnecCounterpartyMatch {
  kind: OnecMatchKind;
  id: number;
  name: string;
  by: OnecMatchBy[];
}

export interface OnecCounterpartySuggestion {
  kind: OnecMatchKind;
  id: number;
  name: string;
  score: number;
}

/** `GET /onec/etl/matching/counterparties` row; mirrors backend `OnecMatchingService.counterparties`. */
export interface OnecCounterpartyMatchRow {
  sourceKey: string;
  code: string | null;
  name: string | null;
  fullName: string | null;
  bin: string | null;
  binValid: boolean | null;
  buyer: boolean;
  supplier: boolean;
  deleted: boolean;
  missing: boolean;
  status: OnecMatchStatus;
  matches: OnecCounterpartyMatch[];
  /** Up to 3 similar-name ERP candidates; populated only for `status === 'unmatched'` and only when `suggestionsAvailable`. */
  suggestions: OnecCounterpartySuggestion[];
}

export interface OnecCounterpartyMatchSummary {
  total: number;
  buyers: number;
  suppliers: number;
  matched: number;
  ambiguous: number;
  unmatched: number;
  byRefKey: number;
  byName: number;
  byPhone: number;
}

/** `GET /onec/etl/matching/counterparties`; mirrors backend `OnecMatchingService.counterparties`. */
export interface OnecCounterpartyMatchResult {
  summary: OnecCounterpartyMatchSummary;
  /** false when pg_trgm is not installed: the "Похожие" column has nothing to show. */
  suggestionsAvailable: boolean;
  total: number;
  rows: OnecCounterpartyMatchRow[];
}

export interface OnecItemTypeCount {
  type: string;
  total: number;
}

/** `GET /onec/etl/matching/items` category row; mirrors backend `OnecMatchingService.itemDistribution`. */
export interface OnecItemCategoryDistribution {
  /** null = items with no 1C category (backend groups them together). */
  categoryKey: string | null;
  categoryName: string | null;
  defaultType: string | null;
  total: number;
  deleted: number;
  withPrice: number;
  withStock: number;
  /** Items absent from the latest full read (not counted in total). */
  missing: number;
  byType: OnecItemTypeCount[];
}

/** `GET /onec/etl/matching/items`; mirrors backend `OnecMatchingService.itemDistribution`. */
export interface OnecItemDistributionResult {
  total: number;
  categories: OnecItemCategoryDistribution[];
}
