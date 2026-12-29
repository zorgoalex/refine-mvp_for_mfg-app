import { backendApiPath } from './apiRoutes';
import { httpClient } from './httpClient';

/** ERP → 1C writes (backend /clients/:id/onec-write/counterparty, /films/:id/onec-write/nomenclature, /onec-write/intents/:id). */

export type OnecWriteEntityType = 'client' | 'film';

export type OnecWriteState = 'in_flight' | 'succeeded' | 'failed_final' | 'outcome_unknown' | 'needs_reconciliation' | 'cancelled';

export interface OnecWriteCandidate {
  refKey1c: string;
  name: string;
  code: string | null;
  matchedBy?: string[];
  /** The ERP client or film already linked to this 1C object (its name). */
  linkedClientName?: string | null;
  linkedFilmName?: string | null;
}

export interface OnecWriteIntent {
  /** Key of the actions only; never shown. */
  intentId: string;
  commandType: string;
  state: OnecWriteState;
  resultCode: string | null;
  /** The code 1C gave to the created object. */
  objectCode: string | null;
  candidates: Array<{ ref: string; matchedBy: string | null }>;
  approvedAt: string;
  updatedAt: string;
  attemptNo: number;
  attemptStatus: 'queued' | 'finished' | null;
  attemptResult: string | null;
  attemptCode: string | null;
  canRetry: boolean;
  /** 1C answered that the object is already there: no retry, a new write checks again. Absent in an older backend. */
  existsRefused?: boolean;
  canResolve: boolean;
  canCancel: boolean;
  /** Grows with every new answer of 1C: a decision names the one it was made on. */
  evidenceSeq: number;
}

export interface OnecWritePreview {
  payload: { erpKey: string; name: string; kind: 'individual' | 'legal' | 'film'; phone?: string; phones?: string[] };
  payloadHash: string | null;
  issues: Array<{ code: string; message: string }>;
  /** Which 1C set is not fresh enough to look for duplicates, or null. */
  stale: string | null;
  candidates: OnecWriteCandidate[];
  /** 1C has a similar counterparty; `candidates` stays empty for a reader without the right to see 1C data. */
  duplicateFound: boolean;
  /** Alike but not the same: the creation sends `similarHash` back as «none of these is it». */
  similar: OnecWriteCandidate[];
  similarHash: string | null;
  ready: boolean;
}

export interface OnecWriteEntityState {
  entityType: OnecWriteEntityType;
  entityId: number;
  entityName: string;
  linked: boolean;
  intent: OnecWriteIntent | null;
  preview: OnecWritePreview | null;
}

const keyHeaders = (key: string) => ({ headers: { 'Idempotency-Key': key } });

const entityPath = (type: OnecWriteEntityType, id: number) =>
  backendApiPath(type === 'client' ? `/clients/${id}/onec-write/counterparty` : `/films/${id}/onec-write/nomenclature`);

/**
 * The frontend is released apart from the backend: the previous one (slice C3) names the code of the object
 * `counterpartyCode` and knows no similar objects.
 */
type WireIntent = Omit<OnecWriteIntent, 'objectCode'> & { objectCode?: string | null; counterpartyCode?: string | null };
type WirePreview = Omit<OnecWritePreview, 'similar' | 'similarHash'> & Partial<Pick<OnecWritePreview, 'similar' | 'similarHash'>>;
type WireState = Omit<OnecWriteEntityState, 'intent' | 'preview'> & { intent: WireIntent | null; preview: WirePreview | null };
const readIntent = (intent: WireIntent): OnecWriteIntent => ({ ...intent, objectCode: intent.objectCode ?? intent.counterpartyCode ?? null });
export const readOnecWriteState = (state: WireState): OnecWriteEntityState => ({
  ...state,
  intent: state.intent ? readIntent(state.intent) : null,
  preview: state.preview ? { ...state.preview, similar: state.preview.similar ?? [], similarHash: state.preview.similarHash ?? null } : null,
});

export const onecWriteApi = {
  state: (type: OnecWriteEntityType, id: number) => httpClient.get<WireState>(entityPath(type, id)).then(readOnecWriteState),
  create: (type: OnecWriteEntityType, id: number, body: { expectedPayloadHash: string; confirmedSimilarHash?: string }, idempotencyKey: string) =>
    httpClient.post<{ intent: OnecWriteIntent; created: boolean }>(entityPath(type, id), body, keyHeaders(idempotencyKey)),
  retry: (intentId: string, expectedAttemptNo: number) =>
    httpClient.post<{ intent: OnecWriteIntent }>(backendApiPath(`/onec-write/intents/${intentId}/retry`), { expectedAttemptNo }),
  resolve: (intentId: string, body: { expectedState: 'needs_reconciliation' | 'outcome_unknown' | 'in_flight'; expectedAttemptNo: number; expectedEvidenceSeq: number }
    & ({ action: 'link'; refKey1c: string; replaceLink?: true } | { action: 'keep' } | { action: 'absent' } | { action: 'cancel' })) =>
    httpClient.post<{ intent: OnecWriteIntent }>(backendApiPath(`/onec-write/intents/${intentId}/resolve`), body),
  /** 1C nomenclature a film may be linked to, by name or code. */
  filmNomenclature: (search: string) =>
    httpClient.get<{ items: OnecWriteCandidate[] }>(backendApiPath(`/film-nomenclature?search=${encodeURIComponent(search)}`)),
  /** The 1C nomenclature a linked film is linked to: name and code only. */
  filmLinkedNomenclature: (filmId: number) =>
    httpClient.get<{ item: { name: string; code: string | null } | null }>(backendApiPath(`/films/${filmId}/onec-nomenclature`)),
  linkFilm: (filmId: number, body: { refKey1c: string; expectedRefKey1c: string | null }, idempotencyKey: string) =>
    httpClient.put<{ filmId: number; refKey1c: string }>(backendApiPath(`/films/${filmId}/onec-nomenclature`), body, keyHeaders(idempotencyKey)),
};
