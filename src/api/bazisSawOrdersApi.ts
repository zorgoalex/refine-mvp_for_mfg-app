import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

export type SawSourceRole = 'intake' | 'workshop_copy';

export interface SawSource {
  sourceId: number;
  role: SawSourceRole;
  primary: boolean;
  /** The name of the workplace as shown: the one a person gave it, else the technical name of the computer. */
  machineName: string;
  /** The technical name of the computer, as the utility reports it. */
  technicalName?: string;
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
  /** Card only: when the files of the folder were made on its computer (earliest file time of its first upload). */
  filesModifiedAt?: string | null;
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
  /** Key of the linked 1C order; absent for «не заказ 1С». */
  sourceId?: number | null;
  refKey?: string | null;
  documentId?: number | null;
  reason?: string | null;
  linkedBy?: string | null;
  stateName?: string | null;
  shipmentDate?: string | null;
  /** The folder number changed after a person made the link. */
  numberChanged?: boolean;
  paymentStatus?: string | null;
  /** The ERP client linked to the 1C counterparty of the order; absent for a reader without the right to see clients. */
  clients?: { clientId: number; name: string }[];
}

/** An ERP order of a «Базис-раскрой» set; the client only for a reader with the right to see clients. */
export interface SawCutSetOrder { orderId: number; name: string | null; clientId?: number | null; clientName?: string | null }
/**
 * The «Базис-раскрой» set of the same name («БР-N»). `ambiguous` with `count` when several sets bear the name: none
 * of them is taken. `orders` — the ERP orders the reader may see; absent without the right to see orders.
 */
export type SawCutSet =
  | { ambiguous?: false; cutSetId: number; name: string; orders?: SawCutSetOrder[] }
  | { ambiguous: true; count: number };

/** A 1C customer order that may be the order of the folder. */
export interface SawOnecCandidate {
  sourceId: number;
  refKey: string;
  number: string | null;
  date: string | null;
  counterpartyName: string | null;
  posted: boolean | null;
  series: string;
  /** Of a series the automatic matching links by itself. */
  automatic: boolean;
  amount?: string | number | null;
  currency?: string | null;
}

export type SawOnecState = 'linked' | 'not_in_onec' | 'ambiguous' | 'not_found';
export interface SawManualResult { orderId: number; version: number; changed: boolean }

export interface SawOrder {
  orderId: number;
  folderName: string;
  bazisOrderNumber: string | null;
  numberPrefix: string;
  numberValue: number | null;
  orderDate: string;
  orderDateSource: 'received' | 'files';
  /** Creation time of the order; null for the orders received before the field appeared. */
  orderCreatedAt?: string | null;
  materialCount: number;
  totals: Record<string, unknown> | null;
  /** Totals over the cuttings that count; set only when a material folder holds several cuttings. */
  activeTotals?: Record<string, unknown> | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  version: number;
  sources: SawSource[];
  onec: SawOnec | null;
  cutSet?: SawCutSet | null;
}

export interface SawRights { canViewFinancials: boolean; canManage: boolean; canManageAgents: boolean }

export interface SawOrdersPage extends SawRights {
  items: SawOrder[]; total: number; page: number; pageSize: number;
  /** The client filter the backend applied; absent when none was applied (or the backend has no such filter). */
  clientId?: number;
}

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
  /** The material folder, when it holds several cuttings (each cutting is its own material row then). */
  cuttingFolder?: string | null;
  cuttingSourceFile?: string | null;
  cuttingModifiedAt?: string | null;
  /** False for a cutting that does not count; absent on an older backend (everything counts). */
  isActive?: boolean;
  activeBasis?: 'auto' | 'manual' | null;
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
  onecState?: SawOnecState;
  onecCandidates?: SawOnecCandidate[];
  /** Paid and shipped by the linked 1C order; only with the financial right. */
  onecPayments?: { paid: string | null; shipped: string | null } | null;
  /** The automatic matching with 1C is switched on. */
  matchingEnabled?: boolean;
}

/** The whole `bazis-order/v1` document of the order: the latest upload of its main source. */
export interface SawOrderDocument {
  orderId: number;
  sourceId: number | null;
  role?: SawSourceRole;
  machineName?: string;
  revisionNo?: number;
  receivedAt?: string;
  /** The order version and the cuttings left out, read in the same snapshot as the document. */
  orderVersion?: number | null;
  inactiveMaterialKeys?: string[];
  document: Record<string, unknown> | null;
}

export type AgentMode = 'normal' | 'pause_delivery' | 'disabled';

export interface SawAgent {
  agentId: number;
  /** Technical name of the computer, as the utility reports it. */
  machineName: string;
  /** The name a person gave the workplace; null — the technical name is shown. */
  displayName?: string | null;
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
  /** What the utility reported in its last signal: folders it could not send and why. */
  problems?: { code: string | null; orderKey: string | null; rootId: string | null; sinceUtc: string | null }[];
  queue?: { rejected?: number; ordersTracked?: number; pendingRevisions?: number; pendingEvents?: number; unknownOutcome?: number } | null;
}

export interface SawPendingCode { codeId: number; note: string | null; createdAt: string; expiresAt: string; managerUserId: number | null; isNewWorkshop: boolean }

export interface SawListQuery {
  q?: string;
  page: number;
  pageSize: number;
  onec?: 'linked' | 'unlinked';
  cutSet?: 'linked' | 'unlinked';
  workshopCopy?: boolean;
  dateFrom?: string;
  dateTo?: string;
  /** Minutes the reader is ahead of UTC; sent with a date filter so that its days are the reader's days. */
  tzOffset?: number;
  /** Only orders of this ERP client (the client of the 1C counterparty of the linked 1C order). */
  clientId?: number;
  /** Orders with an ERP client in the «Клиент» column, or without one. */
  client?: 'with' | 'without';
}

export function sawOrdersSearch(query: SawListQuery): string {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  params.set('page', String(query.page));
  params.set('pageSize', String(query.pageSize));
  if (query.onec) params.set('onec', query.onec);
  if (query.cutSet) params.set('cutSet', query.cutSet);
  if (query.workshopCopy) params.set('workshopCopy', 'true');
  if (query.client) params.set('client', query.client);
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  if ((query.dateFrom || query.dateTo) && typeof query.tzOffset === 'number') params.set('tzOffset', String(query.tzOffset));
  if (typeof query.clientId === 'number') params.set('clientId', String(query.clientId));
  return params.toString();
}

export const bazisSawOrdersApi = {
  list: (query: SawListQuery) => httpClient.get<SawOrdersPage>(`${apiRoutes.bazisSawOrders.list}?${sawOrdersSearch(query)}`),
  row: (orderId: number) => httpClient.get<SawOrderCard>(apiRoutes.bazisSawOrders.row(orderId)),
  document: (orderId: number) => httpClient.get<SawOrderDocument>(apiRoutes.bazisSawOrders.document(orderId)),
  /** `materialKey = null` returns the folder to the automatic choice (the latest cutting). */
  chooseCutting: (orderId: number, body: { folder: string; materialKey: string | null; version: number }) =>
    httpClient.put<{ orderId: number; version: number; activeMaterialKey: string | null; basis: 'auto' | 'manual' | null; changed: boolean }>(
      apiRoutes.bazisSawOrders.cuttingChoices(orderId), body),
  searchOnec: (orderId: number, q: string) =>
    httpClient.get<{ items: SawOnecCandidate[] }>(`${apiRoutes.bazisSawOrders.onecCandidates(orderId)}?q=${encodeURIComponent(q)}`),
  linkOnec: (orderId: number, body: { sourceId: number; refKey: string; version: number }) =>
    httpClient.post<SawManualResult>(apiRoutes.bazisSawOrders.onecLink(orderId), body),
  /** Takes back a manual link or «не заказ 1С»; the automatic matching decides again. */
  unlinkOnec: (orderId: number, version: number) => httpClient.post<SawManualResult>(apiRoutes.bazisSawOrders.onecUnlink(orderId), { version }),
  notInOnec: (orderId: number, version: number) => httpClient.post<SawManualResult>(apiRoutes.bazisSawOrders.notInOnec(orderId), { version }),
  rematch: () => httpClient.post<{ checked: number; changed: number; skipped: boolean }>(apiRoutes.bazisSawOrders.rematch, {}),
  agents: () => httpClient.get<{ agents: SawAgent[]; pendingCodes: SawPendingCode[] }>(apiRoutes.bazisSawOrders.agents),
  issueCode: (note: string | null, isNewWorkshop: boolean) =>
    httpClient.post<{ codeId: number; registrationCode: string; expiresAt: string }>(
      apiRoutes.bazisSawOrders.registrationCodes, { note, isNewWorkshop }),
  revoke: (agentId: number) => httpClient.post<unknown>(apiRoutes.bazisSawOrders.agentRevoke(agentId), {}),
  patchAgent: (agentId: number, body: { mode?: AgentMode; isNewWorkshop?: boolean; displayName?: string | null }) =>
    httpClient.patch<unknown>(apiRoutes.bazisSawOrders.agent(agentId), body),
};
