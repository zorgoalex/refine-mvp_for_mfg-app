import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

export type SawSourceRole = 'intake' | 'workshop_copy';

export interface SawSource {
  sourceId: number;
  role: SawSourceRole;
  primary: boolean;
  machineName: string;
  managerName: string | null;
  rootId: number;
  folderName: string;
  rootPath: string | null;
  copyState: 'same' | 'differs' | null;
  attachBasis: string | null;
  pairingBasis: 'auto' | 'manual' | null;
  pairingState: 'confirmed' | 'ambiguous' | null;
  latestRevisionNo: number | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  folderState: 'present' | 'removed';
  folderStateAt: string | null;
  agentRevoked: boolean;
}

export interface SawOnec {
  linkId: number;
  kind: 'linked' | 'not_in_onec';
  origin: 'auto' | 'manual';
  linkedAt: string | null;
  number: string | null;
  date: string | null;
  counterpartyName: string | null;
  posted: boolean | null;
  deletedInOnec: boolean | null;
  amount?: string | number | null;
  currency?: string;
}

export interface SawOrder {
  orderId: number;
  folderName: string;
  bazisOrderNumber: string | null;
  numberPrefix: string;
  numberValue: number | null;
  orderDate: string;
  orderDateSource: 'received' | 'files';
  materialCount: number;
  totals: Record<string, unknown> | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  version: number;
  sources: SawSource[];
  onec: SawOnec | null;
}

export interface SawRights { canViewFinancials: boolean; canManage: boolean; canManageAgents: boolean }

export interface SawOrdersPage extends SawRights { items: SawOrder[]; total: number; page: number; pageSize: number }

export interface SawMaterial {
  position: number | null;
  materialKey: string | null;
  name: string | null;
  article: string | null;
  thickness: number | null;
  sheetLength: number | null;
  sheetWidth: number | null;
  sheetsUsed: number | null;
  sheetsAreaM2: number | null;
  partsAreaM2: number | null;
  wastePercent: number | null;
  cutLengthM: number | null;
  partCount: number | null;
  pieceCount: number | null;
}

export interface SawRevision { sourceId: number; revisionNo: number; receivedAt: string; sizeBytes: number | null; machineName: string; role: SawSourceRole }

export interface SawEvent {
  eventType: 'source_removed' | 'source_restored' | 'parse_failed';
  occurredAt: string | null;
  receivedAt: string | null;
  errorCode: string | null;
  applied: boolean | null;
  machineName: string | null;
  sourceId: number | null;
}

export interface SawOrderCard extends SawOrder, SawRights {
  orderNumberBase: string | null;
  orderNumberSuffix: string | null;
  materials: SawMaterial[];
  revisions: SawRevision[];
  events: SawEvent[];
}

/** The whole `bazis-order/v1` document of the order: the latest upload of its main source. */
export interface SawOrderDocument {
  orderId: number;
  sourceId: number | null;
  role?: SawSourceRole;
  machineName?: string;
  revisionNo?: number;
  receivedAt?: string;
  document: Record<string, unknown> | null;
}

export type AgentMode = 'normal' | 'pause_delivery' | 'disabled';

export interface SawAgent {
  agentId: number;
  machineName: string;
  managerUserId: number | null;
  managerName: string | null;
  mode: AgentMode;
  isNewWorkshop: boolean;
  configVersion: number | null;
  agentVersion: string | null;
  registeredAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedReason: 'manual' | 'superseded' | null;
  roots: { rootId: number; path: string; boundAt: string | null }[];
  sourceCount: number;
}

export interface SawPendingCode { codeId: number; note: string | null; createdAt: string; expiresAt: string; managerUserId: number | null; isNewWorkshop: boolean }

export interface SawListQuery {
  q?: string;
  page: number;
  pageSize: number;
  onec?: 'linked' | 'unlinked';
  workshopCopy?: boolean;
  dateFrom?: string;
  dateTo?: string;
}

export function sawOrdersSearch(query: SawListQuery): string {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  params.set('page', String(query.page));
  params.set('pageSize', String(query.pageSize));
  if (query.onec) params.set('onec', query.onec);
  if (query.workshopCopy) params.set('workshopCopy', 'true');
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  return params.toString();
}

export const bazisSawOrdersApi = {
  list: (query: SawListQuery) => httpClient.get<SawOrdersPage>(`${apiRoutes.bazisSawOrders.list}?${sawOrdersSearch(query)}`),
  row: (orderId: number) => httpClient.get<SawOrderCard>(apiRoutes.bazisSawOrders.row(orderId)),
  document: (orderId: number) => httpClient.get<SawOrderDocument>(apiRoutes.bazisSawOrders.document(orderId)),
  agents: () => httpClient.get<{ agents: SawAgent[]; pendingCodes: SawPendingCode[] }>(apiRoutes.bazisSawOrders.agents),
  issueCode: (note: string | null, isNewWorkshop: boolean) =>
    httpClient.post<{ codeId: number; registrationCode: string; expiresAt: string }>(
      apiRoutes.bazisSawOrders.registrationCodes, { note, isNewWorkshop }),
  revoke: (agentId: number) => httpClient.post<unknown>(apiRoutes.bazisSawOrders.agentRevoke(agentId), {}),
  patchAgent: (agentId: number, body: { mode?: AgentMode; isNewWorkshop?: boolean }) =>
    httpClient.patch<unknown>(apiRoutes.bazisSawOrders.agent(agentId), body),
};
