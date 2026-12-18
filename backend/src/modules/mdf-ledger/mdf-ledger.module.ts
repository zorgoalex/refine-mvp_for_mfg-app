import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { MdfLedgerShadowService } from './application/mdf-ledger-shadow.service';

/** МДФ-учёт: stage 3 runs only the shadow reconstructor (off by default, BACKEND_MDF_LEDGER_SHADOW). */
@Module({ imports: [DatabaseModule],
  providers: [{ provide: MdfLedgerShadowService, useFactory: (db: DatabaseService) => new MdfLedgerShadowService(db), inject: [DatabaseService] }] })
export class MdfLedgerModule {}
