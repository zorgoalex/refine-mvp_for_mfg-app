import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import { unauthorized, type Principal } from './corel.access';

type Cancellation = { id: string; sessionId: string; auditId: string; requestId: string; audit?: Promise<void> };
type Pair = {
  trace: string; until: number; code: string; approving?: boolean;
  approval?: { actor: Principal; shift: boolean }; cancellation?: Cancellation; exchanging?: boolean;
};
const conflict = () => new ApiError(409, 'COREL_CODE', 'Запросите новый код');
const shortSessionMs = 30 * 60 * 1000;
const shiftSessionMs = 24 * 60 * 60 * 1000;
export type Session = {
  trace: string; until: number; actor: Principal; active: boolean;
  revoking?: Promise<void>; revoked?: boolean; revocationReason?: 'parent_inactive' | 'browser_replaced';
  revocationAuditId?: string; revocationRequestId?: string;
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const credential = () => randomBytes(32).toString('hex');
const capacity = () => new ApiError(429, 'COREL_CAPACITY', 'Повторите позже');

export function credentialKey(header: string | undefined, scheme: 'Corel' | 'CorelPair') {
  const match = /^(CorelPair|Corel) ([0-9a-f]{64})$/.exec(header ?? '');
  if (!match || match[1] !== scheme) throw unauthorized();
  return digest(match[2]);
}

// Single backend process only. Reserve before awaiting the audit, publish after success.
export class CorelSessions {
  private readonly pairs = new Map<string, Pair>();
  private readonly sessions = new Map<string, Session>();
  private readonly replaced = new Map<string, { next: string; until: number }>();
  private blockNewApprovalsUntil = 0;

  // The old tab may still have a valid bearer. Do not let it reclaim access
  // after a login replaced its browser cookie. Keep this local to Corel.
  replaceParent(parent: string, next: string, ttlMs: number, revoke: (key: string) => Promise<void>) {
    this.expire();
    const now = Date.now();
    // Login responses can finish in either order with the same incoming cookie.
    // Follow every replacement before publishing the next one. All operations
    // through access cut-off are synchronous. New IDs are unique per ERP login.
    for (const [id, link] of this.replaced) if (link.until <= now) this.replaced.delete(id);
    if (this.replaced.has(next)) return;
    let link = this.replaced.get(parent);
    while (link) {
      parent = link.next;
      link = this.replaced.get(parent);
    }
    if (parent === next) return;
    if (this.replaced.size < 16384) this.replaced.set(parent, { next, until: now + ttlMs });
    else this.blockNewApprovalsUntil = now + ttlMs;
    for (const [key, pair] of this.pairs) {
      if (pair.approval?.actor.sessionId === parent) this.pairs.delete(key);
    }
    // Drop unpublished reservations. For active sessions revoke() marks
    // access closed synchronously before it starts the retryable audit.
    const writes: Promise<void>[] = [];
    for (const [key, session] of this.sessions) {
      if (session.actor.sessionId !== parent) continue;
      if (session.active || session.revoked) writes.push(revoke(key));
      else this.sessions.delete(key);
    }
    return Promise.allSettled(writes);
  }

  private assertCurrent(actor: Principal) {
    const now = Date.now();
    if ((this.replaced.get(actor.sessionId)?.until ?? 0) > now) throw unauthorized();
    if (this.blockNewApprovalsUntil > now) throw capacity();
  }

  private expire() {
    const now = Date.now();
    for (const [k, p] of this.pairs) if (p.until <= now) this.pairs.delete(k);
    for (const [k, s] of this.sessions) if (s.until <= now) this.sessions.delete(k);
  }

  async start(log: (trace: string) => Promise<void>) {
    this.expire();
    if (this.pairs.size >= 256) throw capacity();
    const secret = credential();
    const k = digest(secret);
    const code = randomBytes(5).toString('hex').toUpperCase();
    const pair = { trace: randomUUID(), until: Date.now() + 120000, code: digest(code) };
    if ([...this.pairs.values()].some(p => p.code === pair.code)) throw capacity();
    this.pairs.set(k, pair);
    try {
      await log(pair.trace);
      if (Date.now() >= pair.until) throw unauthorized();
      return { secret, code };
    } catch (error) {
      this.pairs.delete(k);
      throw error;
    }
  }

  private find(code: string) {
    this.expire();
    const hash = digest(code);
    return [...this.pairs.entries()].find(([, p]) => p.code === hash);
  }

  traceFor(code: string) {
    return this.find(code)?.[1].trace;
  }

  retryingCancel(code: string, actor: Principal) {
    const mark = this.find(code)?.[1].cancellation;
    return mark?.id === actor.id && mark.sessionId === actor.sessionId;
  }

  private findPending(code: string) {
    const entry = this.find(code);
    if (!entry || entry[1].approving || entry[1].approval) throw conflict();
    return { key: entry[0], pair: entry[1] };
  }

  async cancel(code: string, actor: Principal, verify: (trace: string, auditId: string, requestId: string) => Promise<void>,
    requestId: string = randomUUID()) {
    const { pair } = this.findPending(code);
    if (!pair.cancellation) this.assertCurrent(actor);
    // Deny immediately. Keep the original trace and a successful result for
    // identical retries only, bounded by the pair's original TTL and map limit.
    const mark: Cancellation = pair.cancellation ??= { id: actor.id, sessionId: actor.sessionId, auditId: randomUUID(), requestId };
    if (mark.id !== actor.id || mark.sessionId !== actor.sessionId) throw conflict();
    mark.audit ??= verify(pair.trace, mark.auditId, mark.requestId).catch(error => {
      delete mark.audit;
      throw error;
    });
    await mark.audit;
    return { approved: false };
  }

  async approve(code: string, actor: Principal, verify: (trace: string) => Promise<void>, shift = false) {
    this.assertCurrent(actor);
    const { key, pair } = this.findPending(code);
    if (pair.cancellation) throw conflict();
    pair.approving = true;
    try {
      await verify(pair.trace);
      this.assertCurrent(actor);
      if (pair.until <= Date.now()) throw unauthorized();
      pair.approval = { actor, shift };
    } catch (error) {
      this.pairs.delete(key);
      throw error;
    }
    return { approved: true };
  }

  async exchange(k: string, verify: (session: Session) => Promise<void>,
    recheck?: (key: string, session: Session) => Promise<void>, onPair?: (trace: string) => void) {
    this.expire();
    const pair = this.pairs.get(k);
    if (pair) onPair?.(pair.trace);
    if (!pair || pair.cancellation || pair.exchanging) throw unauthorized();
    if (!pair.approval) throw new ApiError(409, 'COREL_PENDING', 'Ожидается подтверждение');
    const { actor, shift } = pair.approval;
    // Pending revocation audits remain globally bounded, but never consume a user's active slots.
    const slots = () => [...this.sessions.entries()].filter(([, s]) => !s.revoked && s.actor.id === actor.id);
    const occupied = slots();
    // A failed audit releases the access slot but leaves a retryable record.
    // Drain these for the same employee even when the quota is no longer full.
    const pending = [...this.sessions.entries()].filter(([, s]) => s.revoked && s.actor.id === actor.id);
    if (recheck && (occupied.length >= 4 || pending.length)) {
      pair.exchanging = true;
      try {
        for (const [key, session] of pending) await recheck(key, session);
        if (occupied.length >= 4) {
          for (const [key, session] of occupied) {
            if (session.active) await recheck(key, session);
          }
        }
      } finally {
        delete pair.exchanging;
      }
      this.expire();
      if (this.pairs.get(k) !== pair) throw unauthorized();
    }
    // Other exchanges may have reserved a slot while checking the parents.
    // No yield between the final count and the reservation.
    if (this.sessions.size >= 256 || slots().length >= 4) throw capacity();
    this.pairs.delete(k);
    const token = credential();
    const key = digest(token);
    const until = Date.now() + (shift ? shiftSessionMs : shortSessionMs);
    const session = { trace: pair.trace, actor, until, active: false };
    this.sessions.set(key, session);
    try {
      await verify(session);
      if (this.sessions.get(key) !== session || pair.until <= Date.now()) throw unauthorized();
      session.active = true;
      return { token };
    } catch (error) {
      this.sessions.delete(key);
      throw error;
    }
  }

  require(k: string) {
    this.expire();
    const s = this.sessions.get(k);
    if (!s?.active) throw unauthorized();
    return s;
  }

  // Access ends synchronously. Keep the bounded entry until the audit succeeds or TTL expires.
  async revoke(k: string, log: (session: Session) => Promise<void>, reason?: Session['revocationReason'],
    requestId: string = randomUUID()) {
    this.expire();
    const s = this.sessions.get(k);
    if (!s || (!s.active && !s.revoked)) return;
    if (s.revoking) return s.revoking;
    if (!s.revoked) s.revocationReason = reason;
    s.active = false;
    s.revoked = true;
    s.revocationAuditId ??= randomUUID();
    s.revocationRequestId ??= requestId;
    s.revoking = log(s).then(() => { this.sessions.delete(k); })
      .finally(() => { delete s.revoking; });
    return s.revoking;
  }
}
