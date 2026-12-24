import type { ApiError } from '../../common/errors/api-error';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import type { PermissionName } from '../../permissions/permissions';
import type { AttemptDecision, TerminalCommandStatus, WriteIssue } from '../onec-agent/domain/onec-write';

/** The payload of a business command: frozen at approval, always with the ERP key. */
export type WritePayload = { erpKey: string } & Record<string, unknown>;

export interface WriteEntity {
  id: number;
  name: string;
  /** The 1C object the entity is linked to now. */
  ref: string | null;
  /** Why the entity itself may not be written (inactive, an alias …). */
  issues: WriteIssue[];
  /** Merged into another entity: it has no card of its own to decide a write on. */
  merged?: boolean;
  /** Kept with the approval. */
  snapshot: Record<string, unknown>;
}

export interface WriteDuplicates {
  /** 1C already has the object: creation is refused, only «Связать». */
  blocking: unknown[];
  /** Looks alike but is not the same: creation needs the person's confirmation of exactly this list. */
  similar: Array<{ refKey1c: string } & Record<string, unknown>>;
}

export interface WriteLinkInput {
  id: number;
  refKey1c: string;
  code: string | null;
  requestedBy: number;
  intentId: string;
  commandId: string | null;
  requestId: string;
  /** The correlation of the user action that asked for the write. */
  correlationId: string | null;
  /** A person's «Разрешить»: the person is the actor and may replace the current link. */
  actor?: { id: string; username: string; role: string };
  allowReplace?: boolean;
}

export type WriteLinkResult = 'linked' | 'already' | { conflict: string };

/** The texts of a kind for people (no ids in any of them). */
export interface WriteKindTexts {
  alreadyLinked: string;
  inProgress: string;
  alreadyCreated: string;
  mirrorStale: string;
  payloadChanged: string;
  duplicateFound: string;
  similarUnconfirmed: string;
  notEnabled: string;
  agentAmbiguous: string;
  linkedNow: string;
  existsPending: string;
  existsRefused: string;
}

/**
 * One kind of ERP → 1C write (plan 1c-agent 2026-12-23 slice C4): everything `OnecWriteService` must know about the
 * entity. The service owns the intent, the attempts, the evidence rules and every lock of the write tables; a kind owns
 * the entity row, its payload, its duplicates in 1C and its link.
 *
 * Lock order, the same for every kind: the intent row → the advisory key of the 1C object → the entity row.
 */
export interface OnecWriteKind {
  readonly entityType: 'client' | 'film';
  readonly family: string;
  readonly commandType: string;
  /** Rights of the write; read again inside the transaction. */
  readonly permissions: readonly PermissionName[];
  /** Without it the person learns only that a similar 1C object exists, never which one. */
  readonly dataPermission: PermissionName;
  /** 1C sets the duplicate check reads; a personal set also needs a live snapshot. */
  readonly mirrorSets: ReadonlyArray<{ code: string; personal: boolean }>;
  readonly texts: WriteKindTexts;
  /** The refusal of 1C «the object is already there»: until the 1C copy is newer, the same object is not asked for again. */
  readonly existsCode: string;
  /** 1C would meet the same object for both payloads, though they differ in writing (1C ignores the case of names). */
  sameObject(refused: WritePayload, next: WritePayload): boolean;
  /** 409 code of «1C has nothing» for an entity that is linked. */
  readonly linkedCode: string;

  /** The entity; throws 404. `lock` — the row lock every other writer of the link takes too. */
  read(db: DatabaseClient, id: number, lock: boolean): Promise<WriteEntity>;
  payload(db: DatabaseClient, entity: WriteEntity): Promise<{ payload: WritePayload; issues: WriteIssue[] }>;
  duplicates(db: DatabaseClient, entity: WriteEntity, sourceId: number): Promise<WriteDuplicates>;
  decide(status: TerminalCommandStatus, body: string | null, erpKey: string, approvedHash: string): AttemptDecision;
  link(tx: TransactionClient, input: WriteLinkInput): Promise<WriteLinkResult>;
  /** The object may be linked by an ordinary link: in the copy of this source, not a folder, not marked; the row is held. */
  offersRef(tx: DatabaseClient, sourceId: number, ref: string): Promise<boolean>;
  unknownRefError(): ApiError;
  conflictError(conflict: string): ApiError;
  /** Audit facts of the approval (no personal data). */
  approvalFacts(payload: WritePayload): Record<string, unknown>;
  /** After the commit of a person's link. */
  afterLinked(id: number, user: CurrentUser, requestId: string): void;
}

/** Names as 1C compares them: the case and extra spaces do not matter. */
export const sameOnecName = (a: unknown, b: unknown): boolean => {
  const plain = (name: unknown) => String(name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return plain(a) === plain(b);
};

export const ONEC_WRITE_KINDS = Symbol('ONEC_WRITE_KINDS');
