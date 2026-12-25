import { CorelModule } from './modules/corel/corel.module';
import { Module } from '@nestjs/common';
import { CadModule } from './modules/cad/cad.module';
import { ConfigModule } from '@nestjs/config';
import { validateEnvForNest } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { DeadlinesModule } from './modules/deadlines/deadlines.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { NotificationsEngineModule } from './modules/notifications-engine/notifications-engine.module';
import { StatusAutomationModule } from './modules/status-automation/status-automation.module';
import { HealthModule } from './modules/health/health.module';
import { ClientPhonesModule } from './modules/client-phones/client-phones.module';
import { ClientScreenModule } from './modules/client-screen/client-screen.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { PartyContactsModule } from './modules/party-contacts/party-contacts.module';
import { OnecWriteModule } from './modules/onec-write/onec-write.module';
import { MaterialSuppliersModule } from './modules/material-suppliers/material-suppliers.module';
import { BazisSawOrdersModule } from './modules/bazis-saw-orders/bazis-saw-orders.module';
import { LabelPrintModule } from './modules/label-print/label-print.module';
import { DbReaderModule } from './modules/db-reader/db-reader.module';
import { DbReaderAdminModule } from './modules/db-reader/db-reader-admin.module';
import { LdspBoardModule } from './modules/ldsp-board/ldsp-board.module';
import { ClientContactsModule } from './modules/client-contacts/client-contacts.module';
import { IntegrationDuplicatesModule } from './modules/integration-duplicates/integration-duplicates.module';
import { ClientMergeModule } from './modules/client-merge/client-merge.module';
import { CncTelegramModule } from './modules/cnc-telegram/cnc-telegram.module';
import { CrmSyncModule } from './modules/crm-sync/crm-sync.module';
import { BazisModule } from './modules/bazis/bazis.module';
import { BazisCutModule } from './modules/bazis-cut/bazis-cut.module';
import { DowelingModule } from './modules/doweling/doweling.module';
import { CutModule } from './modules/cut/cut.module';
import { LabelsModule } from './modules/labels/labels.module';
import { SheetMaterialsModule } from './modules/sheet-materials/sheet-materials.module';
import { OrdersModule } from './modules/orders/orders.module';
import { OrderRealtimeModule } from './modules/order-realtime/order-realtime.module';
import { ClientsReadModule } from './modules/clients-read/clients-read.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { PaymentsOnecModule } from './modules/payments-onec/payments-onec.module';
import { ProductionActionsModule } from './modules/production-actions/production-actions.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { GroupsModule } from './modules/groups/groups.module';
import { OrgModule } from './modules/org/org.module';
import { ProfileModule } from './modules/profile/profile.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { UsersModule } from './modules/users/users.module';
import { VlmModule } from './modules/vlm/vlm.module';
import { PermissionsModule } from './permissions/permissions.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { RequestContextModule } from './common/request-context/request-context.module';
import { PerformanceModule } from './performance/performance.module';
import { WhatsAppModule } from './modules/whatsapp/whatsapp.module';
import { OnecAgentModule } from './modules/onec-agent/onec-agent.module';
import { MessengerModule } from './modules/messenger/messenger.module';
import { MdfBoardModule } from './modules/mdf-board/mdf-board.module';
import { ReferenceCatalogImportModule } from './modules/reference-catalog-import/reference-catalog-import.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { OnecSyncModule } from './modules/onec-sync/onec-sync.module';
import { MdfLedgerModule } from './modules/mdf-ledger/mdf-ledger.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnvForNest,
    }),
    RequestContextModule,
    RateLimitModule,
    PerformanceModule,
    DatabaseModule,
    CadModule,
    AuditModule,
    AuthModule,
    ClientPhonesModule,
    ClientScreenModule,
    EmployeesModule,
    PartyContactsModule,
    OnecWriteModule,
    MaterialSuppliersModule,
    BazisSawOrdersModule,
    LabelPrintModule,
    DbReaderModule,
    DbReaderAdminModule,
    LdspBoardModule,
    ClientContactsModule,
    IntegrationDuplicatesModule,
    ClientMergeModule,
    CncTelegramModule,
    CrmSyncModule,
    BazisModule,
    BazisCutModule,
    DowelingModule,
    CutModule,
    LabelsModule,
    SheetMaterialsModule,
    DeadlinesModule,
    NotificationsModule,
    NotificationsEngineModule,
    StatusAutomationModule,
    HealthModule,
    OrderRealtimeModule,
    OrdersModule,
    CorelModule,
    ClientsReadModule,
    PaymentsModule,
    PaymentsOnecModule,
    ProductionActionsModule,
    ProjectsModule,
    GroupsModule,
    OrgModule,
    ProfileModule,
    CatalogModule,
    UsersModule,
    VlmModule,
    PermissionsModule,
    WhatsAppModule,
    OnecAgentModule,
    MessengerModule,
    MdfBoardModule,
    ReferenceCatalogImportModule,
    InventoryModule,
    OnecSyncModule,
    MdfLedgerModule,
  ],
})
export class AppModule {}
