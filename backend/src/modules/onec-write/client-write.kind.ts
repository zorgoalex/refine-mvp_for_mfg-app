import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { counterpartyPayload, decideCounterpartyAttempt } from '../onec-agent/domain/onec-write';
import { ClientCounterpartyRepository } from '../party-contacts/client-counterparty.repository';
import { CLIENT_ONEC_DATA_VIEW } from '../party-contacts/client-onec-visibility';
import { SupplierOnecContactsService } from '../party-contacts/supplier-onec-contacts.service';
import { sameOnecName, type OnecWriteKind, type WriteDuplicates, type WriteEntity, type WriteLinkInput, type WriteLinkResult, type WritePayload } from './onec-write-kind';

export interface CounterpartyCandidateView {
  refKey1c: string;
  name: string;
  code: string | null;
  matchedBy: string[];
  /** Another ERP client already linked to this counterparty (its name), or null. */
  linkedClientName: string | null;
}

/** The numbers of a payload whatever their format, order and repeats — the comparison of `normalizedPhone` (SQL). */
function phoneSet(payload: WritePayload): string {
  const phones = Array.isArray(payload.phones) ? payload.phones : [];
  return [...new Set(phones.map((phone) => String(phone).replace(/\D/g, '').slice(0, 11).slice(-10)))].filter(Boolean).sort().join();
}

/** «Create the counterparty of this client in 1C» — `counterparty.ensure` (plan slice C3). */
@Injectable()
export class ClientWriteKind implements OnecWriteKind {
  readonly entityType = 'client';
  readonly family = 'counterparty';
  readonly commandType = 'counterparty.ensure';
  readonly permissions = ['clients.view', 'clients.update', 'onec.write.request'] as const;
  readonly dataPermission = CLIENT_ONEC_DATA_VIEW;
  readonly mirrorSets = [{ code: 'counterparties', personal: false }, { code: 'counterparty_phones', personal: true }] as const;
  readonly existsCode = 'COUNTERPARTY_EXISTS';
  readonly linkedCode = 'ONEC_WRITE_CLIENT_LINKED';
  readonly texts = {
    alreadyLinked: 'Клиент уже связан с контрагентом 1С',
    inProgress: 'Создание этого клиента в 1С уже идёт',
    alreadyCreated: 'Контрагент этого клиента уже создан в 1С — свяжите его вручную',
    mirrorStale: 'Данные контрагентов 1С устарели — дождитесь очередной выгрузки 1С',
    payloadChanged: 'Данные клиента изменились — проверьте их ещё раз',
    duplicateFound: 'В 1С уже есть похожий контрагент — свяжите клиента с ним',
    similarUnconfirmed: 'В 1С есть похожие контрагенты — проверьте список',
    notEnabled: 'Создание контрагентов в 1С ещё не включено',
    agentAmbiguous: 'Создание контрагентов включено у нескольких агентов 1С',
    linkedNow: 'Клиент связан с контрагентом 1С — выберите, с каким контрагентом его оставить',
    existsPending: '1С ответила, что такой контрагент уже есть. Дождитесь следующей выгрузки 1С и свяжите клиента с ним',
    existsRefused: '1С уже ответила, что такой контрагент есть, — повторить нельзя. Завершите эту запись и создайте новую: ERP ещё раз проверит дубли',
  };

  constructor(
    @Inject(ClientCounterpartyRepository) private readonly links: ClientCounterpartyRepository,
    @Inject(SupplierOnecContactsService) private readonly onecContacts: SupplierOnecContactsService,
  ) {}

  async read(db: DatabaseClient, id: number, lock: boolean): Promise<WriteEntity> {
    const row = (await db.query<{ client_name: string; ref: string | null; is_active: boolean; person_type: string | null }>(
      `SELECT client_name::text AS client_name, lower(ref_key_1c::text) AS ref, is_active, person_type FROM clients WHERE client_id = $1
       ${lock ? 'FOR NO KEY UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw new ApiError(404, 'CLIENT_NOT_FOUND', 'Клиент не найден');
    return {
      id, name: row.client_name, ref: row.ref,
      issues: row.is_active ? [] : [{ code: 'CLIENT_INACTIVE', message: 'Клиент неактивен' }],
      snapshot: { clientName: row.client_name, personType: row.person_type },
    };
  }

  async payload(db: DatabaseClient, entity: WriteEntity) {
    const phones = (await db.query<{ phone_number: string; is_primary: boolean | null; phone_type: string | null }>(
      'SELECT phone_number, is_primary, phone_type FROM client_phones WHERE client_id = $1 ORDER BY is_primary DESC NULLS LAST, phone_id', [entity.id])).rows;
    // The phones are personal data of the client: shown to whoever may edit the client; never logged.
    const built = counterpartyPayload(
      { clientId: entity.id, name: entity.name, personType: entity.snapshot.personType as string | null },
      phones.map((phone) => ({ number: phone.phone_number, isPrimary: phone.is_primary === true, type: phone.phone_type })),
    );
    return { payload: built.payload as unknown as WritePayload, issues: built.issues };
  }

  /** R8 §3.2: an equal phone or an equal normalized name. A similar name alone is not reported here. */
  async duplicates(db: DatabaseClient, entity: WriteEntity, sourceId: number): Promise<WriteDuplicates> {
    const blocking = (await this.links.candidates(entity.id, null, db, sourceId))
      .filter((candidate) => candidate.matchedBy.includes('name') || candidate.matchedBy.includes('phone'))
      .map((candidate): CounterpartyCandidateView => ({
        // An empty name of 1C falls back to the key in the copy: never shown — «—» instead (rules of the UI).
        refKey1c: candidate.refKey1c, name: candidate.name.toLowerCase() === candidate.refKey1c.toLowerCase() ? '—' : candidate.name, code: candidate.code,
        matchedBy: candidate.matchedBy.filter((reason) => reason === 'name' || reason === 'phone'),
        linkedClientName: candidate.clientId !== null && candidate.clientId !== entity.id ? candidate.clientName : null,
      }));
    return { blocking, similar: [] };
  }

  readonly decide = decideCounterpartyAttempt;

  /** 1C may have met the name or a phone: another set of numbers is another question to it, another way to write them is not. */
  sameObject(refused: WritePayload, next: WritePayload): boolean {
    return sameOnecName(refused.name, next.name) && phoneSet(refused) === phoneSet(next);
  }

  async link(tx: TransactionClient, input: WriteLinkInput): Promise<WriteLinkResult> {
    const { id, code, correlationId: _correlationId, ...rest } = input;
    return this.links.linkCreatedInTx(tx, { ...rest, clientId: id, counterpartyCode: code });
  }

  async offersRef(tx: DatabaseClient, sourceId: number, ref: string): Promise<boolean> {
    return (await tx.query(
      `SELECT 1 FROM onec_etl_mirror_rows WHERE source_id = $2 AND entity_code = 'counterparties' AND lower(source_key) = $1 AND NOT deleted
          AND missing_in_source_at IS NULL AND COALESCE(data->>'IsFolder', 'false') <> 'true' AND COALESCE(data->>'DeletionMark', 'false') <> 'true'
        FOR SHARE`, [ref, sourceId])).rows.length > 0;
  }

  unknownRefError() {
    return new ApiError(422, 'CLIENT_COUNTERPARTY_UNKNOWN', 'Такого контрагента 1С нет в загруженных данных');
  }

  conflictError(conflict: string) {
    if (conflict === 'client_merged') return new ApiError(409, 'CLIENT_MERGED', 'Клиент объединён с другим клиентом — связь не меняется');
    return new ApiError(409, 'CLIENT_COUNTERPARTY_CONFLICT', conflict === 'ref_taken'
      ? 'Этот контрагент 1С уже связан с другим клиентом' : 'Клиент уже связан с другим контрагентом 1С', { conflict });
  }

  approvalFacts(payload: WritePayload) {
    return { kind: payload.kind, phones: Array.isArray(payload.phones) ? payload.phones.length : 0 };
  }

  /** The contacts of the counterparty follow in the background, as after an ordinary link. */
  afterLinked(id: number, user: CurrentUser, requestId: string): void {
    this.onecContacts.syncClientsSoon([id], user, requestId);
  }
}
