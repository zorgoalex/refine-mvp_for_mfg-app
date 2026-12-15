import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import {
  DbReaderDisabledError,
  DbReaderUnknownOperationError,
  type DbReaderAdhocOptions,
  type DbReaderAdhocResult,
  type DbReaderRunOptions,
  type DbReaderRunResult,
  type OperationId,
} from './db-reader.types';

const OPERATION_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * The shared executor of read operations on the replica. Inject `DbReaderExecutor` (the abstract class is the DI
 * token). Operations are registered once, while modules start (`onModuleInit`); after the application bootstrap the
 * registry is sealed — a late `register` is a programming error.
 */
export abstract class DbReaderExecutor {
  abstract register(id: OperationId, sql: string): void;
  abstract run(id: OperationId, params: unknown[], opts: DbReaderRunOptions): Promise<DbReaderRunResult>;
}

/**
 * Ad-hoc reads of the analytic agents' gateway: SQL that already passed the gateway's parse-tree validation (one
 * SELECT, allowlisted functions). Module-internal — NOT exported by DbReaderModule, so ERP modules cannot pass SQL.
 */
export abstract class DbReaderAdhocRunner {
  abstract runAdhoc(sql: string, params: unknown[], opts: DbReaderAdhocOptions): Promise<DbReaderAdhocResult>;
}

/** Validation shared by every implementation: ids are dotted lowercase names, SQL is a non-empty fixed text. */
export class OperationRegistry {
  private readonly operations = new Map<OperationId, string>();
  private sealed = false;

  register(id: OperationId, sql: string): void {
    if (this.sealed) throw new Error(`DB reader operations are registered only at startup (${id})`);
    if (!OPERATION_ID.test(id)) throw new Error(`Invalid DB reader operation id: ${id}`);
    if (typeof sql !== 'string' || sql.trim() === '') throw new Error(`Empty SQL for DB reader operation ${id}`);
    if (this.operations.has(id)) throw new Error(`DB reader operation registered twice: ${id}`);
    this.operations.set(id, sql);
  }

  seal(): void {
    this.sealed = true;
  }

  get(id: OperationId): string {
    const sql = this.operations.get(id);
    if (sql === undefined) throw new DbReaderUnknownOperationError(id);
    return sql;
  }

  has(id: OperationId): boolean {
    return this.operations.has(id);
  }
}

/** The ad-hoc runner while the real one is not built or BACKEND_ENABLE_DB_READER_HTTP is off: always 503 Disabled. */
@Injectable()
export class DisabledDbReaderAdhocRunner extends DbReaderAdhocRunner {
  async runAdhoc(_sql: string, _params: unknown[], _opts: DbReaderAdhocOptions): Promise<DbReaderAdhocResult> {
    throw new DbReaderDisabledError();
  }
}

/**
 * The executor while the real one is not built or BACKEND_ENABLE_DB_READER_INTERNAL is off: registration works (so
 * consumers start and their registrations are checked), every run is refused with 503 Disabled. It never returns
 * data, never reads any database and never calls the audit hooks — nothing is admitted.
 */
@Injectable()
export class DisabledDbReaderExecutor extends DbReaderExecutor implements OnApplicationBootstrap {
  private readonly registry = new OperationRegistry();

  register(id: OperationId, sql: string): void {
    this.registry.register(id, sql);
  }

  onApplicationBootstrap(): void {
    this.registry.seal();
  }

  async run(id: OperationId, _params: unknown[], _opts: DbReaderRunOptions): Promise<DbReaderRunResult> {
    this.registry.get(id);
    throw new DbReaderDisabledError();
  }
}
