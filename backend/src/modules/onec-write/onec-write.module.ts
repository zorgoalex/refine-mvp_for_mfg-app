import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { PermissionsModule } from '../../permissions/permissions.module';
import { OnecAgentModule } from '../onec-agent/onec-agent.module';
import { PartyContactsModule } from '../party-contacts/party-contacts.module';
import { ClientWriteKind } from './client-write.kind';
import { FilmNomenclatureRepository } from './film-nomenclature.repository';
import { FilmWriteKind } from './film-write.kind';
import { ONEC_WRITE_KINDS } from './onec-write-kind';
import { OnecWriteController } from './onec-write.controller';
import { OnecWriteService } from './onec-write.service';

/** ERP → 1C business commands, phase 1 (plan 1c-agent 2026-11-04): intents, attempts and their results. */
@Module({
  imports: [DatabaseModule, PermissionsModule, OnecAgentModule, PartyContactsModule],
  controllers: [OnecWriteController],
  providers: [
    OnecWriteService, FilmNomenclatureRepository, ClientWriteKind, FilmWriteKind, PermissionsGuard,
    { provide: ONEC_WRITE_KINDS, useFactory: (client: ClientWriteKind, film: FilmWriteKind) => [client, film], inject: [ClientWriteKind, FilmWriteKind] },
  ],
})
export class OnecWriteModule {}
