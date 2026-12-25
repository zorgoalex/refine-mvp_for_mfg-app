import { DbReaderModule } from '../db-reader/db-reader.module';
import { AuthModule } from '../auth/auth.module';
import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsModule } from '../../permissions/permissions.module';
import { CorelAccess } from './corel.access';
import { CorelController } from './corel.controller';
import { CorelReader } from './corel.reader';
import { CorelService } from './corel.service';
import { CorelSessions } from './corel.sessions';

@Module({
  imports: [AuthModule, DatabaseModule, PermissionsModule, DbReaderModule],
  controllers: [CorelController],
  providers: [
    CorelAccess, CorelService, CorelSessions, AuditService,
    CorelReader,
  ],
})
export class CorelModule {}
