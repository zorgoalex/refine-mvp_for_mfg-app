import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { PgLabelPrintSawOrdersRepository } from '../label-print/adapters/pg-label-print-saw-orders-repository';
import { PgLdspBoardRepository } from './adapters/pg-ldsp-board-repository';
import { LdspBoardAutomationService } from './application/ldsp-board-automation.service';
import { LdspBoardController } from './http/ldsp-board.controller';
import { LdspBoardRuntimeConfigService } from './ldsp-board-runtime-config.service';

/**
 * «ЛДСП-работы»: the saw orders by production stage. Reads the tables of the saw orders, owns the board state.
 * The rules of «Автостатусы» move the cards by the printed labels: the count of labels is the one of «Печать бирок»
 * (its read-only repository is provided here as well — it has no state of its own).
 */
@Module({
  imports: [DatabaseModule, PermissionsModule],
  controllers: [LdspBoardController],
  providers: [LdspBoardRuntimeConfigService, PgLdspBoardRepository, PgLabelPrintSawOrdersRepository, LdspBoardAutomationService,
    PermissionsGuard],
})
export class LdspBoardModule {}
