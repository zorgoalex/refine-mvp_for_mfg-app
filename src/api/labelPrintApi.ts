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

export const labelPrintApi = {
  events: (query: LabelPrintEventsQuery) => httpClient.get<LabelPrintEventsPage>(`${apiRoutes.labelPrint.events}?${labelPrintSearch(query)}`),
  daily: (query: Pick<LabelPrintEventsQuery, 'dateFrom' | 'dateTo' | 'tzOffset' | 'stationId'>) =>
    httpClient.get<{ days: LabelPrintDay[] }>(`${apiRoutes.labelPrint.daily}?${labelPrintSearch(query)}`),
  stations: () => httpClient.get<{ stations: LabelPrintStation[] }>(apiRoutes.labelPrint.stations),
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
