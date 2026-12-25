import { humanNameError } from '@shared/human-name';
import { ApiError } from '../../api/apiError';
import type {
  CreateStatus, CreationCandidate, CreationGroup, CreationLinkStatus, CreationReason, CreationResult,
} from '../../api/partyContactsApi';

const PERMISSIONS = ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view', 'bazis_saw_orders.view'] as const;

/** The rights the backend asks for: the window shows 1C and saw data, and it creates and links clients. */
export function canCreateFromCounterparty(can: (permission: (typeof PERMISSIONS)[number]) => boolean): boolean {
  return PERMISSIONS.every((permission) => can(permission));
}

export const GROUP_LABELS: Record<CreationGroup, string> = { match: 'Есть совпадение', similar: 'Похожее имя', new: 'Без совпадений' };

const REASONS: Array<[CreationReason, string]> = [
  ['erp_key', 'контрагент создан из ERP'], ['name', 'совпадает имя'], ['phone', 'совпадает телефон'], ['bin', 'совпадает ИИН/БИН'],
  ['order', 'общий заказ'], ['erp_sent', 'совпадает с записью клиента из ERP в 1С'], ['similar', 'похожее имя'],
];

/** Exact reasons first; a weaker one is not repeated next to what it says less of. */
export function creationReasons(reasons: readonly CreationReason[]): string {
  return REASONS.filter(([reason]) => reasons.includes(reason) && !(reason === 'similar' && reasons.includes('name')) && !(reason === 'erp_sent' && reasons.includes('erp_key'))).map(([, label]) => label).join(', ');
}

/** What the person should know before deciding about the row. */
export function rowWarnings(row: CreationCandidate): string[] {
  return [
    row.heldByOnecWrite ? 'Идёт запись в 1С — решение после её завершения' : null,
    row.hiddenMatch ? 'Есть совпадение по заказу, которого вы не видите — решает сотрудник с доступом ко всем заказам' : null,
    row.keyInTwoBases ? 'Такой же контрагент есть в другой базе 1С — отсюда его нельзя ни создать, ни привязать' : null,
    row.ordersLoading ? 'Заказ этого контрагента ещё загружается из 1С, совпадение могло не найтись — обновите список позже' : null,
    row.twinInOnec ? 'В 1С есть другой контрагент с тем же именем, телефоном или ИИН/БИН' : null,
    row.madeByErp && row.clients.length === 0 ? 'Контрагент был создан из ERP, но его клиента больше нет' : null,
    row.sentByErp && !row.madeByErp && row.clients.length === 0 ? 'Совпадает с записью клиента из ERP в 1С, но того клиента больше нет' : null,
    row.numberInName ? 'В названии из 1С есть длинный номер, возможно телефон — создайте отдельно и задайте имя без него' : null,
  ].filter((text): text is string => text !== null);
}

/** Nothing can be done with the row now. */
export const isBlocked = (row: CreationCandidate): boolean => row.heldByOnecWrite || row.hiddenMatch || row.keyInTwoBases;

export const nameOf = (row: Pick<CreationCandidate, 'name'>): string => row.name ?? 'Без названия в 1С';

/** The name of a client as the server takes it; it never shortens a longer one. */
export const CLIENT_NAME_MAX = 250;
export const isClientName = (name: string | null): boolean => humanNameError((name ?? '').trim(), CLIENT_NAME_MAX, 2) === null;
/** The 1C name to start from: tabs and line breaks, which the card of a client refuses, become spaces. */
export const draftName = (name: string | null): string => (name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();

/** Chosen for the bulk creation: only from complete 1C data, only rows without matches, with a name, that nothing holds. */
export const canCreateInBulk = (row: CreationCandidate, complete: boolean): boolean => complete && row.group === 'new' && !isBlocked(row) && !row.numberInName && !row.ordersLoading && isClientName(row.name);

const CREATE_REFUSALS: Record<Exclude<CreateStatus, 'created' | 'uncertain'>, string> = {
  already: 'клиент для этого контрагента уже есть',
  changed: 'данные изменились — посмотрите строку ещё раз',
  name_taken: 'клиент с таким именем уже есть — задайте другое имя или привяжите',
  name_required: 'имя клиента — от 2 до 250 символов без табуляции и переносов строк, создайте отдельно и задайте его',
  hidden_match: 'есть совпадение по заказу, которого вы не видите',
  key_in_two_bases: 'такой же контрагент есть в другой базе 1С',
  bulk_refused: 'сразу несколько сейчас создать нельзя — создайте по одному',
  busy: 'данные сейчас меняются — повторите через минуту',
  unknown: 'контрагента больше нет в списке',
  forbidden: 'недостаточно прав',
};
const LINK_REFUSALS: Record<Exclude<CreationLinkStatus, 'linked' | 'uncertain'>, string> = {
  already: 'контрагент уже привязан к клиенту',
  changed: CREATE_REFUSALS.changed,
  client_linked: 'клиент уже привязан к другому контрагенту',
  hidden_match: CREATE_REFUSALS.hidden_match,
  key_in_two_bases: CREATE_REFUSALS.key_in_two_bases,
  busy: CREATE_REFUSALS.busy,
  unknown: CREATE_REFUSALS.unknown,
  forbidden: CREATE_REFUSALS.forbidden,
};

export interface CreationOutcome { type: 'success' | 'warning'; headline: string; lines: string[] }

/** A read right after a lost answer proves nothing: the server may still be working. The key of the counterparty keeps a repeat from making a second client. */
const UNKNOWN_LINE = 'ответ не получен, сервер мог ещё не закончить. Обновите список через минуту; если строка останется, создайте ещё раз — второй клиент не появится';

/** The server refused before it started: nothing was written. Anything else (network, 5xx) is a lost answer — `null`. */
export function requestRefusal(failure: unknown): string | null {
  if (!(failure instanceof ApiError)) return null;
  if (failure.status === 401) return 'вход в ERP истёк — войдите заново';
  if (failure.status === 403) return 'недостаточно прав';
  return failure.status === 400 || failure.status === 422 ? 'сервер не принял запрос' : null;
}

export interface CreationRun { results: Array<CreationResult<CreateStatus>>; unanswered: string[]; notSent: string[]; refusal: string | null }

/** Sends in parts; after a lost answer or a refusal nothing more is sent and nothing is repeated. */
export async function runCreation<I extends { refKey1c: string }>(
  items: readonly I[], send: (part: I[]) => Promise<{ results: Array<CreationResult<CreateStatus>> }>, size: number, onProgress: (done: number) => void,
): Promise<CreationRun> {
  const run: CreationRun = { results: [], unanswered: [], notSent: [], refusal: null };
  for (let index = 0; index < items.length; index += size) {
    const part = items.slice(index, index + size);
    try {
      run.results.push(...(await send(part)).results);
    } catch (failure) {
      run.refusal = requestRefusal(failure);
      if (run.refusal === null) run.unanswered = part.map((item) => item.refKey1c);
      run.notSent = items.slice(run.refusal === null ? index + size : index).map((item) => item.refKey1c);
      return run;
    }
    onProgress(Math.min(index + size, items.length));
  }
  return run;
}

export function creationOutcome(run: CreationRun, names: ReadonlyMap<string, string>): CreationOutcome {
  const name = (ref: string) => names.get(ref) ?? 'Контрагент';
  const created = run.results.filter((result) => result.status === 'created');
  const lines = [
    ...run.results.flatMap((result) => {
      if (result.status === 'created') return [];
      if (result.status === 'uncertain') return [`${name(result.refKey1c)} — ${UNKNOWN_LINE}`];
      const holder = result.status === 'already' && result.clientName ? ` («${result.clientName}»)` : '';
      return [`${name(result.refKey1c)} — ${CREATE_REFUSALS[result.status] ?? 'не удалось создать'}${holder}`];
    }),
    ...run.unanswered.map((ref) => `${name(ref)} — ${UNKNOWN_LINE}`),
    ...(run.refusal !== null ? [`Не создано: ${run.notSent.length} — ${run.refusal}`]
      : run.notSent.length > 0 ? [`Не отправлено: ${run.notSent.length} — их можно создать ещё раз`] : []),
  ];
  return { type: lines.length > 0 ? 'warning' : 'success', headline: `Создано клиентов: ${created.length}${lines.length > 0 ? '. Остальное:' : ''}`, lines };
}

export function linkOutcome(result: CreationResult<CreationLinkStatus> | null, counterparty: string, client: string, refusal: string | null = null): CreationOutcome {
  if (refusal !== null) return { type: 'warning', headline: `«${counterparty}» не привязан: ${refusal}`, lines: [] };
  if (result?.status === 'linked') return { type: 'success', headline: `«${counterparty}» привязан к клиенту «${client}»`, lines: [] };
  if (!result || result.status === 'uncertain') {
    return { type: 'warning', headline: `«${counterparty}»: ответ не получен, привязка могла ещё не завершиться. Обновите список через минуту`, lines: [] };
  }
  const why = LINK_REFUSALS[result.status] ?? 'не удалось привязать';
  return { type: 'warning', headline: `«${counterparty}» не привязан: ${why}`, lines: [] };
}

/** A backend without this window (older release) is not an error to retry. */
export function creationLoadProblem(failure: unknown): { unavailable: boolean; text: string } {
  if (failure instanceof ApiError && failure.status === 404) return { unavailable: true, text: 'Окно появится после обновления сервера.' };
  return { unavailable: false, text: `Список не загружен: ${failure instanceof Error ? failure.message : 'ошибка запроса'}. Закройте окно и откройте его снова.` };
}
