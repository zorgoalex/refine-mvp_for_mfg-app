import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsModule } from '../../permissions/permissions.module';
import { WhatsAppModule } from '../whatsapp/whatsapp.module';
import { PgOnecCommandRepository } from './adapters/pg-onec-command-repository';
import { PgOnecEtlRepository } from './adapters/pg-onec-etl-repository';
import { PgOnecMatchingRepository } from './adapters/pg-onec-matching-repository';
import { PgOnecRepository } from './adapters/pg-onec-repository';
import { OnecAdminService } from './application/onec-admin.service';
import { OnecAgentProtocolService } from './application/onec-agent-protocol.service';
import { OnecAlertProjector } from './application/onec-alert-projector';
import { OnecAlertNotifier } from './application/onec-alert-notifier';
import { OnecAlertNotificationSettingsService } from './application/onec-alert-notification-settings.service';
import { PgOnecAlertNotificationsRepository } from './adapters/pg-onec-alert-notifications-repository';
import { OnecAlertsPort } from './application/onec-alerts-port';
import { OnecAuditWriter } from './application/onec-audit';
import { OnecCommandWakeups } from './application/onec-command-wakeups';
import { OnecOutboxRelayKick } from './application/onec-outbox-relay-kick';
import { OnecCommandsService } from './application/onec-commands.service';
import { OnecEtlAdminService } from './application/onec-etl-admin.service';
import { OnecJournalService } from './application/onec-journal.service';
import { PgOnecJournalRepository } from './adapters/pg-onec-journal-repository';
import { OnecEtlCompletionService } from './application/onec-etl-completion.service';
import { OnecEtlEvents } from './application/onec-etl-events';
import { OnecEtlIngestService } from './application/onec-etl-ingest.service';
import { OnecEtlParserService } from './application/onec-etl-parser.service';
import { OnecEtlRevocationService } from './application/onec-etl-revocation.service';
import { OnecMatchingService } from './application/onec-matching.service';
import { OnecWriteMappingsService } from './application/onec-write-mappings.service';
import { OnecWriteMappingsController } from './http/onec-write-mappings.controller';
import { OnecMonitorService } from './application/onec-monitor.service';
import { OnecNightlyFullSyncService } from './application/onec-nightly-full-sync.service';
import { OnecAdminController } from './http/onec-admin.controller';
import { OnecAgentAuthGuard } from './http/onec-agent-auth.guard';
import { OnecAgentController } from './http/onec-agent.controller';
import { OnecPermissionsGuard } from './http/onec-permissions.guard';
import { OnecRuntimeConfigService } from './onec-runtime-config.service';
import { OnecCatalogReader } from './onec-catalog-reader';
import { PgOnecStockSnapshotStore } from './adapters/pg-onec-stock-snapshot-store';
import { OnecStockSnapshotsService } from './application/onec-stock-snapshots.service';
import { ONEC_STOCK_SNAPSHOTS } from './onec-stock-snapshots.port';
import { OnecCommandCompletionHooks } from './application/onec-command-completion-hooks';

/**
 * 1C agent integration (transport). Business mapping (orders, payments,
 * catalog) lives in a separate module and talks to this one only through
 * its queue port and module outbox events.
 */
@Module({
  // WhatsApp — the notification channel of 1C alerts (plan 2026-10-19 §5); WhatsApp never imports 1C modules.
  imports: [DatabaseModule, PermissionsModule, WhatsAppModule],
  controllers: [OnecAgentController, OnecAdminController, OnecWriteMappingsController],
  providers: [
    OnecRuntimeConfigService,
    PgOnecRepository,
    OnecAuditWriter,
    OnecAgentProtocolService,
    OnecAdminService,
    OnecAlertProjector,
    PgOnecAlertNotificationsRepository,
    OnecAlertNotifier,
    OnecAlertNotificationSettingsService,
    OnecAlertsPort,
    OnecMonitorService,
    OnecNightlyFullSyncService,
    OnecAgentAuthGuard,
    OnecPermissionsGuard,
    PgOnecCommandRepository,
    OnecCommandWakeups,
    OnecOutboxRelayKick,
    OnecCommandsService,
    OnecCommandCompletionHooks,
    PgOnecEtlRepository,
    OnecEtlParserService,
    OnecEtlIngestService,
    OnecEtlCompletionService,
    OnecEtlEvents,
    OnecEtlAdminService,
    PgOnecJournalRepository,
    OnecJournalService,
    OnecEtlRevocationService,
    PgOnecMatchingRepository,
    OnecMatchingService,
    OnecWriteMappingsService,
    OnecCatalogReader,
    PgOnecStockSnapshotStore,
    OnecStockSnapshotsService,
    { provide: ONEC_STOCK_SNAPSHOTS, useExisting: OnecStockSnapshotsService },
  ],
  // Port for business modules (E4): OnecCommandsService.enqueue(tx, …).
  // Port of stock snapshots at a date for the inventory module: the token ONEC_STOCK_SNAPSHOTS, or the class behind
  // it for a consumer that binds the token in its own module (`inject: [OnecStockSnapshotsService]`).
  exports: [OnecCommandsService, OnecCommandCompletionHooks, PgOnecRepository, OnecCatalogReader, OnecEtlEvents, OnecAlertsPort, OnecRuntimeConfigService, ONEC_STOCK_SNAPSHOTS, OnecStockSnapshotsService],
})
export class OnecAgentModule {}
