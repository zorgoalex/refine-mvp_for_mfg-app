import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { OnecAgentModule } from '../onec-agent/onec-agent.module';
import { ClientCounterpartyAutolinkRepository } from './client-counterparty-autolink.repository';
import { ClientCounterpartyAutolinkService } from './client-counterparty-autolink.service';
import { ClientCounterpartyCreationController } from './client-counterparty-creation.controller';
import { ClientFromCounterpartyRepository } from './client-counterparty-creation.repository';
import { ClientCounterpartyAutocreateService } from './client-counterparty-creation.service';
import { ClientCounterpartyRepository } from './client-counterparty.repository';
import { ClientOnecDocumentsController } from './client-onec-documents.controller';
import { ClientOnecDocumentsService } from './client-onec-documents.service';
import { PartyContactsController } from './party-contacts.controller';
import { PartyContactsRepository } from './party-contacts.repository';
import { SupplierCounterpartyRepository } from './supplier-counterparty.repository';
import { SupplierOnecContactsRepository } from './supplier-onec-contacts.repository';
import { SupplierOnecContactsService } from './supplier-onec-contacts.service';

/** Contacts of suppliers, vendors and clients, and the supplier / client ↔ 1C counterparty links (the directories themselves stay on Hasura). */
@Module({
  imports: [DatabaseModule, PermissionsModule, OnecAgentModule],
  controllers: [PartyContactsController, ClientOnecDocumentsController, ClientCounterpartyCreationController],
  providers: [PartyContactsRepository, SupplierCounterpartyRepository, SupplierOnecContactsRepository, SupplierOnecContactsService, ClientCounterpartyRepository, ClientCounterpartyAutolinkRepository, ClientCounterpartyAutolinkService, ClientFromCounterpartyRepository, ClientCounterpartyAutocreateService, ClientOnecDocumentsService, PermissionsGuard],
  exports: [PartyContactsRepository, SupplierCounterpartyRepository, ClientCounterpartyRepository, SupplierOnecContactsService],
})
export class PartyContactsModule {}
