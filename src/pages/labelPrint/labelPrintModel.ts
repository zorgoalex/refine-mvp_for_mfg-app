import { ApiError } from '../../api/apiError';
import type { LabelPrintAgent, LabelPrintEvent, LabelPrintEventType, LabelPrintStation, LabelPrintStationConfig } from '../../api/labelPrintApi';

export const LABEL_PRINT_PAGE_SIZE = 50;
export const LABEL_PRINT_DISABLED_TEXT = 'Раздел «Печать бирок» сейчас выключен';
export const LABEL_PRINT_EMPTY_TEXT = 'Событий пока нет. Они появятся, когда утилита на компьютере станка отправит первую бирку';

export const EVENT_TYPE_LABELS: Record<LabelPrintEventType, string> = {
  label_printed: 'Бирка напечатана',
  job_without_label: 'Задание без бирки',
  label_opened_not_printed: 'Открыта, не напечатана',
  print_error: 'Ошибка печати',
  shift_closed: 'Итог смены',
};

export const EVENT_TYPE_COLORS: Record<LabelPrintEventType, string> = {
  label_printed: 'green', job_without_label: 'default', label_opened_not_printed: 'orange', print_error: 'red', shift_closed: 'blue',
};

export type LabelPrintFailure = { kind: 'disabled' } | { kind: 'error'; message: string };

const ERROR_TEXTS: Record<string, string> = {
  LABEL_PRINT_STATION_EXISTS: 'Станок с таким кодом уже есть',
  LABEL_PRINT_STATION_NOT_FOUND: 'Станок не найден',
  LABEL_PRINT_AGENT_NOT_FOUND: 'Агент не найден',
  LABEL_PRINT_AGENT_REVOKED: 'Агент отключён, изменить его нельзя',
  LABEL_PRINT_STATION_STALE: 'Настройки станка изменил кто-то другой. Откройте их заново и повторите',
  VALIDATION_ERROR: 'Проверьте введённые значения',
};

export function classifyLabelPrintFailure(caught: unknown): LabelPrintFailure {
  if (caught instanceof ApiError) {
    if (caught.code === 'LABEL_PRINT_DISABLED') return { kind: 'disabled' };
    const known = ERROR_TEXTS[String(caught.code)];
    if (known) return { kind: 'error', message: known };
    if (caught.status === 404) return { kind: 'error', message: 'Экран ещё недоступен: backend не обновлён' };
  }
  return { kind: 'error', message: caught instanceof Error ? caught.message : 'Не удалось загрузить данные' };
}

/** Only the answer of the latest request is shown: an older one that arrives later is dropped. */
export function requestGate() {
  let latest = 0;
  return { start: () => ++latest, isLatest: (token: number) => token === latest };
}

const numberText = (value: unknown): string | null => (typeof value === 'number' && Number.isFinite(value) ? String(value) : null);

/** «716 × 560 × 16», with only the dimensions the agent sent. */
export function partSize(event: Pick<LabelPrintEvent, 'length' | 'width' | 'thickness'>): string | null {
  const parts = [numberText(event.length), numberText(event.width), numberText(event.thickness)].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' × ') : null;
}

/** What the journal says about one event besides its type. */
export function eventDetails(event: LabelPrintEvent): string {
  if (event.type === 'label_printed' || event.type === 'label_opened_not_printed') {
    return [event.partName, event.position, partSize(event), event.material].filter((part) => typeof part === 'string' && part.length > 0).join(' · ');
  }
  if (event.type === 'print_error') return [event.level, event.printer].filter(Boolean).join(' · ');
  if (event.type === 'shift_closed') {
    const printed = event.shift?.labelsPrinted;
    return typeof printed === 'number' ? `бирок за смену: ${printed}` : '';
  }
  return event.printer ?? '';
}

/**
 * Where the folder of a journal row leads: the saw order and the «Базис-раскрой» set the server found, each only
 * when the reader can open that screen (its right, and for the sets the screen itself being on).
 */
export function folderLinks(
  event: Pick<LabelPrintEvent, 'sawOrderId' | 'cutSet'>, open: { sawOrders: boolean; cutSets: boolean },
): { sawOrderId: number | null; cutSet: { cutSetId: number; name: string } | null } {
  return {
    sawOrderId: open.sawOrders && typeof event.sawOrderId === 'number' ? event.sawOrderId : null,
    cutSet: open.cutSets && event.cutSet ? { cutSetId: event.cutSet.cutSetId, name: event.cutSet.name.trim() } : null,
  };
}

/** «2 из 5» for a label printed in a batch of several; nothing for a single one. */
export function batchPosition(event: Pick<LabelPrintEvent, 'labelsInJob' | 'indexInJob'>): string | null {
  const total = event.labelsInJob;
  const index = event.indexInJob;
  return typeof total === 'number' && total > 1 && typeof index === 'number' ? `${index} из ${total}` : null;
}

export type StationState = 'no_agent' | 'offline' | 'paused' | 'degraded' | 'online';

export const STATION_STATE_LABELS: Record<StationState, string> = {
  no_agent: 'утилита не установлена', offline: 'не на связи', paused: 'приём приостановлен', degraded: 'на связи, есть неполадки', online: 'на связи',
};
export const STATION_STATE_COLORS: Record<StationState, string> = {
  no_agent: 'default', offline: 'red', paused: 'orange', degraded: 'gold', online: 'green',
};

/** Off line wins over everything else: a station that does not answer is the thing to look at first. */
export function stationState(station: Pick<LabelPrintStation, 'agentId' | 'offline' | 'mode' | 'state'>): StationState {
  if (station.agentId === null) return 'no_agent';
  if (station.offline) return 'offline';
  if (station.mode === 'disabled') return 'paused';
  if (station.state !== null && station.state !== 'healthy') return 'degraded';
  return 'online';
}

/**
 * What the utility says is wrong, in words. `NO_LABEL_OPENS:<n>` (0.3.4+): the last n print jobs came without a label —
 * the machine prints, but the utility does not see which label. Anything else is shown as the utility wrote it.
 */
export function stateReasonText(reason: string | null): string | null {
  if (!reason) return null;
  const match = /^NO_LABEL_OPENS:(\d+)$/.exec(reason.trim());
  return match ? `бирки не распознаются: заданий подряд без бирки — ${match[1]}` : reason;
}

/**
 * Seconds the clock of the machine's computer is ahead of (+) or behind (−) ERP. The utility's own measurement
 * (`clockSkewSeconds`, 0.3.3+, above zero — behind) is exact to a second; without it — the time it wrote into the
 * heartbeat against the moment ERP got it.
 */
export function clockDriftSeconds(station: Pick<LabelPrintStation, 'agentTime' | 'lastHeartbeatAt' | 'clockSkewSeconds'>): number | null {
  if (typeof station.clockSkewSeconds === 'number') return Math.round(-station.clockSkewSeconds);
  if (!station.agentTime || !station.lastHeartbeatAt) return null;
  const agent = Date.parse(station.agentTime);
  const server = Date.parse(station.lastHeartbeatAt);
  return Number.isNaN(agent) || Number.isNaN(server) ? null : Math.round((agent - server) / 1000);
}

/** «2 мин 28 с», «45 с»: how far the clock is off. */
export function clockDriftText(seconds: number): string {
  const total = Math.abs(Math.round(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes === 0 ? `${rest} с` : rest === 0 ? `${minutes} мин` : `${minutes} мин ${rest} с`;
}

export const AGENT_REVOKED_LABELS: Record<NonNullable<LabelPrintAgent['revokedReason']>, string> = {
  manual: 'отключён', superseded: 'заменён новой установкой',
};

export const STATION_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/;

/** The settings form: plain fields the administrator types; empty ones are left to the utility's own defaults. */
export interface StationSettingsDraft {
  title: string;
  /** One folder per line. */
  orderFolders: string;
  exportEnabled: boolean;
  /**
   * The export has been set for this station before. Then it is always sent, switched off included: a part that is
   * left out means «keep the local value» to the utility, and a switched-off export would go on writing files.
   */
  exportConfigured: boolean;
  exportFolder: string;
  /** Minutes between rewrites of the totals file; null — the utility's own interval. */
  exportIntervalMinutes: number | null;
  exportDetails: boolean;
  /** Minutes without a print after which the shift is closed; null — the utility's own value. */
  shiftIdleMinutes: number | null;
}

const intervalMinutes = (value: string | undefined): number | null => {
  const match = /^(\d{2}):(\d{2}):\d{2}$/.exec(value ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

export function settingsDraft(station: { title: string; config: LabelPrintStationConfig }): StationSettingsDraft {
  const config = station.config ?? {};
  return {
    title: station.title,
    orderFolders: (config.watch?.orderFolders ?? []).join('\n'),
    exportEnabled: Boolean(config.dailyExport?.enabled),
    exportConfigured: config.dailyExport !== undefined,
    exportFolder: config.dailyExport?.folder ?? '',
    exportIntervalMinutes: intervalMinutes(config.dailyExport?.interval),
    exportDetails: config.dailyExport?.includeDetails ?? true,
    shiftIdleMinutes: config.shift?.idleCloseMinutes ?? null,
  };
}

/** The settings as the utility reads them. A part with nothing typed is left out entirely. */
export function settingsConfig(draft: StationSettingsDraft): LabelPrintStationConfig {
  const folders = draft.orderFolders.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  const minutes = draft.exportIntervalMinutes;
  const pad = (value: number) => String(value).padStart(2, '0');
  const dailyExport = {
    enabled: draft.exportEnabled,
    ...(draft.exportFolder.trim() ? { folder: draft.exportFolder.trim() } : {}),
    ...(minutes !== null && minutes >= 1 && minutes < 1440 ? { interval: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00` } : {}),
    includeDetails: draft.exportDetails,
  };
  return {
    ...(folders.length > 0 ? { watch: { orderFolders: folders } } : {}),
    // Never set and still untouched: the part is not sent and the utility keeps its local setting. Once it was set
    // it is always sent — `enabled: false` is what switches the export off on the machine's computer.
    ...(draft.exportConfigured || draft.exportEnabled || draft.exportFolder.trim() || minutes !== null ? { dailyExport } : {}),
    ...(draft.shiftIdleMinutes !== null ? { shift: { idleCloseMinutes: draft.shiftIdleMinutes } } : {}),
  };
}

/**
 * The column «Файл деталей .xbir» of a printed label: the `.xbir` file of the map the label was printed from, against
 * the files of the saw orders from Bazis. An older backend gives no check: only whether the file was found.
 */
export function xbirCheckView(event: Pick<LabelPrintEvent, 'type' | 'hasXbirHash' | 'xbirCheck'>): { text: string; color: string; hint: string } | null {
  if (event.type !== 'label_printed') return null;
  const check = event.xbirCheck ?? (event.hasXbirHash ? null : { state: 'no_file' as const });
  if (!check) return { text: 'файл найден', color: 'default', hint: 'Утилита прислала контрольную сумму файла .xbir' };
  switch (check.state) {
    case 'matched':
      if (check.active === false) {
        return { text: 'недействующий раскрой', color: 'orange',
          hint: 'Файл есть в заказах Базис-распила, но только в раскроях, которые сейчас не действуют: в прогресс заказа бирка не засчитана' };
      }
      return { text: 'совпадает с Базисом', color: 'green',
        hint: check.orders > 1 ? `Файл тот же, что пришёл из Базиса, и он есть в нескольких заказах распила (${check.orders}): ссылка на заказ не показывается`
          : 'Файл тот же, что пришёл из Базиса в заказ распила' };
    case 'mismatch':
      return { text: 'не совпадает с Базисом', color: 'red',
        hint: 'У папки есть заказ Базис-распила, но файла с такой контрольной суммой в нём нет: файл изменили после выгрузки или печатали по другой версии. В прогресс заказа бирка не засчитана' };
    case 'cut_set':
      return { text: `набор ${check.setName}`, color: 'blue',
        hint: `Заказа Базис-распила для папки нет; папка относится к набору «Базис-раскрой» ${check.setName}. Если у набора нет ни одного заказа распила, статус его позиций считается по биркам` };
    case 'no_order':
      return { text: 'заказ не найден', color: 'orange', hint: 'Для папки не найден заказ Базис-распила, и не удалось однозначно определить набор «Базис-раскрой» по её номеру' };
    case 'no_file':
      return { text: 'файл .xbir не найден', color: 'orange', hint: 'Утилита не прислала контрольную сумму файла .xbir (файл в папке карты не найден или не прочитан): бирка не будет засчитана в прогресс заказа' };
    default:
      return { text: 'файл найден', color: 'default', hint: 'Утилита прислала контрольную сумму файла .xbir' };
  }
}
