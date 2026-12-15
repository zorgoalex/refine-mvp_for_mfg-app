import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import {
  DbReaderAdhocRunner,
  DbReaderExecutor,
  DisabledDbReaderAdhocRunner,
  DisabledDbReaderExecutor,
  ReplicaDbReaderAdhocRunner,
  ReplicaDbReaderExecutor,
} from './db-reader-executor';
import { DbReaderRuntime } from './db-reader-runtime.service';

/**
 * DB reader: read-only access to the hot-standby replica (plan spec_erp/plans/db-reader, v4.1 §§17–19).
 * Contract version DB_READER_EXECUTOR_CONTRACT_VERSION. ERP modules (CorelDRAW) inject `DbReaderExecutor`: with
 * BACKEND_ENABLE_DB_READER_INTERNAL off it is the disabled stub, on — the replica executor (503 Disabled until the
 * replica connection passes its startup check). The ad-hoc SQL runner is for the agents' gateway only and is not
 * exported.
 */
@Module({
  providers: [
    DbReaderRuntime,
    {
      provide: DbReaderExecutor,
      inject: [ConfigService, DbReaderRuntime],
      useFactory: (config: ConfigService<BackendEnv, true>, runtime: DbReaderRuntime) =>
        (config.get('BACKEND_ENABLE_DB_READER_INTERNAL', { infer: true }) === true
          ? new ReplicaDbReaderExecutor(runtime)
          : new DisabledDbReaderExecutor()),
    },
    {
      provide: DbReaderAdhocRunner,
      inject: [ConfigService, DbReaderRuntime],
      useFactory: (config: ConfigService<BackendEnv, true>, runtime: DbReaderRuntime) =>
        (config.get('BACKEND_ENABLE_DB_READER_HTTP', { infer: true }) === true
          ? new ReplicaDbReaderAdhocRunner(runtime)
          : new DisabledDbReaderAdhocRunner()),
    },
  ],
  exports: [DbReaderExecutor],
})
export class DbReaderModule {}
