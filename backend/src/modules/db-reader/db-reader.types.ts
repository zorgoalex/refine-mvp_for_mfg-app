// The shared internal interface of the DB reader (spec_erp/plans/db-reader/2026-12-04-db-reader-connector-plan.md
// v4.1 §§17–19; agreement with the CorelDRAW module: Corel-db-reader-agreement.md, 14.12.2026).
// Two consumers read the hot-standby replica through one engine (queue, lanes, source and freshness checks, cursor
// limits, mandatory audit):
// - ERP modules (CorelDRAW) through `DbReaderExecutor` — fixed operations registered at startup; at run time only the
//   operation id and its parameters, never SQL;
// - the HTTP gateway of analytic agents through `DbReaderAdhocRunner` (module-internal, not exported) — SQL that
//   already passed the gateway's parse-tree validation.
//
// Consumers map `DbReaderError` to their HTTP answer themselves (`dbReaderHttpAnswer`): the global error filter does
// not know these errors and would answer 500.

/** Version of this contract; the CorelDRAW module checks it before integration. */
export const DB_READER_EXECUTOR_CONTRACT_VERSION = '1.2.0';

/** Id of an operation registered at startup, e.g. `corel.orders.search`. */
export type OperationId = string;

export type DbReaderLane = 'interactive' | 'analytics';
/** bounded — data not older than the analytics limit (60 s); strict — the replica has applied the primary WAL position
 * taken once for this request before any audit write (pg_current_wal_insert_lsn), waiting up to 3 s. */
export type DbReaderFreshness = 'bounded' | 'strict';
/** page — a page is a valid answer; complete — all rows or an error, never a part. */
export type DbReaderResultMode = 'page' | 'complete';

export type DbReaderOutcome =
  | 'ok'
  | 'disabled'
  | 'paused'
  | 'stale'
  | 'source_mismatch'
  | 'overloaded'
  | 'result_too_large'
  | 'audit_unavailable'
  | 'timeout'
  | 'canceled'
  | 'error';

export interface DbReaderAuditContext {
  operationId: OperationId;
  requestId: string;
  lane: DbReaderLane;
  freshness: DbReaderFreshness;
}

export interface DbReaderAuditFinish {
  outcome: DbReaderOutcome;
  /** Rows of the result released to the consumer; null — no result was released (any error, even after FETCH). */
  rowCount: number | null;
  /** true — a released `page` result cut by maxRows/maxBytes; false — a released full result; null — no result was
   * released (e.g. ResultTooLarge in `complete`, Timeout after some FETCH). */
  truncated: boolean | null;
  /** SQLSTATE of a PostgreSQL error (e.g. 57014), never its message text; null — no PostgreSQL error. */
  errorSqlState: string | null;
  durationMs: number;
}

/**
 * Both hooks are mandatory: a failure of either blocks the answer (audit-first, AGENTS.md principle 6).
 * Guarantee: `onFinish` is called exactly once if and only if `onAdmit` resolved — for success and for every error
 * after admission (Stale, Paused, Timeout, ResultTooLarge, Canceled, QueryFailed, AgentRevoked, …). Errors before
 * admission (Disabled, Overloaded, UnknownOperation, a throwing `onAdmit`) call no `onFinish`.
 */
export interface DbReaderAuditHooks {
  /** Before execution: the admission record. A throw → AuditUnavailable, nothing is executed. */
  onAdmit(ctx: DbReaderAuditContext): Promise<void>;
  /** Before the result is released: the result record. A throw → AuditUnavailable, nothing is released. */
  onFinish(ctx: DbReaderAuditContext, finish: DbReaderAuditFinish): Promise<void>;
}

export interface DbReaderRunOptions {
  lane: DbReaderLane;
  freshness: DbReaderFreshness;
  result: DbReaderResultMode;
  maxRows: number;
  maxBytes: number;
  deadlineMs: number;
  requestId: string;
  /** Aborted when the client disconnects: the query is canceled on the replica. */
  signal: AbortSignal;
  audit: DbReaderAuditHooks;
}

export interface DbReaderColumn {
  name: string;
  /** PostgreSQL type name, e.g. `int8`, `text`, `numeric`, `timestamptz`. */
  type: string;
}

export interface DbReaderRunResult {
  /** Output columns in order. Fixed operations must have unique column names (checked on the first run). */
  columns: DbReaderColumn[];
  /** Rows as arrays in the order of `columns` (no loss on duplicate names; less memory than objects). */
  rows: unknown[][];
  /** false only in `page` mode when the limit cut the result. */
  complete: boolean;
  replicaLagMs: number;
  /** The replica WAL position the snapshot was taken at (server-side diagnostics; not for the end user). */
  appliedLsn: string;
}

/** Errors of the executor; each carries the HTTP status the consumer answers with. */
export abstract class DbReaderError extends Error {
  abstract readonly code:
    | 'Disabled'
    | 'Paused'
    | 'Stale'
    | 'SourceMismatch'
    | 'Overloaded'
    | 'ResultTooLarge'
    | 'AuditUnavailable'
    | 'Timeout'
    | 'Canceled'
    | 'QueryFailed'
    | 'AgentRevoked'
    | 'UnknownOperation';
  abstract readonly httpStatus: 400 | 401 | 429 | 422 | 499 | 503 | 500;
  /** Seconds for Retry-After (503 Stale/Paused/Disabled), when a retry makes sense. */
  readonly retryAfterSeconds?: number;
}

export class DbReaderDisabledError extends DbReaderError {
  readonly code = 'Disabled' as const;
  readonly httpStatus = 503 as const;
  readonly retryAfterSeconds = 300;
  constructor() { super('DB reader is switched off'); }
}
export class DbReaderPausedError extends DbReaderError {
  readonly code = 'Paused' as const;
  readonly httpStatus = 503 as const;
  readonly retryAfterSeconds = 30;
  constructor() { super('DB reader is paused'); }
}
export class DbReaderStaleError extends DbReaderError {
  readonly code = 'Stale' as const;
  readonly httpStatus = 503 as const;
  readonly retryAfterSeconds = 5;
  constructor() { super('The replica has not caught up'); }
}
export class DbReaderSourceMismatchError extends DbReaderError {
  readonly code = 'SourceMismatch' as const;
  readonly httpStatus = 503 as const;
  constructor() { super('The replica is not a verified copy of the primary'); }
}
export class DbReaderOverloadedError extends DbReaderError {
  readonly code = 'Overloaded' as const;
  readonly httpStatus = 429 as const;
  readonly retryAfterSeconds = 2;
  constructor() { super('The DB reader queue is full'); }
}
export class DbReaderResultTooLargeError extends DbReaderError {
  readonly code = 'ResultTooLarge' as const;
  readonly httpStatus = 422 as const;
  constructor() { super('The complete result exceeds the limit'); }
}
export class DbReaderAuditUnavailableError extends DbReaderError {
  readonly code = 'AuditUnavailable' as const;
  readonly httpStatus = 503 as const;
  constructor() { super('The mandatory audit record could not be written'); }
}
export class DbReaderTimeoutError extends DbReaderError {
  readonly code = 'Timeout' as const;
  readonly httpStatus = 503 as const;
  constructor() { super('The DB reader deadline passed'); }
}
/** The consumer's signal aborted (client disconnected); the query was canceled on the replica. 499 = no answer
 * reaches the client anyway; logged as `canceled`. */
export class DbReaderCanceledError extends DbReaderError {
  readonly code = 'Canceled' as const;
  readonly httpStatus = 499 as const;
  constructor() { super('The request was canceled'); }
}
/** PostgreSQL rejected the query on the replica (permission on a closed column, temp_file_limit, row larger than
 * 256 KB, recovery conflict, bad SQL of an agent, …). Carries only the SQLSTATE, never the driver's message. */
export class DbReaderQueryError extends DbReaderError {
  readonly code = 'QueryFailed' as const;
  readonly httpStatus = 400 as const;
  constructor(readonly sqlState: string | null) { super('The query was rejected by the database'); }
}
/** The agent's key was revoked (checked at admission, after the queue and before every FETCH). */
export class DbReaderAgentRevokedError extends DbReaderError {
  readonly code = 'AgentRevoked' as const;
  readonly httpStatus = 401 as const;
  constructor() { super('The agent key is revoked'); }
}
/** A programming error of the consumer: the operation id was never registered. */
export class DbReaderUnknownOperationError extends DbReaderError {
  readonly code = 'UnknownOperation' as const;
  readonly httpStatus = 500 as const;
  constructor(id: string) { super(`Unknown DB reader operation: ${id}`); }
}

/** Options of an ad-hoc (agent) read: the same as a fixed operation plus the agent whose key is checked again
 * before every FETCH (revocation stops a running cursor, plan §14.8). */
export interface DbReaderAdhocOptions extends DbReaderRunOptions {
  /** The audit operation id of the gateway endpoint (DbReaderAuditContext.operationId). */
  operationId: 'db_reader.query' | 'db_reader.rows' | 'db_reader.schema';
  agentId: string;
  /** Key revocation only (pauses are the executor's own gate): false → DbReaderAgentRevokedError before the next
   * FETCH, after the queue and at admission. */
  isAgentActive: () => Promise<boolean>;
}

/** Result of an ad-hoc read: each row is a JSON object text as the replica produced it (row_to_json), joined by the
 * gateway without parsing (plan §14.2 memory budget). Output column names must be unique — a query with duplicate
 * names is rejected (QueryFailed, SQLSTATE 42702) before execution, so no JSON key is lost; `columns` come from the
 * statement description (Describe), in output order. */
export interface DbReaderAdhocResult {
  columns: DbReaderColumn[];
  rowsJson: string[];
  complete: boolean;
  replicaLagMs: number;
  appliedLsn: string;
}

/** HTTP answer of a consumer for an executor error: status, Retry-After and a safe body without diagnostics. */
export function dbReaderHttpAnswer(error: DbReaderError): {
  status: number;
  /** Only for QueryFailed: the SQLSTATE (safe — a code, not the message). */
  sqlState?: string;
  retryAfterSeconds?: number;
  body: { code: string; message: string };
} {
  const messages: Record<DbReaderError['code'], string> = {
    Disabled: 'Чтение базы временно выключено',
    Paused: 'Чтение базы приостановлено, повторите позже',
    Stale: 'Копия базы ещё не догнала изменения, повторите',
    SourceMismatch: 'Копия базы недоступна',
    Overloaded: 'Слишком много запросов, повторите через пару секунд',
    ResultTooLarge: 'Результат слишком большой',
    AuditUnavailable: 'Журнал недоступен, результат не выдан',
    Timeout: 'Запрос не уложился во время',
    Canceled: 'Запрос отменён',
    QueryFailed: 'База отклонила запрос',
    AgentRevoked: 'Ключ агента отозван',
    UnknownOperation: 'Внутренняя ошибка',
  };
  return {
    status: error.httpStatus,
    ...(error instanceof DbReaderQueryError && error.sqlState ? { sqlState: error.sqlState } : {}),
    ...(error.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
    body: { code: `DB_READER_${error.code.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}`, message: messages[error.code] },
  };
}
