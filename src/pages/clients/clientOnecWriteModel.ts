import { ApiError } from '../../api/apiError';
import type { OnecWriteIntent } from '../../api/onecWriteApi';

/** Why a counterparty of 1C looks like the client. */
export const MATCHED_BY_TEXT: Record<string, string> = { name: 'то же название', phone: 'тот же телефон', iin: 'тот же ИИН/БИН' };

const ERRORS: Record<string, string> = {
  ONEC_WRITE_NOT_ENABLED: 'Создание контрагентов в 1С ещё не включено.',
  ONEC_WRITE_AGENT_AMBIGUOUS: 'Создание контрагентов включено у нескольких агентов 1С — обратитесь к администратору.',
  ONEC_MIRROR_STALE: 'Данные контрагентов 1С устарели — дождитесь очередной выгрузки 1С.',
  ONEC_WRITE_PAYLOAD_CHANGED: 'Данные клиента изменились — проверьте их ещё раз.',
  ONEC_WRITE_CANDIDATES_FOUND: 'В 1С уже есть похожий контрагент — свяжите клиента с ним.',
  ONEC_WRITE_IN_PROGRESS: 'Создание этого клиента в 1С уже идёт.',
  ONEC_WRITE_ALREADY_CREATED: 'Контрагент этого клиента уже создан в 1С — свяжите его вручную.',
  ONEC_WRITE_ALREADY_LINKED: 'Клиент уже связан с контрагентом 1С.',
  ONEC_WRITE_CHANGED: 'Состояние записи изменилось — страница обновлена.',
  ONEC_WRITE_NOT_RETRYABLE: 'Эту запись нельзя повторить.',
  ONEC_WRITE_ATTEMPT_OPEN: 'Предыдущая попытка ещё не завершена.',
  ONEC_WRITE_NOT_RESOLVABLE: 'Эту запись не нужно разрешать.',
  CLIENT_COUNTERPARTY_CONFLICT: 'Клиент или контрагент уже связан с другим — проверьте связь.',
  CLIENT_COUNTERPARTY_UNKNOWN: 'Такого контрагента нет в загруженных данных 1С.',
  FORBIDDEN: 'Недостаточно прав для записи в 1С.',
  CLIENT_MERGED: 'Клиент объединён с другим клиентом — связь не меняется.',
  ONEC_COMMAND_TYPE_NOT_ENABLED: 'Создание контрагентов в 1С сейчас выключено у агента 1С.',
  ONEC_WRITE_AGENT_BLOCKED: 'Агент 1С этой записи заблокирован — повтор невозможен.',
  ONEC_INTEGRATION_DISABLED: 'Интеграция с 1С выключена.',
  ONEC_WRITE_OUTCOME_UNKNOWN: 'Неизвестно, создан ли объект в 1С — проверьте в 1С и нажмите «Связать» или «В 1С нет».',
  ONEC_WRITE_CLIENT_LINKED: 'Клиент связан с контрагентом 1С — выберите, с каким контрагентом его оставить.',
};

export function onecWriteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'ONEC_WRITE_NOT_READY') return error.message || 'Клиента нельзя отправить в 1С.';
    if (ERRORS[error.code]) return ERRORS[error.code]!;
  }
  return 'Не удалось выполнить запись в 1С.';
}

const RESULT_TEXT: Record<string, string> = {
  COUNTERPARTY_EXISTS: 'в 1С уже есть похожий контрагент',
  DUPLICATE_ERP_KEY: 'в 1С уже есть запись с этим ключом',
  RESOLVED_ABSENT: 'отмечено: в 1С нет',
  RESOLVED_LINKED: 'связан вручную',
  LINK_CLIENT_HAS_OTHER: 'клиент уже связан с другим контрагентом',
  LINK_REF_TAKEN: 'контрагент уже связан с другим клиентом',
  TWO_SUCCESSES: 'две попытки создали разные объекты',
  RESULT_DOCUMENT_INVALID: 'ответ 1С не распознан',
  EARLIER_ATTEMPT_UNPROVEN: 'неизвестно, чем закончилась предыдущая попытка',
  LATE_SUCCESS: '1С создала контрагента с опозданием',
  LATE_EVIDENCE: 'пришёл поздний ответ 1С по прежней записи',
  LINK_CLIENT_MERGED: 'клиент объединён с другим клиентом',
  LINK_CLIENT_MISSING: 'клиент не найден',
  OVERDUE: 'агент 1С давно не отвечает',
  CANCELLED: 'отменено',
};

/** The state of a write in words (no ids). */
export function onecWriteStateText(intent: Pick<OnecWriteIntent, 'state' | 'resultCode' | 'attemptStatus' | 'counterpartyCode'>): string {
  const reason = intent.resultCode ? RESULT_TEXT[intent.resultCode] ?? intent.resultCode : null;
  switch (intent.state) {
    case 'in_flight':
      return intent.attemptStatus === 'queued' ? 'Отправлено в 1С, ждём ответа' : 'Попытка не дошла до 1С — можно повторить';
    case 'succeeded':
      return intent.counterpartyCode ? `Создан в 1С, код ${intent.counterpartyCode}` : 'Создан в 1С';
    case 'failed_final':
      return reason ? `Не создан: ${reason}` : 'Не создан';
    case 'outcome_unknown':
      return 'Неизвестно, создан ли в 1С — нужна проверка';
    case 'needs_reconciliation':
      return reason ? `Нужна проверка в 1С: ${reason}` : 'Нужна проверка в 1С';
    case 'cancelled':
      return 'Отменено';
  }
}

/** The name of a 1C counterparty for people: an empty one comes back as its key — shown as «—», never the key. */
export function counterpartyName(name: string | null | undefined, refKey1c: string): string {
  const text = (name ?? '').trim();
  return !text || text.toLowerCase() === refKey1c.toLowerCase() ? '—' : text;
}

/** One key per user action: a repeat of the same click (lost answer) does not create a second write. */
export function newWriteKey(): string {
  return `onec-write-${crypto.randomUUID()}`;
}
