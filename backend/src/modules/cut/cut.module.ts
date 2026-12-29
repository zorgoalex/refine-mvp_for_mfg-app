import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { FreecutClient } from './adapters/freecut-client';
import { PgCutRepository } from './adapters/pg-cut-repository';
import { UnavailableCutRepository } from './adapters/unavailable-cut-repository';
import { CutService } from './application/cut.service';
import { CutConfigAdminService } from './application/cut-config-admin.service';
import { CutPdfCache } from './application/cut-pdf-cache';
import { PgCutConfigAdminRepository } from './adapters/pg-cut-config-admin-repository';
import { UnavailableCutConfigAdminRepository } from './adapters/unavailable-cut-config-admin-repository';
import { CutRuntimeConfigService } from './http/cut-runtime-config.service';
import { CutController } from './http/cut.controller';
import { CutConfigController } from './http/cut-config.controller';

@Module({
  imports: [DatabaseModule],
  controllers: [CutController, CutConfigController],
  providers: [
    CutRuntimeConfigService,
    CutPdfCache,
    {
      provide: FreecutClient,
      useFactory: (runtimeConfig: CutRuntimeConfigService) => new FreecutClient({
        baseUrl: runtimeConfig.getFreecutBaseUrl() ?? '',
        timeoutMs: runtimeConfig.getFreecutTimeoutMs(),
      }),
      inject: [CutRuntimeConfigService],
    },
    {
      provide: CutService,
      useFactory: (database: DatabaseService, runtimeConfig: CutRuntimeConfigService, freecut: FreecutClient) => {
        if (!database.isConfigured) {
          return new CutService({ cut: new UnavailableCutRepository() });
        }
        return new CutService({
          cut: new PgCutRepository(database, freecut, undefined, {
            nativePortraitWriter: runtimeConfig.isNativePortraitWriterEnabled(),
            heuristicAutoThresholdInstances: runtimeConfig.getHeuristicAutoThresholdInstances(),
          }),
        });
      },
      inject: [DatabaseService, CutRuntimeConfigService, FreecutClient],
    },
    {
      provide: CutConfigAdminService,
      useFactory: (database: DatabaseService, freecut: FreecutClient) => {
        if (!database.isConfigured) {
          return new CutConfigAdminService({ config: new UnavailableCutConfigAdminRepository() });
        }
        return new CutConfigAdminService({ config: new PgCutConfigAdminRepository(database), engineVersion: freecut });
      },
      inject: [DatabaseService, FreecutClient],
    },
  ],
})
export class CutModule {}
