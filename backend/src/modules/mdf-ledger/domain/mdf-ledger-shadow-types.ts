// Snapshot of the live ERP state and of the facts since the previous run, as the shadow reconstructor sees them. Loaded by the adapter in ONE read-only REPEATABLE READ transaction; times are SERVER times.
import type { MdfLedgerCardColumn } from './mdf-ledger-columns';
import type { MdfCardKind } from './mdf-ledger-types';

/** A live detail of an order (`order_details` joined to a live production order). */
export interface ShadowDetail {
  detailId: number;
  orderId: number;
  /** The owner order is open (not issued / finished / deleted). */
  orderOpen: boolean;
  quantity: number;
  /** Rank of the current production stage (`production_statuses.sort_order`), null when unknown. */
  stageRank: number | null;
  /** Source of the latest transition of the detail into «Закатан»: a manual / production action, an automation
   * cascade of an order status change, or unknown (no audit). Null when the detail is below «Закатан». */
  laminatedBy: 'manual' | 'cascade' | 'unknown' | null;
  /** Compatibility fingerprint: size, sheet type, MDF class, effective thickness, milling. */
  fingerprint: string;
  /** The live detail is MDF (classifyMdfDetail): only MDF details are demand of the ledger. */
  mdf: boolean;
  /** Rework rounds the detail belongs to (`order_production_round_details` × `order_production_rounds`). */
  rounds: ReadonlyArray<{ roundId: number; addedAt: string; closedAt: string | null; closeReason: string | null }>;
}

export interface ShadowCardItem {
  detailId: number;
  quantity: number;
}

/** A CNC file card (`cnc_telegram_packets`), only when it is a card of the MDF board. */
export interface ShadowPacket {
  packetId: string;
  sourceVersion: number;
  createdAt: string;
  rework: boolean;
  /** Current composition: matched live MDF details, quantities summed per detail. */
  items: readonly ShadowCardItem[];
  /** Items that did not resolve to a live detail (card-level `unresolved_composition`). */
  unresolvedCount: number;
  /** Orders named by a verified «весь заказ» marker of the current version. */
  wholeOrderIds: readonly number[];
  completed: boolean;
  /** The return barrier (`mdf_completion_returned`). */
  returned: boolean;
  /** Composition of every ingested version the evidence keeps (a version without matched items included): version →
   * items, and its server time. */
  versions: ReadonlyArray<{ sourceVersion: number; at: string; items: readonly ShadowCardItem[] }>;
}

/** A Bazis cut set (`bazis_cut_sets`), MDF rows with `cut_enabled`. A position switched off («не кроить») is not in
 * `items`; the set itself stays, also with every position off. */
export interface ShadowBazisSet {
  setId: string;
  createdAt: string;
  items: readonly ShadowCardItem[];
  /** Positions switched off: the legacy board still counts them (comparison only). */
  disabledDetailIds: readonly number[];
  unresolvedCount: number;
}

/** A selected bath (`selectMdfBath`): identity = decimal `cut_result_id`. */
export interface ShadowBath {
  bathId: string;
  createdAt: string;
  complete: boolean;
  items: ReadonlyArray<{ detailId: number; orderId: number; quantity: number }>;
  /** Ready on the legacy board (same snapshot): the stage rule of lamination applies only to a ready bath. */
  legacyReady?: boolean;
}

export interface ShadowManualMove {
  /** Ledger card kind and id (bath ids already without the legacy `cut-result:` prefix). */
  cardKind: MdfCardKind;
  cardId: string;
  target: MdfLedgerCardColumn;
  at: string;
}

/** Facts since the previous run (from journals), in server-time order. */
export type ShadowFact =
  | { kind: 'signal_applied'; factId: string; packetId: string; registeredAt: string; at: string }
  | { kind: 'ingest'; factId: string; packetId: string; sourceVersion: number; completed: boolean; at: string }
  | { kind: 'manual_move'; factId: string; cardKind: ShadowManualMove['cardKind']; cardId: string; target: string; at: string }
  | { kind: 'manual_move_deleted'; factId: string; cardKind: ShadowManualMove['cardKind']; cardId: string; at: string }
  | { kind: 'production_return'; factId: string; cardKind: ShadowManualMove['cardKind']; cardId: string; target: string; at: string }
  /** A position of a Bazis set edited. `incompatible` — the detail became another piece; `quantityChanged` — its count in the set. */
  | { kind: 'bazis_detail_updated'; factId: string; setId: string; detailId: number; incompatible: boolean; quantityChanged: boolean; at: string }
  /** Rows added to / removed from a Bazis set (its composition changed). */
  | { kind: 'bazis_composition_changed'; factId: string; setId: string; at: string; removedDetailIds?: readonly number[] };

export interface ShadowSnapshot {
  snapshotAt: string;
  details: ReadonlyMap<number, ShadowDetail>;
  packets: readonly ShadowPacket[];
  bazisSets: readonly ShadowBazisSet[];
  baths: readonly ShadowBath[];
  manualMoves: readonly ShadowManualMove[];
  facts: readonly ShadowFact[];
  /** Ranks of the stage thresholds: packed, laminated, issued. */
  thresholds: { packed: number | null; laminated: number | null; issued: number | null };
}

/** One proven increment of a position: the absolute quantity a confirmation asserted, its fact, the moment that decides
 * its round (a 👍: its registration), and its source (a manual move can be withdrawn independently). */
export interface ShadowStep { qty: number; factId: string; at: string; source: 'auto' | 'manual' }
/** Proven confirmed quantity of a position = the largest step; the steps keep the history (round of each increment). */
export interface ShadowConfirmation { qty: number; factId: string; at: string; steps: ShadowStep[] }

/** What the reconstructor remembers per source between runs (`mdf_ledger_shadow_source_state`). */
export interface ShadowSourceState {
  /** Confirmed quantity per detail of the card and the facts that proved it. */
  confirmed: Record<string, ShadowConfirmation>;
  /** Packet: last seen completion and version. */
  completed?: boolean;
  sourceVersion?: number;
  /** Packet: «весь заказ» declaration fixed at its confirmation (detail → quantity) and whether its marker timing could
   * not be verified. */
  wholeOrder?: Record<string, number>;
  wholeOrderUnprovable?: boolean;
  /** Detail: fingerprint at the last confirmation, and the run that saw it change last. */
  fingerprint?: string;
  changedAt?: string;
  /** True when the quantity could not be bound to a proven composition: not comparable supply. */
  unprovable?: boolean;
  /** Facts already applied to this card, id → server time. Kept for good: a replay of the journal must not apply one
   * twice. */
  appliedFacts?: Record<string, string>;
  /** The ledger column of the last run: where the card freezes if a rework round holds it next. */
  column?: MdfLedgerCardColumn;
  /** Held since before the reconstructor knew the card's column: not comparable until the hold ends. */
  heldColumnUnknown?: true;
  /** The live manual move the card state came from and the card composition at that move: the same move over a changed
   * composition has expired. */
  manual?: { at: string; composition: string };
  /** The last run did not find the card: its journal facts since then are still to be read. */
  absent?: true;
}
