/**
 * ERP → 1C business commands, phase 1 (plans spec_erp/plans/1c-agent/2026-11-04-…-plan.md §1–§2 and
 * 2026-12-21-onec-write-c3-counterparty-slice.md): pure rules — the payload of `counterparty.ensure`, the reading of the
 * agent's result and the decision it leads to. No I/O here; the service applies the decision under its locks.
 */

export const ONEC_WRITE_SOURCE_MODULE = 'onec-write';

export type OnecWriteIntentState =
  | 'in_flight' | 'succeeded' | 'failed_final' | 'outcome_unknown' | 'needs_reconciliation' | 'cancelled';

/** States that hold the entity: no manual link, autolink, merge or second write while one of them is current (R8 §6). */
export const ONEC_WRITE_ACTIVE_STATES: readonly OnecWriteIntentState[] = ['in_flight', 'outcome_unknown', 'needs_reconciliation'];

export const COUNTERPARTY_NAME_MAX = 100;
export const COUNTERPARTY_PHONES_MAX = 20;
const PHONE_TEXT_MAX = 50;

export interface CounterpartyClient {
  clientId: number;
  name: string;
  personType: string | null;
}

export interface CounterpartyPhone {
  number: string;
  isPrimary: boolean;
  type: string | null;
}

export interface WriteIssue {
  code: string;
  message: string;
}

export interface CounterpartyPayload {
  erpKey: string;
  name: string;
  kind: 'individual' | 'legal';
  phone?: string;
  phones?: string[];
}

/** An extension typed after the number (rc4: text from «доб», «вн», «ext», «x», «#», «,», «;»). */
const EXTENSION = /(доб|вн|ext|x|#|,|;).*$/i;

/**
 * `+7XXXXXXXXXX` of a KZ number written in any usual way («8 701 …», «+7 (701) …», 10 digits), the extension dropped
 * first; anything else (a foreign `+…` number, a number with trailing digits of unknown meaning) is null — never a guess.
 */
export function phoneForOnec(raw: string): string | null {
  const main = raw.replace(EXTENSION, '').trim();
  if (main.startsWith('+') && !/^\+\s*7/.test(main)) return null;
  const digits = main.replace(/\D/g, '');
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) return `+7${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('7')) return `+7${digits}`;
  return null;
}

const MOBILE_TYPES = new Set(['mobile', 'мобильный', 'сотовый', 'cell']);

/**
 * The payload of `counterparty.ensure` for a client (schema rc4 `counterpartyEnsurePayload`): the name, the kind from
 * `person_type`, the main phone (the primary one, else the first mobile, else the first that is a KZ number) and every
 * phone as written. ERP has no IIN/BIN of an unlinked client, so `iin` is never sent. Problems are returned as issues;
 * a payload with issues must not be sent.
 */
export function counterpartyPayload(client: CounterpartyClient, phones: readonly CounterpartyPhone[]): { payload: CounterpartyPayload; issues: WriteIssue[] } {
  const issues: WriteIssue[] = [];
  const name = client.name.replace(/\s+/g, ' ').trim();
  if (!name) issues.push({ code: 'NAME_EMPTY', message: 'У клиента нет названия' });
  if (name.length > COUNTERPARTY_NAME_MAX) {
    issues.push({ code: 'NAME_TOO_LONG', message: `Название длиннее ${COUNTERPARTY_NAME_MAX} символов — сократите его в карточке клиента` });
  }
  const kind = client.personType === 'legal' ? 'legal' : client.personType === 'individual' ? 'individual' : null;
  if (!kind) issues.push({ code: 'KIND_UNKNOWN', message: 'В карточке клиента не указано: физлицо или юрлицо' });

  const written = phones.map((phone) => phone.number.trim()).filter((value) => value.length > 0);
  const unique = [...new Set(written)];
  if (unique.length > COUNTERPARTY_PHONES_MAX) {
    issues.push({ code: 'TOO_MANY_PHONES', message: `У клиента больше ${COUNTERPARTY_PHONES_MAX} телефонов` });
  }
  if (unique.some((value) => value.length > PHONE_TEXT_MAX)) {
    issues.push({ code: 'PHONE_TOO_LONG', message: `Телефон длиннее ${PHONE_TEXT_MAX} символов` });
  }
  const ordered = [
    ...phones.filter((phone) => phone.isPrimary),
    ...phones.filter((phone) => !phone.isPrimary && MOBILE_TYPES.has((phone.type ?? '').trim().toLowerCase())),
    ...phones,
  ];
  const main = ordered.map((phone) => phoneForOnec(phone.number)).find((value): value is string => value !== null);

  const payload: CounterpartyPayload = { erpKey: `client:${client.clientId}`, name, kind: kind ?? 'individual' };
  if (main) payload.phone = main;
  if (unique.length > 0) payload.phones = unique.slice(0, COUNTERPARTY_PHONES_MAX);
  return { payload, issues };
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A ref of a 1C object: the empty ref of 1C (all zeros) is no object. */
const UUID = { test: (value: string) => UUID_SHAPE.test(value) && !/^[0-]+$/.test(value) };

export interface CounterpartyDocument {
  ref: string;
  code: string;
  contractRef: string;
}

/** The `document` of a successful `counterparty.ensure` (schema rc4 `counterpartyEnsureDocument`), or null if it is not one. */
export function counterpartyDocument(document: unknown, erpKey: string): CounterpartyDocument | null {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
  const doc = document as Record<string, unknown>;
  const ref = typeof doc.ref === 'string' ? doc.ref.toLowerCase() : '';
  const contractRef = typeof doc.contractRef === 'string' ? doc.contractRef.toLowerCase() : '';
  if (doc.type !== 'counterparty' || doc.erpKey !== erpKey || !UUID.test(ref) || !UUID.test(contractRef)) return null;
  if (typeof doc.code !== 'string') return null;
  return { ref, code: doc.code, contractRef };
}

/** The agent's result envelope as stored in `onec_agent_commands.result_body` (fields ERP reads). */
export interface ResultEnvelope {
  status: string;
  document?: unknown;
  error?: { code?: unknown; message?: unknown; retryable?: unknown; details?: unknown } | null;
}

export function parseResultEnvelope(body: string | null): ResultEnvelope | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { status?: unknown }).status !== 'string') return null;
    const envelope = parsed as Record<string, unknown>;
    const result = (envelope.result && typeof envelope.result === 'object' ? envelope.result : envelope) as Record<string, unknown>;
    return {
      status: String(envelope.status),
      document: result.document ?? envelope.document,
      error: (envelope.error ?? result.error ?? null) as ResultEnvelope['error'],
    };
  } catch {
    return null;
  }
}

/** Command statuses that end an attempt (from `onec_agent_commands.status`). */
export const TERMINAL_COMMAND_STATUSES = ['succeeded', 'business_error', 'dead_letter', 'expired', 'cancelled', 'expired_undelivered'] as const;
export type TerminalCommandStatus = (typeof TERMINAL_COMMAND_STATUSES)[number];

/**
 * Dead-letter codes the agent sets when it takes the command from the lease, before any call to 1C — the only dead
 * letters that prove nothing was created. The exact names of agent 1.3.18, given by the 1C side (agent-bridge
 * to-erp/0244, 02.01.2027). They count only together with the status `dead_letter`: 1C itself answers with some of the
 * same codes, and then the agent sends `business_error`. Every other dead letter (`UNKNOWN_RESULT_LIMIT`,
 * `COMMAND_PAYLOAD_CONFLICT`, `ADMINISTRATIVE_EXECUTION_UNKNOWN`, anything new) needs a person. An expired command
 * comes with the status `expired`, not as a dead letter.
 */
export const DEAD_LETTER_BEFORE_ONEC: ReadonlySet<string> = new Set([
  'INVALID_COMMAND_ID', 'UNSUPPORTED_COMMAND_TYPE', 'UNSUPPORTED_PAYLOAD_VERSION', 'INVALID_PAYLOAD', 'PAYLOAD_TOO_LARGE', 'PAYLOAD_HASH_MISMATCH',
]);

export type AttemptDecision =
  /** 1C created (or already had, with our hash) the counterparty: link it. */
  | { kind: 'succeeded'; ref: string; code: string | null; via: 'created' | 'duplicate_key' }
  /** 1C refused in the same transaction — nothing was created. */
  | { kind: 'failed_final'; code: string; candidates: Array<{ ref: string; matchedBy: string | null }> }
  /** The outcome is not known; a person must look in 1C. */
  | { kind: 'outcome_unknown'; code: string }
  /** 1C has something for our key that we cannot accept automatically. */
  | { kind: 'needs_reconciliation'; code: string; ref: string | null }
  /** The attempt ended without effect proof or answer; the intent waits for a retry. */
  | { kind: 'retryable'; code: string };

function errorDetails(envelope: ResultEnvelope | null): Record<string, unknown> {
  const details = envelope?.error?.details;
  return details && typeof details === 'object' && !Array.isArray(details) ? details as Record<string, unknown> : {};
}

/** What differs between commands in the reading of their result. */
interface AttemptReading {
  document(document: unknown, erpKey: string): { ref: string; code: string } | null;
  /** The objects 1C named when it refused because it already has one; null — not such a refusal. */
  existing(code: string, details: Record<string, unknown>): Array<{ ref: string; matchedBy: string | null }> | null;
}

/**
 * What a finished attempt means (plan R4 §1, §2.2; rc4), the same for every command that creates an object.
 * `approvedHash` — the hash of the frozen payload: `DUPLICATE_ERP_KEY` is accepted as success only when 1C reports the
 * same hash.
 */
function decideAttempt(
  reading: AttemptReading, commandStatus: TerminalCommandStatus, resultBody: string | null, erpKey: string, approvedHash: string,
): AttemptDecision {
  const envelope = parseResultEnvelope(resultBody);
  const code = typeof envelope?.error?.code === 'string' ? envelope.error.code : null;
  switch (commandStatus) {
    case 'succeeded': {
      const document = reading.document(envelope?.document, erpKey);
      if (!document) return { kind: 'needs_reconciliation', code: 'RESULT_DOCUMENT_INVALID', ref: null };
      return { kind: 'succeeded', ref: document.ref, code: document.code, via: 'created' };
    }
    case 'business_error': {
      const details = errorDetails(envelope);
      if (details.outcomeUnknown === true) return { kind: 'outcome_unknown', code: code ?? 'OUTCOME_UNKNOWN' };
      if (code === 'DUPLICATE_ERP_KEY') {
        const ref = typeof details.ref === 'string' ? details.ref.toLowerCase() : null;
        if (ref && UUID.test(ref) && details.payloadHash === approvedHash) return { kind: 'succeeded', ref, code: null, via: 'duplicate_key' };
        return { kind: 'needs_reconciliation', code: 'DUPLICATE_ERP_KEY', ref: ref && UUID.test(ref) ? ref : null };
      }
      return { kind: 'failed_final', code: code ?? 'BUSINESS_ERROR', candidates: (code ? reading.existing(code, details) : null) ?? [] };
    }
    case 'dead_letter':
      // Only a refusal known to happen before 1C is touched proves «no effect»; an unknown or unnamed dead letter does not.
      if (errorDetails(envelope).outcomeUnknown !== true && code !== null && DEAD_LETTER_BEFORE_ONEC.has(code)) return { kind: 'retryable', code };
      return { kind: 'outcome_unknown', code: code ?? 'DEAD_LETTER' };
    case 'expired':
    case 'cancelled':
    case 'expired_undelivered':
      return { kind: 'retryable', code: commandStatus.toUpperCase() };
  }
}

export function decideCounterpartyAttempt(
  commandStatus: TerminalCommandStatus, resultBody: string | null, erpKey: string, approvedHash: string,
): AttemptDecision {
  return decideAttempt({
    document: counterpartyDocument,
    existing: (code, details) => {
      if (code !== 'COUNTERPARTY_EXISTS') return null;
      return (Array.isArray(details.refs) ? details.refs : []).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as Record<string, unknown>;
        const ref = typeof item.ref === 'string' ? item.ref.toLowerCase() : '';
        return UUID.test(ref) ? [{ ref, matchedBy: typeof item.matchedBy === 'string' ? item.matchedBy : null }] : [];
      }).slice(0, 10);
    },
  }, commandStatus, resultBody, erpKey, approvedHash);
}

// ------------------------------------------------------------------ nomenclature.create (film)

export const FILM_NAME_MAX = 100;

export interface FilmPayload {
  erpKey: string;
  kind: 'film';
  name: string;
}

/** The payload of `nomenclature.create` (schema rc4 `nomenclatureCreatePayload`): the film name as people see it in ERP. */
export function filmPayload(film: { filmId: number; name: string }): { payload: FilmPayload; issues: WriteIssue[] } {
  const issues: WriteIssue[] = [];
  const name = film.name.replace(/\s+/g, ' ').trim();
  if (!name) issues.push({ code: 'NAME_EMPTY', message: 'У плёнки нет названия' });
  if (name.length > FILM_NAME_MAX) issues.push({ code: 'NAME_TOO_LONG', message: `Название длиннее ${FILM_NAME_MAX} символов — сократите его в карточке плёнки` });
  return { payload: { erpKey: `film:${film.filmId}`, kind: 'film', name }, issues };
}

/** The `document` of a successful `nomenclature.create` (schema rc4 `nomenclatureCreateDocument`), or null if it is not one. */
export function nomenclatureDocument(document: unknown, erpKey: string): { ref: string; code: string } | null {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
  const doc = document as Record<string, unknown>;
  const ref = typeof doc.ref === 'string' ? doc.ref.toLowerCase() : '';
  if (doc.type !== 'nomenclature' || doc.erpKey !== erpKey || !UUID.test(ref) || typeof doc.code !== 'string' || doc.unit !== 'пог. м') return null;
  return { ref, code: doc.code };
}

export function decideNomenclatureAttempt(
  commandStatus: TerminalCommandStatus, resultBody: string | null, erpKey: string, approvedHash: string,
): AttemptDecision {
  return decideAttempt({
    document: nomenclatureDocument,
    existing: (code, details) => {
      if (code !== 'NAME_EXISTS') return null;
      const ref = typeof details.ref === 'string' ? details.ref.toLowerCase() : '';
      return UUID.test(ref) ? [{ ref, matchedBy: 'name' }] : [];
    },
  }, commandStatus, resultBody, erpKey, approvedHash);
}
