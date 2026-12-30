import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { PermissionsModule } from '../../permissions/permissions.module';
import { PermissionsService } from '../../permissions/permissions.service';
import { MdfPublishedBoardController } from './http/mdf-published-board.controller';
import { MdfPublishedBoardService } from './application/mdf-published-board.service';

@Module({ imports: [DatabaseModule,PermissionsModule], controllers: [MdfPublishedBoardController],
  providers: [{ provide: MdfPublishedBoardService,useFactory: (db: DatabaseService,permissions: PermissionsService) =>
    new MdfPublishedBoardService(db,permissions),inject: [DatabaseService,PermissionsService] }] })
export class MdfBoardModule {}
