import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { DbReaderAdminService } from './db-reader-admin';
import { DbReaderAdminController } from './db-reader-admin.controller';
import { DbReaderModule } from './db-reader.module';

/**
 * «Агенты чтения БД» in ERP settings (db_reader.manage): keys of the external agents. Kept apart from DbReaderModule,
 * which ERP modules import for the executor without the permissions stack.
 */
@Module({
  imports: [DatabaseModule, PermissionsModule, DbReaderModule],
  controllers: [DbReaderAdminController],
  providers: [DbReaderAdminService, PermissionsGuard],
})
export class DbReaderAdminModule {}
