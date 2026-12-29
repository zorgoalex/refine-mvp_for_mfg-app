import { ApiError } from '../../api/apiError';
import type { OnecWriteEntityType, OnecWriteIntent, OnecWritePreview } from '../../api/onecWriteApi';

/** Why a counterparty of 1C looks like the client. */
export const MATCHED_BY_TEXT: Record<string, string> = { name: 'то же название', phone: 'тот же телефон', iin: 'тот же ИИН/БИН' };

const ERRORS: Record<string, string> = {
  ONEC_WRITE_CHANGED: 'Состояние записи изменилось — страница обновлена.',
  ONEC_WRITE_NOT_RETRYABLE: 'Эту запись нельзя повторить.',
  ONEC_WRITE_ATTEMPT_OPEN: 'Предыдущая попытка ещё не завершена.',
  ONEC_WRITE_NOT_RESOLVABLE: 'Эту запись не нужно разрешать.',
  ONEC_WRITE_AGENT_BLOCKED: 'Агент 1С этой записи заблокирован — повтор невозможен.',
  ONEC_INTEGRATION_DISABLED: 'Интеграция с 1С выключена.',
  ONEC_WRITE_OUTCOME_UNKNOWN: 'Неизвестно, создан ли объект в 1С — проверьте в 1С и нажмите «Связать» или «В 1С нет».',
  FORBIDDEN: 'Недостаточно прав для записи в 1С.',
};
/** Refusals whose text names the entity. */
const KIND_ERRORS: Record<OnecWriteEntityType, Record<string, string>> = {
  client: {
    ONEC_WRITE_NOT_ENABLED: 'Создание контрагентов в 1С ещё не включено.',
    ONEC_WRITE_AGENT_AMBIGUOUS: 'Создание контрагентов включено у нескольких агентов 1С — обратитесь к администратору.',
    ONEC_COMMAND_TYPE_NOT_ENABLED: 'Создание контрагентов в 1С сейчас выключено у агента 1С.',
    ONEC_MIRROR_STALE: 'Данные контрагентов 1С устарели — дождитесь очередной выгрузки 1С.',
    ONEC_WRITE_PAYLOAD_CHANGED: 'Данные клиента изменились — проверьте их ещё раз.',
    ONEC_WRITE_CANDIDATES_FOUND: 'В 1С уже есть похожий контрагент — свяжите клиента с ним.',
    ONEC_WRITE_IN_PROGRESS: 'Создание этого клиента в 1С уже идёт.',
    ONEC_WRITE_ALREADY_CREATED: 'Контрагент этого клиента уже создан в 1С — свяжите его вручную.',
    ONEC_WRITE_ALREADY_LINKED: 'Клиент уже связан с контрагентом 1С.',
    ONEC_WRITE_EXISTS_REFUSED: '1С уже ответила, что такой контрагент есть, — повторить нельзя. Завершите эту запись и создайте новую.',
    ONEC_WRITE_CLIENT_LINKED: 'Клиент связан с контрагентом 1С — выберите, с каким контрагентом его оставить.',
    CLIENT_COUNTERPARTY_CONFLICT: 'Клиент или контрагент уже связан с другим — проверьте связь.',
    CLIENT_COUNTERPARTY_UNKNOWN: 'Такого контрагента нет в загруженных данных 1С.',
    CLIENT_MERGED: 'Клиент объединён с другим клиентом — связь не меняется.',
  },
  film: {
    ONEC_WRITE_NOT_ENABLED: 'Создание плёнок в 1С ещё не включено.',
    ONEC_WRITE_AGENT_AMBIGUOUS: 'Создание плёнок включено у нескольких агентов 1С — обратитесь к администратору.',
    ONEC_COMMAND_TYPE_NOT_ENABLED: 'Создание плёнок в 1С сейчас выключено у агента 1С.',
    ONEC_MIRROR_STALE: 'Данные номенклатуры 1С устарели — дождитесь очередной выгрузки 1С.',
    ONEC_WRITE_PAYLOAD_CHANGED: 'Название плёнки изменилось — проверьте его ещё раз.',
    ONEC_WRITE_CANDIDATES_FOUND: 'В 1С уже есть номенклатура с таким названием — свяжите плёнку с ней.',
    ONEC_WRITE_SIMILAR_UNCONFIRMED: 'Список похожих в 1С изменился — проверьте его ещё раз.',
    ONEC_WRITE_IN_PROGRESS: 'Идёт создание этой плёнки в 1С — связь можно изменить после ответа 1С или через «Разрешить».',
    ONEC_WRITE_ALREADY_CREATED: 'Номенклатура этой плёнки уже создана в 1С — свяжите её вручную.',
    ONEC_WRITE_ALREADY_LINKED: 'Плёнка уже связана с номенклатурой 1С.',
    ONEC_WRITE_EXISTS_REFUSED: '1С уже ответила, что номенклатура с таким названием есть, — повторить нельзя. Завершите эту запись и создайте новую.',
    ONEC_WRITE_FILM_LINKED: 'Плёнка связана с номенклатурой 1С — выберите, с какой её оставить.',
    FILM_NOMENCLATURE_TAKEN: 'Эта номенклатура 1С уже связана с другой плёнкой.',
    FILM_NOMENCLATURE_CONFLICT: 'Связь плёнки с 1С уже изменена — обновите страницу.',
    FILM_NOMENCLATURE_UNKNOWN: 'Такой номенклатуры нет в загруженных данных 1С.',
    FILM_IS_ALIAS: 'Это дубль другой плёнки — связь с 1С хранится у основной.',
  },
};

export function onecWriteErrorMessage(error: unknown, type: OnecWriteEntityType = 'client'): string {
  if (error instanceof ApiError) {
    if (error.code === 'ONEC_WRITE_NOT_READY') return error.message || 'Эту запись нельзя отправить в 1С.';
    const text = KIND_ERRORS[type][error.code] ?? ERRORS[error.code];
    if (text) return text;
  }
  return 'Не удалось выполнить запись в 1С.';
}

/** The words of the panel for each kind of written entity. */
export const ONEC_WRITE_TEXTS = {
  client: {
    exists: 'В 1С уже есть похожий контрагент — создать нового нельзя, свяжите клиента с ним',
    existsTaken: 'В 1С уже есть похожий контрагент, и он связан с другим клиентом — создать нового нельзя. Возможно, в ERP два одинаковых клиента',
    existsHidden: 'В 1С уже есть похожий контрагент — создать нового нельзя. Связать клиента с ним может сотрудник с правом «Клиенты: данные контрагента 1С».',
    retryRefused: '1С уже ответила, что такой контрагент есть, поэтому повторить нельзя. Завершите эту запись и создайте новую — ERP ещё раз проверит дубли.',
    refused: '1С нашла похожего контрагента. Найдите его ниже и свяжите клиента с ним.',
    stale: 'Данные контрагентов 1С устарели — проверить дубли нельзя. Дождитесь очередной выгрузки 1С.',
    check: 'Проверьте в 1С, создан ли контрагент этого клиента. Если создан — выберите его и свяжите; если нет — отметьте это.',
    searchDenied: 'Выбрать контрагента 1С может сотрудник с правом «Клиенты: данные контрагента 1С».',
    searchHint: 'Найти контрагента 1С: название, код или телефон',
    linkConfirm: 'Связать клиента с этим контрагентом 1С?',
    linked: 'Клиент связан',
    keepConfirm: 'Оставить клиенту текущего контрагента 1С?',
    keep: 'Оставить текущего',
    kept: 'Связь клиента оставлена',
    absentConfirm: 'В 1С контрагента этого клиента нет?',
    createConfirm: 'Создать этого контрагента в 1С?',
    similar: 'Похожие контрагенты в 1С',
    similarConfirm: 'Этого клиента в списке нет',
    takenBy: 'у клиента',
  },
  film: {
    exists: 'В 1С уже есть номенклатура с таким названием — создать новую нельзя, свяжите плёнку с ней',
    existsTaken: 'В 1С уже есть номенклатура с таким названием, и она связана с другой плёнкой — создать новую нельзя. Возможно, в ERP две одинаковые плёнки',
    existsHidden: 'В 1С уже есть номенклатура с таким названием — создать новую нельзя.',
    retryRefused: '1С уже ответила, что номенклатура с таким названием есть, поэтому повторить нельзя. Завершите эту запись и создайте новую — ERP ещё раз проверит дубли.',
    refused: 'В 1С уже есть номенклатура с таким названием. Найдите её ниже и свяжите плёнку с ней.',
    stale: 'Данные номенклатуры 1С устарели — проверить дубли нельзя. Дождитесь очередной выгрузки 1С.',
    check: 'Проверьте в 1С, создана ли номенклатура этой плёнки. Если создана — выберите её и свяжите; если нет — отметьте это.',
    searchDenied: 'Выбрать номенклатуру 1С может сотрудник с правом на справочники.',
    searchHint: 'Найти номенклатуру 1С: название или код',
    linkConfirm: 'Связать плёнку с этой номенклатурой 1С?',
    linked: 'Плёнка связана',
    keepConfirm: 'Оставить плёнке текущую номенклатуру 1С?',
    keep: 'Оставить текущую',
    kept: 'Связь плёнки оставлена',
    absentConfirm: 'В 1С номенклатуры этой плёнки нет?',
    createConfirm: 'Создать эту плёнку в 1С?',
    similar: 'В 1С есть похожая номенклатура. Если это та же плёнка, свяжите её, а не создавайте новую',
    similarConfirm: 'Я проверил список: этой плёнки в нём нет',
    takenBy: 'у плёнки',
  },
} as const;

/** What will be created, in words. */
export function onecWriteWillCreate(preview: Pick<OnecWritePreview, 'payload'>): string {
  const { name, kind, phones } = preview.payload;
  if (kind === 'film') return `Будет создана номенклатура «${name}» в группе плёнок, единица — пог. м.`;
  return `Будет создан контрагент «${name}» (${kind === 'legal' ? 'юрлицо' : 'физлицо'})${phones?.length ? `, телефоны: ${phones.join(', ')}` : ', без телефона'}.`;
}

const RESULT_TEXT: Record<string, string> = {
  COUNTERPARTY_EXISTS: 'в 1С уже есть похожий контрагент',
  NAME_EXISTS: 'в 1С уже есть номенклатура с таким названием',
  DUPLICATE_ERP_KEY: 'в 1С уже есть запись с этим ключом',
  RESOLVED_ABSENT: 'отмечено: в 1С нет',
  RESOLVED_LINKED: 'связан вручную',
  LINK_CLIENT_HAS_OTHER: 'клиент уже связан с другим контрагентом',
  LINK_REF_TAKEN: 'этот объект 1С уже связан с другой записью ERP',
  LINK_FILM_HAS_OTHER: 'плёнка уже связана с другой номенклатурой',
  LINK_FILM_ALIAS: 'плёнка стала дублем другой плёнки',
  LINK_FILM_MISSING: 'плёнка не найдена',
  TWO_SUCCESSES: 'две попытки создали разные объекты',
  RESULT_DOCUMENT_INVALID: 'ответ 1С не распознан',
  EARLIER_ATTEMPT_UNPROVEN: 'неизвестно, чем закончилась предыдущая попытка',
  LATE_SUCCESS: '1С создала объект с опозданием',
  LATE_EVIDENCE: 'пришёл поздний ответ 1С по прежней записи',
  LINK_CLIENT_MERGED: 'клиент объединён с другим клиентом',
  LINK_CLIENT_MISSING: 'клиент не найден',
  LATE_EVIDENCE_ENTITY_MERGED: '1С создала объект, когда запись уже объединили с другой',
  OVERDUE: 'агент 1С давно не отвечает',
  CANCELLED: 'отменено',
};

/** The header of the found duplicates: «свяжите» only while at least one of them is free. */
export function onecWriteExistsText(type: OnecWriteEntityType, found: ReadonlyArray<{ linkedClientName?: string | null; linkedFilmName?: string | null }>): string {
  const texts = ONEC_WRITE_TEXTS[type];
  return found.every((item) => item.linkedClientName || item.linkedFilmName) ? texts.existsTaken : texts.exists;
}

/** A 1C key anywhere in a text. */
const UUID_SHAPED = /[\s_:;,([{-]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}\]]?/gi;

/** «Связана с …»: the name and the code of the 1C nomenclature when they are known, never its key. */
export function linkedNomenclatureText(item: { name: string; code: string | null } | null | undefined, refKey1c: string): string {
  if (!item) return 'Связана с номенклатурой 1С';
  // Neither field may carry a 1C key: the key of this object or anything shaped like one.
  const shown = (value: string | null) => {
    const text = counterpartyName(value, refKey1c).replace(UUID_SHAPED, '').trim(); // a text without a key stays as it is
    return text === '' || text === '—' ? null : text;
  };
  const name = shown(item.name);
  const code = shown(item.code);
  const parts = [name ? `«${name}»` : null, code ? `код ${code}` : null].filter(Boolean);
  return parts.length > 0 ? `Связана с номенклатурой 1С: ${parts.join(', ')}` : 'Связана с номенклатурой 1С';
}

/** The state of a write in words (no ids). */
export function onecWriteStateText(intent: Pick<OnecWriteIntent, 'state' | 'resultCode' | 'attemptStatus' | 'objectCode' | 'existsRefused'>): string {
  const reason = intent.resultCode ? RESULT_TEXT[intent.resultCode] ?? intent.resultCode : null;
  switch (intent.state) {
    case 'in_flight':
      if (intent.attemptStatus === 'queued') return 'Отправлено в 1С, ждём ответа';
      return intent.existsRefused ? 'Попытка не дошла до 1С' : 'Попытка не дошла до 1С — можно повторить';
    case 'succeeded':
      return intent.objectCode ? `Создано в 1С, код ${intent.objectCode}` : 'Создано в 1С';
    case 'failed_final':
      return reason ? `Не создано: ${reason}` : 'Не создано';
    case 'outcome_unknown':
      return 'Неизвестно, создано ли в 1С — нужна проверка';
    case 'needs_reconciliation':
      return reason ? `Нужна проверка в 1С: ${reason}` : 'Нужна проверка в 1С';
    case 'cancelled':
      return 'Отменено';
  }
}

/** The name of a 1C object for people: an empty one comes back as its key — shown as «—», never the key. */
export function counterpartyName(name: string | null | undefined, refKey1c: string): string {
  const text = (name ?? '').trim();
  return !text || text.toLowerCase() === refKey1c.toLowerCase() ? '—' : text;
}

/** One key per user action: a repeat of the same click (lost answer) does not create a second write. */
export function newWriteKey(): string {
  return `onec-write-${crypto.randomUUID()}`;
}
