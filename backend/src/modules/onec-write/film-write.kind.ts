import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import { similarNomenclature } from '../films/domain/similar-nomenclature';
import { decideNomenclatureAttempt, filmPayload, type WriteIssue } from '../onec-agent/domain/onec-write';
import { FilmNomenclatureRepository, filmConflict } from './film-nomenclature.repository';
import { sameOnecName, type OnecWriteKind, type WriteDuplicates, type WriteEntity, type WriteLinkInput, type WriteLinkResult, type WritePayload } from './onec-write-kind';

/** «Create the nomenclature of this film in 1C» — `nomenclature.create` (plan slice C4). */
@Injectable()
export class FilmWriteKind implements OnecWriteKind {
  readonly entityType = 'film';
  readonly family = 'nomenclature';
  readonly commandType = 'nomenclature.create';
  readonly permissions = ['references.manage', 'onec.write.request'] as const;
  /** Names of 1C nomenclature are what the film directory itself is made of: no separate right. */
  readonly dataPermission = 'references.manage';
  readonly mirrorSets = [{ code: 'items', personal: false }] as const;
  readonly existsCode = 'NAME_EXISTS';
  readonly linkedCode = 'ONEC_WRITE_FILM_LINKED';
  readonly texts = {
    alreadyLinked: 'Плёнка уже связана с номенклатурой 1С',
    inProgress: 'Создание этой плёнки в 1С уже идёт',
    alreadyCreated: 'Номенклатура этой плёнки уже создана в 1С — свяжите её вручную',
    mirrorStale: 'Данные номенклатуры 1С устарели — дождитесь очередной выгрузки 1С',
    payloadChanged: 'Название плёнки изменилось — проверьте его ещё раз',
    duplicateFound: 'В 1С уже есть номенклатура с таким названием — свяжите плёнку с ней',
    similarUnconfirmed: 'В 1С есть похожая номенклатура — проверьте список и подтвердите, что этой плёнки в нём нет',
    notEnabled: 'Создание плёнок в 1С ещё не включено',
    agentAmbiguous: 'Создание плёнок включено у нескольких агентов 1С',
    linkedNow: 'Плёнка связана с номенклатурой 1С — выберите, с какой её оставить',
    existsPending: '1С ответила, что номенклатура с таким названием уже есть. Дождитесь следующей выгрузки 1С и свяжите плёнку с ней',
    existsRefused: '1С уже ответила, что номенклатура с таким названием есть, — повторить нельзя. Завершите эту запись и создайте новую: ERP ещё раз проверит дубли',
  };

  constructor(@Inject(FilmNomenclatureRepository) private readonly links: FilmNomenclatureRepository) {}

  async read(db: DatabaseClient, id: number, lock: boolean): Promise<WriteEntity> {
    const row = (await db.query<{ film_name: string; ref: string | null; is_active: boolean; canonical_film_id: string | null; vendor_id: number | null }>(
      `SELECT film_name, lower(ref_key_1c::text) AS ref, is_active, canonical_film_id, vendor_id FROM films WHERE film_id = $1
       ${lock ? 'FOR NO KEY UPDATE' : ''}`, [id])).rows[0];
    if (!row) throw new ApiError(404, 'FILM_NOT_FOUND', 'Плёнка не найдена');
    const issues: WriteIssue[] = [];
    if (!row.is_active) issues.push({ code: 'FILM_INACTIVE', message: 'Плёнка неактивна' });
    if (row.canonical_film_id !== null) issues.push({ code: 'FILM_IS_ALIAS', message: 'Это дубль другой плёнки — в 1С создаётся основная' });
    return { id, name: row.film_name, ref: row.ref, issues, merged: row.canonical_film_id !== null, snapshot: { filmName: row.film_name, vendorId: row.vendor_id } };
  }

  async payload(_db: DatabaseClient, entity: WriteEntity) {
    const built = filmPayload({ filmId: entity.id, name: entity.name });
    return { payload: built.payload as unknown as WritePayload, issues: built.issues };
  }

  /** Owner's decision of 23.12 (plan C4 §2): the same name refuses; similar names are shown and need a confirmation. */
  async duplicates(db: DatabaseClient, entity: WriteEntity, sourceId: number): Promise<WriteDuplicates> {
    const blocking = await this.links.sameName(db, sourceId, entity.name);
    const known = new Set(blocking.map((item) => item.refKey1c));
    const similar = similarNomenclature(entity.name, (await this.links.filmItems(db, sourceId)).filter((item) => !known.has(item.refKey1c)));
    return { blocking, similar: similar.map((item) => ({ ...item })) };
  }

  readonly decide = decideNomenclatureAttempt;

  sameObject(refused: WritePayload, next: WritePayload): boolean {
    return sameOnecName(refused.name, next.name);
  }

  link(tx: TransactionClient, input: WriteLinkInput): Promise<WriteLinkResult> {
    return this.links.linkInTx(tx, input);
  }

  offersRef(tx: DatabaseClient, sourceId: number, ref: string): Promise<boolean> {
    return this.links.offers(tx, sourceId, ref);
  }

  unknownRefError() {
    return new ApiError(422, 'FILM_NOMENCLATURE_UNKNOWN', 'Такой номенклатуры 1С нет в загруженных данных');
  }

  conflictError(conflict: string) {
    return filmConflict(conflict);
  }

  approvalFacts(payload: WritePayload) {
    return { filmName: payload.name };
  }

  afterLinked(): void {
    // Nothing follows: stock and documents read the link by themselves.
  }
}
