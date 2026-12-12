import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/apiError';
import { labelPrintSearch, type LabelPrintEvent } from '../../api/labelPrintApi';
import {
  STATION_CODE_PATTERN, batchPosition, classifyLabelPrintFailure, clockDriftSeconds, clockDriftText, eventDetails, partSize, requestGate, settingsConfig, stateReasonText, folderLinks, xbirCheckView,
  settingsDraft, stationState,
} from './labelPrintModel';

const event = (patch: Partial<LabelPrintEvent>): LabelPrintEvent => ({
  eventId: 'e', stationId: 1, stationCode: 'KS828D-01', stationTitle: 'Пильный центр', type: 'label_printed',
  occurredAt: '2026-12-05T13:31:26Z', receivedAt: '2026-12-05T13:31:27Z', printJobId: 7, printer: 'Xprinter XP-350B',
  orderFolder: '1791-3', mapFolder: 'ЛДСП-3', labelNo: 24, partGuid: null, reprintNo: 0, xbirFileName: null, hasXbirHash: false,
  partName: 'планка', position: 'Ш2.02', material: 'ЛДСП 16 Дуб Вотан', product: 'шкаф', length: 716, width: 560, thickness: 16,
  labelsInJob: 1, indexInJob: 1, level: null, shift: null, ...patch,
});

describe('label print screen model', () => {
  it('describes an event in the words of the journal', () => {
    expect(eventDetails(event({}))).toBe('планка · Ш2.02 · 716 × 560 × 16 · ЛДСП 16 Дуб Вотан');
    expect(eventDetails(event({ partName: null, position: null, material: null, length: null, width: '560', thickness: undefined }))).toBe('');
    expect(eventDetails(event({ type: 'print_error', level: 'Error' }))).toBe('Error · Xprinter XP-350B');
    expect(eventDetails(event({ type: 'shift_closed', shift: { labelsPrinted: 226 } }))).toBe('бирок за смену: 226');
    expect(eventDetails(event({ type: 'shift_closed', shift: { labelsPrinted: 'many' } }))).toBe('');
    expect(eventDetails(event({ type: 'job_without_label', printer: null }))).toBe('');
    expect(partSize({ length: 716, width: null, thickness: 16 })).toBe('716 × 16');
  });

  it('shows the place of a label in its print job only for a batch', () => {
    expect(batchPosition({ labelsInJob: 1, indexInJob: 1 })).toBe(null);
    expect(batchPosition({ labelsInJob: 5, indexInJob: 2 })).toBe('2 из 5');
    expect(batchPosition({ labelsInJob: '5', indexInJob: 2 })).toBe(null);
  });

  it('puts «не на связи» before every other state of a station', () => {
    expect(stationState({ agentId: null, offline: null, mode: null, state: null })).toBe('no_agent');
    expect(stationState({ agentId: 'a', offline: true, mode: 'disabled', state: 'degraded' })).toBe('offline');
    expect(stationState({ agentId: 'a', offline: false, mode: 'disabled', state: 'healthy' })).toBe('paused');
    expect(stationState({ agentId: 'a', offline: false, mode: 'enabled', state: 'degraded' })).toBe('degraded');
    expect(stationState({ agentId: 'a', offline: false, mode: 'enabled', state: 'healthy' })).toBe('online');
    expect(stationState({ agentId: 'a', offline: false, mode: 'enabled', state: null })).toBe('online');
  });

  it('measures how far the clock of the machine is from the moment of its heartbeat', () => {
    expect(clockDriftSeconds({ agentTime: '2026-12-05T13:05:00Z', lastHeartbeatAt: '2026-12-05T13:00:00Z' })).toBe(300);
    expect(clockDriftSeconds({ agentTime: '2026-12-05T12:59:58Z', lastHeartbeatAt: '2026-12-05T13:00:00Z' })).toBe(-2);
    expect(clockDriftSeconds({ agentTime: 'yesterday', lastHeartbeatAt: '2026-12-05T13:00:00Z' })).toBe(null);
    expect(clockDriftSeconds({ agentTime: null, lastHeartbeatAt: '2026-12-05T13:00:00Z' })).toBe(null);
    // The utility's own measurement wins; above zero means the machine's clock is behind.
    expect(clockDriftSeconds({ agentTime: '2026-12-05T13:05:00Z', lastHeartbeatAt: '2026-12-05T13:00:00Z', clockSkewSeconds: 148.2 })).toBe(-148);
    expect(clockDriftSeconds({ agentTime: null, lastHeartbeatAt: null, clockSkewSeconds: -40 })).toBe(40);
    expect(clockDriftText(-148)).toBe('2 мин 28 с');
    expect(clockDriftText(45)).toBe('45 с');
    expect(clockDriftText(120)).toBe('2 мин');
  });

  it('links a folder only to the screens the reader can open', () => {
    const event = { sawOrderId: 61, cutSet: { cutSetId: 5, name: ' БР-137 ' } };
    expect(folderLinks(event, { sawOrders: true, cutSets: true })).toEqual({ sawOrderId: 61, cutSet: { cutSetId: 5, name: 'БР-137' } });
    expect(folderLinks(event, { sawOrders: false, cutSets: true })).toEqual({ sawOrderId: null, cutSet: { cutSetId: 5, name: 'БР-137' } });
    expect(folderLinks(event, { sawOrders: true, cutSets: false })).toEqual({ sawOrderId: 61, cutSet: null });
    expect(folderLinks({}, { sawOrders: true, cutSets: true })).toEqual({ sawOrderId: null, cutSet: null });
  });

  it('says in words that the labels are not recognised; another reason is shown as the utility wrote it', () => {
    expect(stateReasonText('NO_LABEL_OPENS:25')).toBe('бирки не распознаются: заданий подряд без бирки — 25');
    expect(stateReasonText('queue is growing')).toBe('queue is growing');
    expect(stateReasonText(null)).toBeNull();
  });

  it('tells a switched-off section from an error and words the known errors', () => {
    const failure = (code: string, status: number) => classifyLabelPrintFailure(new ApiError({ code, status, message: 'raw' } as never));
    expect(failure('LABEL_PRINT_DISABLED', 503)).toEqual({ kind: 'disabled' });
    expect(failure('LABEL_PRINT_STATION_EXISTS', 409)).toEqual({ kind: 'error', message: 'Станок с таким кодом уже есть' });
    expect(failure('NOT_FOUND', 404)).toEqual({ kind: 'error', message: 'Экран ещё недоступен: backend не обновлён' });
    expect(classifyLabelPrintFailure(new Error('сеть'))).toEqual({ kind: 'error', message: 'сеть' });
    expect(classifyLabelPrintFailure('?')).toEqual({ kind: 'error', message: 'Не удалось загрузить данные' });
  });

  it('builds the query without empty filters and keeps only the latest request', () => {
    expect(labelPrintSearch({ page: 2, pageSize: 50, tzOffset: 300, types: ['label_printed', 'print_error'], q: 'кашемир', stationId: 3 }))
      .toBe('page=2&pageSize=50&tzOffset=300&type=label_printed%2Cprint_error&stationId=3&q=%D0%BA%D0%B0%D1%88%D0%B5%D0%BC%D0%B8%D1%80');
    expect(labelPrintSearch({ page: 1, pageSize: 50, types: [], q: '', dateFrom: '2026-12-01' })).toBe('page=1&pageSize=50&dateFrom=2026-12-01');
    expect(labelPrintSearch({ tzOffset: 0 })).toBe('tzOffset=0');
    const gate = requestGate();
    const first = gate.start();
    const second = gate.start();
    expect(gate.isLatest(first)).toBe(false);
    expect(gate.isLatest(second)).toBe(true);
  });

  it('turns the settings form into the shape the utility reads and back', () => {
    const config = { watch: { orderFolders: ['U:\\УП\\PC.KDT', 'D:\\Заказы'] },
      dailyExport: { enabled: true, folder: 'D:\\Итоги', interval: '01:30:00', includeDetails: false }, shift: { idleCloseMinutes: 90 } };
    const draft = settingsDraft({ title: 'Пильный центр', config });
    expect(draft).toEqual({ title: 'Пильный центр', orderFolders: 'U:\\УП\\PC.KDT\nD:\\Заказы', exportEnabled: true, exportConfigured: true, exportFolder: 'D:\\Итоги',
      exportIntervalMinutes: 90, exportDetails: false, shiftIdleMinutes: 90 });
    expect(settingsConfig(draft)).toEqual(config);
    // Nothing typed: nothing is sent, the utility keeps its own settings.
    const empty = settingsDraft({ title: 'x', config: {} });
    expect(empty).toMatchObject({ orderFolders: '', exportEnabled: false, exportConfigured: false, exportIntervalMinutes: null, shiftIdleMinutes: null });
    expect(settingsConfig(empty)).toEqual({});
    expect(settingsConfig({ ...empty, orderFolders: '  U:\\A \n\n', exportEnabled: true, exportIntervalMinutes: 5 }))
      .toEqual({ watch: { orderFolders: ['U:\\A'] }, dailyExport: { enabled: true, interval: '00:05:00', includeDetails: true } });
    expect(settingsConfig({ ...empty, exportFolder: 'D:\\x' })).toEqual({ dailyExport: { enabled: false, folder: 'D:\\x', includeDetails: true } });
  });

  it('switching the export off reaches the utility as an explicit «off», also on every later save', () => {
    // Switched on with nothing else typed: the folder and the interval stay local on the machine's computer.
    const fresh = settingsDraft({ title: 'x', config: {} });
    const on = settingsConfig({ ...fresh, exportEnabled: true });
    expect(on).toEqual({ dailyExport: { enabled: true, includeDetails: true } });
    // The form is opened again and the checkbox is cleared: the part is still sent, with enabled false.
    const off = settingsConfig({ ...settingsDraft({ title: 'x', config: on }), exportEnabled: false });
    expect(off).toEqual({ dailyExport: { enabled: false, includeDetails: true } });
    // Saved once more without touching anything: it stays an explicit «off», it does not vanish.
    expect(settingsConfig(settingsDraft({ title: 'x', config: off }))).toEqual(off);
  });

  it('accepts the station codes the backend accepts', () => {
    expect(STATION_CODE_PATTERN.test('KS828D-01')).toBe(true);
    expect(STATION_CODE_PATTERN.test('-01')).toBe(false);
    expect(STATION_CODE_PATTERN.test('станок')).toBe(false);
  });
});

describe('xbirCheckView', () => {
  it('names the check of the .xbir file of a printed label; nothing for other events', () => {
    const text = (patch: Partial<LabelPrintEvent>) => xbirCheckView(event(patch))?.text ?? null;
    expect(text({ type: 'job_without_label' })).toBeNull();
    expect(text({ xbirCheck: { state: 'matched', orders: 1, active: true } })).toBe('совпадает с Базисом');
    expect(xbirCheckView(event({ xbirCheck: { state: 'matched', orders: 2, active: true } }))?.hint).toContain('нескольких заказах распила (2)');
    expect(text({ xbirCheck: { state: 'matched', orders: 1, active: false } })).toBe('недействующий раскрой');
    expect(text({ xbirCheck: { state: 'mismatch' } })).toBe('не совпадает с Базисом');
    expect(text({ xbirCheck: { state: 'cut_set', setName: 'БР-146' } })).toBe('набор БР-146');
    expect(text({ xbirCheck: { state: 'no_order' } })).toBe('заказ не найден');
    expect(text({ xbirCheck: { state: 'no_file' } })).toBe('файл .xbir не найден');
    // An older backend: only whether the file was found.
    expect(text({ hasXbirHash: false })).toBe('файл .xbir не найден');
    expect(text({ hasXbirHash: true })).toBe('файл найден');
    // A state a newer backend may add: neutral, never «не найден».
    expect(text({ hasXbirHash: true, xbirCheck: { state: 'later' } as unknown as LabelPrintEvent['xbirCheck'] })).toBe('файл найден');
  });
});
