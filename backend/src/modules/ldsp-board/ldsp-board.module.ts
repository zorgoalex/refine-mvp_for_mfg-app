import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { PgLdspBoardRepository } from './adapters/pg-ldsp-board-repository';
import { LdspBoardController } from './http/ldsp-board.controller';
import { LdspBoardRuntimeConfigService } from './ldsp-board-runtime-config.service';

/** «ЛДСП-работы»: the saw orders by production stage. Reads the tables of the saw orders, owns the board state. */
@Module({
  imports: [DatabaseModule, PermissionsModule],
  controllers: [LdspBoardController],
  providers: [LdspBoardRuntimeConfigService, PgLdspBoardRepository, PermissionsGuard],
})
export class LdspBoardModule {}
