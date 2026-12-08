import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

export const LDSP_STAGES = ['to_saw', 'sawn', 'edged', 'drilled', 'done'] as const;
export type LdspStage = typeof LDSP_STAGES[number];

/** A card of the «ЛДСП-работы» board: one saw order at its production stage. */
export interface LdspCard {
  orderId: number;
  folderName: string;
  orderDate: string;
  orderCreatedAt: string | null;
  stage: LdspStage;
  /** 0 — the order has no card yet and stands in «К распилу». */
  version: number;
  orderVersion: number;
  /** The folder changed after the stage was marked: the card goes on only after the composition is confirmed. */
  compositionChanged: boolean;
  folderRemoved: boolean;
  needsEdging: boolean;
  needsDrilling: boolean;
  materialCount: number;
  sheets: number | null;
  pieceCount: number | null;
  machine: string | null;
  workshopCopy: boolean;
  onecNumber: string | null;
  clientName: string | null;
  stageChangedAt: string | null;
  stageChangedBy: string | null;
}

export interface LdspColumn { stage: LdspStage; title: string; total: number; cards: LdspCard[] }
export interface LdspBoard { columns: LdspColumn[]; canManage: boolean }
export interface LdspBoardQuery { q?: string; dateFrom?: string; dateTo?: string; workshopCopy?: boolean; doneDays?: number }
export interface LdspMove { moveId: number; kind: 'move' | 'confirm_composition'; fromStage: LdspStage; toStage: LdspStage;
  origin: string; movedAt: string; movedBy: string | null;
  /** Name of the rule of «Автостатусы» that moved the card (origin `automation`). */
  ruleName?: string | null }

export function ldspBoardSearch(query: LdspBoardQuery): string {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  if (query.workshopCopy) params.set('workshopCopy', 'true');
  if (typeof query.doneDays === 'number') params.set('doneDays', String(query.doneDays));
  return params.toString();
}

export const ldspBoardApi = {
  board: (query: LdspBoardQuery) => {
    const search = ldspBoardSearch(query);
    return httpClient.get<LdspBoard>(search ? `${apiRoutes.ldspBoard.board}?${search}` : apiRoutes.ldspBoard.board);
  },
  move: (card: Pick<LdspCard, 'orderId' | 'version' | 'orderVersion'>, stage: LdspStage, confirmComposition = false) =>
    httpClient.put<LdspCard>(apiRoutes.ldspBoard.stage(card.orderId),
      { stage, version: card.version, orderVersion: card.orderVersion, ...(confirmComposition ? { confirmComposition: true } : {}) }),
  moves: (orderId: number) => httpClient.get<{ items: LdspMove[] }>(apiRoutes.ldspBoard.moves(orderId)),
};
