import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { OnecAgentModule } from '../onec-agent/onec-agent.module';
import { PartyContactsModule } from '../party-contacts/party-contacts.module';
import { OnecWriteController } from './onec-write.controller';
import { OnecWriteService } from './onec-write.service';

/** ERP → 1C business commands, phase 1 (plan 1c-agent 2026-11-04): intents, attempts and their results. */
@Module({
  imports: [DatabaseModule, PermissionsModule, OnecAgentModule, PartyContactsModule],
  controllers: [OnecWriteController],
  providers: [OnecWriteService, PermissionsGuard],
})
export class OnecWriteModule {}
