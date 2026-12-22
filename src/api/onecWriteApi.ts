import { backendApiPath } from './apiRoutes';
import { httpClient } from './httpClient';

/** ERP → 1C writes (backend /clients/:id/onec-write/counterparty and /onec-write/intents/:id). */

export type OnecWriteState = 'in_flight' | 'succeeded' | 'failed_final' | 'outcome_unknown' | 'needs_reconciliation' | 'cancelled';

export interface OnecWriteCandidate {
  refKey1c: string;
  name: string;
  code: string | null;
  matchedBy: string[];
  /** Another ERP client already linked to this counterparty. */
  linkedClientName: string | null;
}

export interface OnecWriteIntent {
  /** Key of the actions only; never shown. */
  intentId: string;
  commandType: string;
  state: OnecWriteState;
  resultCode: string | null;
  counterpartyCode: string | null;
  candidates: Array<{ ref: string; matchedBy: string | null }>;
  approvedAt: string;
  updatedAt: string;
  attemptNo: number;
  attemptStatus: 'queued' | 'finished' | null;
  attemptResult: string | null;
  attemptCode: string | null;
  canRetry: boolean;
  canResolve: boolean;
  canCancel: boolean;
  /** Grows with every new answer of 1C: a decision names the one it was made on. */
  evidenceSeq: number;
}

export interface OnecWriteCounterpartyPreview {
  payload: { erpKey: string; name: string; kind: 'individual' | 'legal'; phone?: string; phones?: string[] };
  payloadHash: string | null;
  issues: Array<{ code: string; message: string }>;
  /** Which 1C set is not fresh enough to look for duplicates, or null. */
  stale: string | null;
  candidates: OnecWriteCandidate[];
  /** 1C has a similar counterparty; `candidates` stays empty for a reader without the right to see 1C data. */
  duplicateFound: boolean;
  ready: boolean;
}

export interface OnecWriteCounterpartyState {
  clientId: number;
  clientName: string;
  linked: boolean;
  intent: OnecWriteIntent | null;
  preview: OnecWriteCounterpartyPreview | null;
}

const keyHeaders = (key: string) => ({ headers: { 'Idempotency-Key': key } });

export const onecWriteApi = {
  counterpartyState: (clientId: number) =>
    httpClient.get<OnecWriteCounterpartyState>(backendApiPath(`/clients/${clientId}/onec-write/counterparty`)),
  createCounterparty: (clientId: number, expectedPayloadHash: string, idempotencyKey: string) =>
    httpClient.post<{ intent: OnecWriteIntent; created: boolean }>(backendApiPath(`/clients/${clientId}/onec-write/counterparty`), { expectedPayloadHash }, keyHeaders(idempotencyKey)),
  retry: (intentId: string, expectedAttemptNo: number) =>
    httpClient.post<{ intent: OnecWriteIntent }>(backendApiPath(`/onec-write/intents/${intentId}/retry`), { expectedAttemptNo }),
  resolve: (intentId: string, body: { expectedState: 'needs_reconciliation' | 'outcome_unknown' | 'in_flight'; expectedAttemptNo: number; expectedEvidenceSeq: number }
    & ({ action: 'link'; refKey1c: string } | { action: 'absent' } | { action: 'cancel' })) =>
    httpClient.post<{ intent: OnecWriteIntent }>(backendApiPath(`/onec-write/intents/${intentId}/resolve`), body),
};
