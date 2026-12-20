import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { ApiError } from '../../common/errors/api-error';
import { unauthorized, type Principal } from './corel.access';

type Pair = { trace: string; until: number; code: string; approving?: boolean; actor?: Principal };
export type Session = { trace: string; until: number; actor: Principal; active: boolean; revoking?: Promise<void>; revoked?: boolean };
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

  async approve(code: string, actor: Principal, verify: (trace: string) => Promise<void>) {
    this.expire();
    const hash = digest(code);
    const entry = [...this.pairs.entries()].find(([, p]) => p.code === hash);
    const pair = entry?.[1];
    if (!entry || !pair || pair.approving || pair.actor) throw new ApiError(409, 'COREL_CODE', 'Запросите новый код');
    pair.approving = true;
    try {
      await verify(pair.trace);
      if (pair.until <= Date.now()) throw unauthorized();
      pair.actor = actor;
    } catch (error) {
      this.pairs.delete(entry[0]);
      throw error;
    }
    return { approved: true };
  }

  async exchange(k: string, verify: (session: Session) => Promise<void>) {
    this.expire();
    const pair = this.pairs.get(k);
    if (!pair) throw unauthorized();
    if (!pair.actor) throw new ApiError(409, 'COREL_PENDING', 'Ожидается подтверждение');
    const actor = pair.actor;
    // Pending revocation audits remain globally bounded, but never consume a user's active slots.
    if (this.sessions.size >= 256 || [...this.sessions.values()].filter(s => !s.revoked && s.actor.id === actor.id).length >= 4) {
      throw capacity();
    }
    this.pairs.delete(k);
    const token = credential();
    const key = digest(token);
    const session = { trace: pair.trace, actor, until: Date.now() + 1800000, active: false };
    this.sessions.set(key, session);
    try {
      await verify(session);
      if (pair.until <= Date.now()) throw unauthorized();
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
  async revoke(k: string, log: (session: Session) => Promise<void>) {
    this.expire();
    const s = this.sessions.get(k);
    if (!s || (!s.active && !s.revoked)) return;
    if (s.revoking) return s.revoking;
    s.active = false;
    s.revoked = true;
    s.revoking = log(s).then(() => { this.sessions.delete(k); })
      .finally(() => { delete s.revoking; });
    return s.revoking;
  }
}
