import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { PgBazisAgentsAdminRepository } from './adapters/pg-bazis-agents-admin-repository';
import { PgBazisAgentsRepository } from './adapters/pg-bazis-agents-repository';
import { OnecSyncModule } from '../onec-sync/onec-sync.module';
import { PgBazisSawOnecRepository } from './adapters/pg-bazis-saw-onec-repository';
import { BazisSawOnecMatchService } from './application/bazis-saw-onec-match.service';
import { PgBazisSawReadRepository } from './adapters/pg-bazis-saw-read-repository';
import { PgBazisSawRepository } from './adapters/pg-bazis-saw-repository';
import { BazisSawIngestService } from './application/bazis-saw-ingest.service';
import { BazisSawRuntimeConfigService } from './bazis-saw-runtime-config.service';
import { BazisAgentAuthGuard } from './http/bazis-agent-auth.guard';
import { BazisAgentController } from './http/bazis-agent.controller';
import { BazisSawOrdersController } from './http/bazis-saw-orders.controller';

/**
 * «Заказы Базис-распила»: orders from the Bazis cutting folders. The agent on the managers' computers sends every
 * order folder as a document; ERP stores it at once and matches it to a 1C customer order later.
 */
@Module({
  imports: [DatabaseModule, RateLimitModule, PermissionsModule, OnecSyncModule],
  controllers: [BazisAgentController, BazisSawOrdersController],
  providers: [BazisSawRuntimeConfigService, PgBazisSawRepository, PgBazisAgentsRepository, BazisSawIngestService, BazisAgentAuthGuard,
    PgBazisSawReadRepository, PgBazisAgentsAdminRepository, PermissionsGuard, PgBazisSawOnecRepository, BazisSawOnecMatchService],
})
export class BazisSawOrdersModule {}
