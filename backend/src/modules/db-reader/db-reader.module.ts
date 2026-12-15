import { Module } from '@nestjs/common';
import { DbReaderAdhocRunner, DbReaderExecutor, DisabledDbReaderAdhocRunner, DisabledDbReaderExecutor } from './db-reader-executor';

/**
 * DB reader: read-only access to the hot-standby replica (plan spec_erp/plans/db-reader, v4.1 §§17–19).
 * Contract version DB_READER_EXECUTOR_CONTRACT_VERSION. For now only the shared interface with a disabled executor:
 * consumers (the CorelDRAW module) inject `DbReaderExecutor`, register their fixed operations at startup and get
 * 503 Disabled on every run until the real executor and its flags (BACKEND_ENABLE_DB_READER_INTERNAL, etc.) land.
 */
@Module({
  providers: [
    { provide: DbReaderExecutor, useClass: DisabledDbReaderExecutor },
    // the agents' gateway only (same module); not exported — ERP modules cannot run SQL text
    { provide: DbReaderAdhocRunner, useClass: DisabledDbReaderAdhocRunner },
  ],
  exports: [DbReaderExecutor],
})
export class DbReaderModule {}
