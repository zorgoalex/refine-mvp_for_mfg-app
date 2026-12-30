import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

export type LabelPrintEventType = 'label_printed' | 'job_without_label' | 'label_opened_not_printed' | 'print_error' | 'shift_closed';

export interface LabelPrintEvent {
  eventId: string;
  stationId: number;
  stationCode: string;
  stationTitle: string;
  type: LabelPrintEventType;
  occurredAt: string;
  receivedAt: string;
  printJobId: number | null;
  printer: string | null;
  orderFolder: string | null;
  mapFolder: string | null;
  labelNo: number | null;
  partGuid: string | null;
  reprintNo: number | null;
  xbirFileName: string | null;
  hasXbirHash: boolean;
  /** The saw order the folder (or the cutting file) leads to; absent from an older backend or without the right. */
  sawOrderId?: number | null;
  /** The «Базис-раскрой» set of a folder of the «БР» series. */
  cutSet?: { cutSetId: number; name: string } | null;
  /** What the `.xbir` file of a printed label is against Bazis; absent from an older backend, null for other events. */
  xbirCheck?: LabelPrintXbirCheck | null;
  /** The utility found the label after the fact, by the time its file was last read; absent from an older backend. */
  recovered?: boolean;
  partName: string | null;
  position: string | null;
  material: string | null;
  product: string | null;
  length: unknown;
  width: unknown;
  thickness: unknown;
  labelsInJob: unknown;
  indexInJob: unknown;
  level: string | null;
  shift: Record<string, unknown> | null;
}

export type LabelPrintXbirCheck =
  | { state: 'no_file' | 'mismatch' | 'no_order' }
  | { state: 'matched'; orders: number; active?: boolean }
  | { state: 'cut_set'; setName: string };

export interface CutSetLabels {
  truncated: boolean;
  labels: { orderFolder: string | null; mapFolder: string | null; labelNo: number; position: string | null; thickness: unknown; occurredAt: string }[];
}

export interface LabelPrintEventsPage {
  total: number;
  page: number;
  pageSize: number;
  items: LabelPrintEvent[];
  rights: { canManageAgents: boolean };
}

export interface LabelPrintEventsQuery {
  page: number;
  pageSize: number;
  dateFrom?: string;
  dateTo?: string;
  tzOffset?: number;
  types?: LabelPrintEventType[];
  stationId?: number;
  q?: string;
}

export interface LabelPrintDay {
  day: string;
  stationId: number;
  labelsPrinted: number;
  reprints: number;
  labelsWithoutXbirHash: number;
  /** Labels found after the fact, part of `labelsPrinted`; absent from an older backend. */
  labelsRecovered?: number;
  orderFolders: number;
  jobsWithoutLabel: number;
  labelsOpenedNotPrinted: number;
  printErrors: number;
  firstPrintAt: string | null;
  lastPrintAt: string | null;
}

/** Settings the utility reads from ERP, in its own shape; a part that is left out stays as set on the machine's computer. */
export interface LabelPrintStationConfig {
  watch?: { orderFolders: string[] };
  dailyExport?: { enabled?: boolean; folder?: string; interval?: string; includeDetails?: boolean };
  shift?: { idleCloseMinutes: number };
}

export interface LabelPrintStation {
  stationId: number;
  code: string;
  title: string;
  config: LabelPrintStationConfig;
  configVersion: number;
  agentId: string | null;
  machineName: string | null;
  mode: 'enabled' | 'disabled' | null;
  agentVersion: string | null;
  lastHeartbeatAt: string | null;
  registeredAt: string | null;
  state: string | null;
  stateReason: string | null;
  queueLength: number | null;
  quarantined: number | null;
  agentTime: string | null;
  /** Measured by the utility (0.3.3+): above zero — the clock of the machine's computer is behind ERP. */
  clockSkewSeconds?: number | null;
  lastEventAt: string | null;
  /** null: the station has no working agent. */
  offline: boolean | null;
}

export interface LabelPrintAgent {
  agentId: string;
  stationId: number;
  machineName: string;
  mode: 'enabled' | 'disabled';
  agentVersion: string | null;
  registeredAt: string;
  lastSeenAt: string | null;
  lastHeartbeatAt: string | null;
  revokedAt: string | null;
  revokedReason: 'manual' | 'superseded' | null;
  supersededBy: string | null;
}

export interface LabelPrintPendingCode {
  codeId: number;
  stationId: number;
  note: string | null;
  createdAt: string;
  expiresAt: string;
}

/**
 * «Распилено» of a saw order: labels printed (the number of pieces at most), of the pieces of the materials in force.
 * Offcut labels cannot be told from part labels here, so the number can be too high by the offcut labels printed.
 */
export interface SawOrderPrintMark {
  orderId: number;
  /** Version of the saw order the numbers were counted at. */
  orderVersion: number;
  pieceCount: number;
  printedCount: number;
  /** False (or absent on an older backend) when offcut labels could not be left out of `printedCount`. */
  exact?: boolean;
  lastPrintedAt: string | null;
}

/**
 * `counted`: a label of a cutting of the order that is in force (a part or an offcut — the card tells them apart by
 * the document). The rest belong to the order but are not counted: a cutting that is not in force, another version
 * of the cutting sheet, no hash of the cutting file.
 */
export type SawOrderPrintKind = 'counted' | 'other_cutting' | 'other_version' | 'unconfirmed';

export interface SawOrderPrint {
  eventId: string;
  stationCode: string;
  occurredAt: string;
  labelNo: number | null;
  reprintNo: number | null;
  partGuid: string | null;
  orderFolder: string | null;
  mapFolder: string | null;
  materialKey: string | null;
  materialName: string | null;
  kind: SawOrderPrintKind;
  partName: string | null;
  position: string | null;
  product: string | null;
  material: string | null;
  length: unknown;
  width: unknown;
  thickness: unknown;
  sheetNo: unknown;
  mapNo: unknown;
}

export interface SawOrderPrints extends SawOrderPrintMark {
  /** There are more prints than the answer carries; the numbers are counted over all of them. */
  truncated: boolean;
  prints: SawOrderPrint[];
}

export type LabelPrintOrderState = 'not_printed' | 'no_xbir' | 'done' | 'active' | 'incomplete' | 'short' | 'idle';

/** One order folder of the saw centre. The numbers are of its whole history, not of the period asked for. */
export interface LabelPrintOrder {
  stationId: number;
  stationTitle: string;
  orderFolder: string;
  state: LabelPrintOrderState;
  /** The machine has or once had two folders of this name: its printed maps are not known, and it is never `done`. */
  ambiguous: boolean;
  /** Labels of the maps whose sheet is known, and how many of them are printed. */
  labels: number;
  printed: number;
  /** Null when some map is not known. */
  percent: number | null;
  /** Different labels printed, the maps that are not known included. */
  labelsPrinted: number;
  mapsTotal: number;
  mapsDone: number;
  mapsStarted: number;
  mapsNotStarted: number;
  mapsWithoutFile: number;
  mapsWithoutSummary: number;
  reprints: number;
  openedNotPrinted: number;
  snapshotAt: string | null;
  firstPrintAt: string | null;
  lastPrintAt: string | null;
  sawOrderId: number | null;
  cutSet: { cutSetId: number; name: string } | null;
}

export interface LabelPrintOrdersPage {
  total: number;
  page: number;
  pageSize: number;
  counts: Record<'all' | LabelPrintOrderState, number>;
  items: LabelPrintOrder[];
}

export interface LabelPrintOrdersQuery {
  page: number;
  pageSize: number;
  dateFrom?: string;
  dateTo?: string;
  tzOffset?: number;
  stationId?: number;
  q?: string;
  state?: LabelPrintOrderState;
  unfinished?: boolean;
}

export interface LabelPrintOrderMap {
  mapFolder: string;
  kind: 'current' | 'finished_removed' | 'no_file' | 'no_summary' | 'two_folders';
  /** Labels of the sheet; null — not known. */
  labels: number | null;
  printed: number;
  fileName: string | null;
  reprints: number;
  lastPrintAt: string | null;
  missingLabels: number[];
  /** Printed numbers the sheet does not have. */
  extraLabels: number[];
  /** Labels of parts by the saw orders, for a map no snapshot has told about. */
  bazis: { labels: number; printed: number } | null;
}

export interface LabelPrintOrderLabel {
  mapFolder: string;
  labelNo: number;
  prints: number;
  firstPrintAt: string;
  lastPrintAt: string;
  partName: string | null;
  position: string | null;
  length: unknown;
  width: unknown;
  thickness: unknown;
}

export interface LabelPrintOrderMaps {
  snapshotAt: string | null;
  truncated: boolean;
  maps: LabelPrintOrderMap[];
  labels: LabelPrintOrderLabel[];
}

/** The query string of the journal and the daily totals; empty filters are left out. */
export function labelPrintSearch(query: Partial<LabelPrintEventsQuery>): string {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  if (query.tzOffset !== undefined) params.set('tzOffset', String(query.tzOffset));
  if (query.types?.length) params.set('type', query.types.join(','));
  if (query.stationId) params.set('stationId', String(query.stationId));
  if (query.q) params.set('q', query.q);
  return params.toString();
}

export function labelPrintOrdersSearch({ state, unfinished, ...query }: LabelPrintOrdersQuery): string {
  const params = new URLSearchParams(labelPrintSearch(query));
  if (state) params.set('state', state);
  if (unfinished) params.set('unfinished', 'true');
  return params.toString();
}

export const labelPrintApi = {
  orders: (query: LabelPrintOrdersQuery) => httpClient.get<LabelPrintOrdersPage>(`${apiRoutes.labelPrint.orders}?${labelPrintOrdersSearch(query)}`),
  orderMaps: (stationId: number, orderFolder: string) =>
    httpClient.get<LabelPrintOrderMaps>(`${apiRoutes.labelPrint.orderMaps}?${new URLSearchParams({ stationId: String(stationId), orderFolder }).toString()}`),
  events: (query: LabelPrintEventsQuery) => httpClient.get<LabelPrintEventsPage>(`${apiRoutes.labelPrint.events}?${labelPrintSearch(query)}`),
  daily: (query: Pick<LabelPrintEventsQuery, 'dateFrom' | 'dateTo' | 'tzOffset' | 'stationId'>) =>
    httpClient.get<{ days: LabelPrintDay[] }>(`${apiRoutes.labelPrint.daily}?${labelPrintSearch(query)}`),
  stations: () => httpClient.get<{ stations: LabelPrintStation[] }>(apiRoutes.labelPrint.stations),
  sawOrderMarks: (orderIds: number[]) =>
    httpClient.get<{ marks: SawOrderPrintMark[] }>(`${apiRoutes.labelPrint.sawOrderMarks}?orderIds=${orderIds.join(',')}`),
  sawOrderPrints: (orderId: number) => httpClient.get<SawOrderPrints>(apiRoutes.labelPrint.sawOrderPrints(orderId)),
  /** Labels printed in the folders of a «Базис-раскрой» set that have no saw order. */
  cutSetLabels: (setId: number) => httpClient.get<CutSetLabels>(apiRoutes.labelPrint.cutSetLabels(setId)),
  agents: () => httpClient.get<{ agents: LabelPrintAgent[]; pendingCodes: LabelPrintPendingCode[] }>(apiRoutes.labelPrint.agents),
  createStation: (body: { code: string; title: string }) => httpClient.post<LabelPrintStation>(apiRoutes.labelPrint.stations, body),
  /** `version` is the `configVersion` the form was opened with: a station changed meanwhile answers 409. */
  updateStation: (stationId: number, body: { version: number; title?: string; config?: LabelPrintStationConfig }) =>
    httpClient.patch<unknown>(apiRoutes.labelPrint.station(stationId), body),
  issueCode: (stationId: number, note: string | null) =>
    httpClient.post<{ codeId: number; registrationCode: string; expiresAt: string }>(apiRoutes.labelPrint.registrationCodes(stationId), { note }),
  revokeAgent: (agentId: string) => httpClient.post<unknown>(apiRoutes.labelPrint.agentRevoke(agentId), {}),
  setAgentMode: (agentId: string, mode: 'enabled' | 'disabled') => httpClient.patch<unknown>(apiRoutes.labelPrint.agent(agentId), { mode }),
};
