import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from '../../database/database.module';
import { DbReaderAgentsRepository, DbReaderQueryLog } from './db-reader-agents';
import type { BackendEnv } from '../../config/env.validation';
import {
  DbReaderAdhocRunner,
  DbReaderExecutor,
  DisabledDbReaderAdhocRunner,
  DisabledDbReaderExecutor,
  ReplicaDbReaderAdhocRunner,
  ReplicaDbReaderExecutor,
} from './db-reader-executor';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { DbReaderAgentGuard, DbReaderGatewayConfig, DbReaderGatewayService } from './db-reader-gateway';
import { DbReaderGatewayController } from './db-reader-gateway.controller';
import { DbReaderRuntime } from './db-reader-runtime.service';

/**
 * DB reader: read-only access to the hot-standby replica (plan spec_erp/plans/db-reader, v4.1 §§17–19).
 * Contract version DB_READER_EXECUTOR_CONTRACT_VERSION. ERP modules (CorelDRAW) inject `DbReaderExecutor`: with
 * BACKEND_ENABLE_DB_READER_INTERNAL off it is the disabled stub, on — the replica executor (503 Disabled until the
 * replica connection passes its startup check). The ad-hoc SQL runner serves only the agents' gateway of this
 * module (BACKEND_ENABLE_DB_READER_HTTP, its own listener — db-reader-http.ts) and is not exported.
 */
@Module({
  imports: [DatabaseModule, RateLimitModule],
  controllers: [DbReaderGatewayController],
  providers: [
    DbReaderRuntime,
    DbReaderGatewayConfig,
    DbReaderAgentsRepository,
    DbReaderQueryLog,
    DbReaderAgentGuard,
    DbReaderGatewayService,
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
  // the gateway config and service also serve «Агенты чтения БД» (DbReaderAdminModule: epoch, cancel on revoke)
  exports: [DbReaderExecutor, DbReaderGatewayConfig, DbReaderGatewayService],
})
export class DbReaderModule {}
