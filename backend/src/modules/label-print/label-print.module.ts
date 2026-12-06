import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { RateLimitModule } from '../../rate-limit/rate-limit.module';
import { PgLabelPrintAgentsRepository } from './adapters/pg-label-print-agents-repository';
import { PgLabelPrintReadRepository } from './adapters/pg-label-print-read-repository';
import { PgLabelPrintSawOrdersRepository } from './adapters/pg-label-print-saw-orders-repository';
import { LabelPrintAgentAuthGuard } from './http/label-print-agent-auth.guard';
import { LabelPrintAgentController } from './http/label-print-agent.controller';
import { LabelPrintController } from './http/label-print.controller';
import { LabelPrintSawOrdersController } from './http/label-print-saw-orders.controller';
import { LabelPrintRuntimeConfigService } from './label-print-runtime-config.service';

/**
 * «Печать бирок»: the journal of label print jobs of the saw centre. An agent on the machine's computer sees which
 * label file the machine program opened and which job went to the label printer, and sends that as events.
 */
@Module({
  imports: [DatabaseModule, RateLimitModule, PermissionsModule],
  controllers: [LabelPrintAgentController, LabelPrintController, LabelPrintSawOrdersController],
  providers: [LabelPrintRuntimeConfigService, PgLabelPrintAgentsRepository, PgLabelPrintReadRepository, PgLabelPrintSawOrdersRepository,
    LabelPrintAgentAuthGuard, PermissionsGuard],
})
export class LabelPrintModule {}
