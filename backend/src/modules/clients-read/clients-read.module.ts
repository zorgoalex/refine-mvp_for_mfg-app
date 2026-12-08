import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { PgClientListFactsRepository } from './adapters/pg-client-list-facts-repository';
import { ClientListFactsService } from './application/client-list-facts.service';
import { ClientListFactsController } from './http/client-list-facts.controller';
import { PgClientsAnalyticsRepository } from './adapters/pg-clients-analytics-repository';
import { ClientsAnalyticsService } from './application/clients-analytics.service';
import { ClientsAnalyticsController } from './http/clients-analytics.controller';
import { PgClientOrdersRepository } from './adapters/pg-client-orders-repository';
import { ClientOrdersService } from './application/client-orders.service';
import { ClientOrdersController } from './http/client-orders.controller';
import { PgClientPaymentsRepository } from './adapters/pg-client-payments-repository';
import { ClientPaymentsService } from './application/client-payments.service';
import { ClientPaymentsController } from './http/client-payments.controller';

/** Read models of the clients screens that the reference data source does not provide. */
@Module({
  imports: [DatabaseModule],
  controllers: [ClientListFactsController, ClientsAnalyticsController, ClientOrdersController, ClientPaymentsController],
  providers: [
    {
      provide: ClientListFactsService,
      useFactory: (database: DatabaseService) =>
        new ClientListFactsService({ read: new PgClientListFactsRepository(database), auditClient: database }),
      inject: [DatabaseService],
    },
    {
      provide: ClientsAnalyticsService,
      useFactory: (database: DatabaseService, config: ConfigService<BackendEnv, true>) =>
        new ClientsAnalyticsService({
          read: new PgClientsAnalyticsRepository(database),
          auditClient: database,
          modules: {
            bazisSawOrders: config.get('BACKEND_ENABLE_BAZIS_SAW_ORDERS', { infer: true }) === true,
            ldspBoard: config.get('BACKEND_ENABLE_LDSP_BOARD', { infer: true }) === true,
          },
        }),
      inject: [DatabaseService, ConfigService],
    },
    {
      provide: ClientOrdersService,
      useFactory: (database: DatabaseService) =>
        new ClientOrdersService({ read: new PgClientOrdersRepository(database), auditClient: database }),
      inject: [DatabaseService],
    },
    {
      provide: ClientPaymentsService,
      useFactory: (database: DatabaseService) =>
        new ClientPaymentsService({ read: new PgClientPaymentsRepository(database), auditClient: database }),
      inject: [DatabaseService],
    },
  ],
})
export class ClientsReadModule {}
