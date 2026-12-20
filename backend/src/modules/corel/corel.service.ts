import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/errors/api-error';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { CorelAccess, unauthorized, type Principal } from './corel.access';
import { clientIp } from './corel.ingress';
import { key, maxBytes, operations, pageSize, project, rowLimit, scopeParams,
  searchInput, tooLarge, unavailable, type Operation } from './corel.queries';
import { CorelReader, CorelReaderError } from './corel.reader';
import { CorelSessions, credentialKey } from './corel.sessions';

type Action = 'pair' | 'approve' | 'exchange' | 'logout' | 'search' | 'details';
type Context = { trace: string; requestId: string; actor?: Principal; orderId?: string };
const approval = z.strictObject({ code: z.string().regex(/^[A-F0-9]{10}$/), expect: key });
const invalid = () => new ApiError(422, 'COREL_INPUT', 'Проверьте параметры запроса');

@Injectable()
export class CorelService implements OnModuleInit {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
    @Inject(CorelReader) private readonly reader: CorelReader,
    @Inject(CorelAccess) private readonly access: CorelAccess,
    @Inject(CorelSessions) private readonly sessions: CorelSessions,
    @Inject(RateLimitService) private readonly rates: RateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DatabaseService) private readonly db: DatabaseService,
  ) {}

  onModuleInit() {
    if (this.config.get('BACKEND_ENABLE_COREL', { infer: true })) {
      for (const id of Object.keys(operations) as Operation[]) this.reader.register(id, operations[id]);
    }
  }

  private limit(route: string, maxRequests: number, subject: { ipAddress?: string; userId?: string } = {}) {
    return this.rates.assertAllowed({
      rule: { feature: 'corel.' + route, maxRequests, windowMs: 60000 },
      subject: { route, ...subject },
    });
  }

  private async record(ctx: Context, event: string, metadata: Record<string, unknown> = {},
    transition?: [string, string]) {
    try {
      const id = await this.audit.record(this.db, {
        event: 'corel.' + event, entityType: 'corel_connection', entityId: ctx.trace,
        actorUserId: ctx.actor?.id, actorUsername: ctx.actor?.username, actorRole: ctx.actor?.role,
        requestId: ctx.requestId, source: 'corel',
        relatedOrderId: ctx.orderId ?? null,
        metadata: { orderKey: ctx.orderId, ...metadata },
        ...(transition && { before: { state: transition[0] }, after: { state: transition[1] } }),
      });
      if (!id) throw unavailable();
    } catch { throw unavailable(); }
  }

  async handle(action: Action, req: Request & RequestWithCurrentUser, res: Response) {
    if (!this.config.get('BACKEND_ENABLE_COREL', { infer: true })) throw new ApiError(404, 'NOT_FOUND', 'Недоступно');
    const ctx: Context = { trace: randomUUID(), requestId: req.requestId || randomUUID() };
    const ipAddress = clientIp(req, this.config.get('TRUST_PROXY', { infer: true }));
    const auth = req.headers.authorization;
    let auditDenial = false;
    let requestedOrder: string | undefined;
    try {
      if (action !== 'logout' && (!this.reader.ready || !this.access.pilotConfigured)) {
        await this.limit('disabled', 20, { ipAddress });
        await this.limit('disabled.global', 100);
        auditDenial = true;
        res.set('Retry-After', '300');
        throw unavailable();
      }
      if (action === 'logout') {
        await this.limit('logout', 120, { ipAddress });
        await this.limit('logout.global', 360);
        await this.sessions.revoke(credentialKey(auth, 'Corel'), async session => {
          ctx.trace = session.trace;
          ctx.actor = session.actor;
          await this.record(ctx, 'session.revoked', {}, ['active', 'revoked']);
        });
        return { revoked: true };
      }
      if (action === 'pair' || action === 'exchange') {
        await this.limit(action, action === 'pair' ? 20 : 60, { ipAddress });
        await this.limit(action + '.global', action === 'pair' ? 100 : 180);
        auditDenial = true;
        if (action === 'pair') {
          if (auth) throw invalid();
          return await this.sessions.start(async trace => {
            ctx.trace = trace;
            await this.record(ctx, 'pair.started', {}, ['absent', 'pending']);
          });
        }
        return await this.sessions.exchange(credentialKey(auth, 'CorelPair'), async s => {
          ctx.trace = s.trace;
          ctx.actor = s.actor;
          const current = await this.access.check(s.actor);
          s.actor.username = current.username;
          s.actor.role = current.role;
          await this.record(ctx, 'pair.exchange_requested', {}, ['approved', 'exchanging']);
          await this.access.check(s.actor);
        });
      }
      if (action === 'approve') {
        await this.limit('approve.global', 120);
        const user = req.user;
        if (!user?.sessionId || !req.accessTokenExpiresAt || req.accessTokenExpiresAt.getTime() <= Date.now()) {
          throw unauthorized();
        }
        await this.limit('approve', 8, { userId: user.id });
        auditDenial = true;
        const actor = ctx.actor = { id: user.id, sessionId: user.sessionId, username: user.username, role: user.role };
        const input = approval.safeParse(req.body);
        if (!input.success || input.data.expect !== user.id) throw invalid();
        const current = await this.access.check(actor);
        if (user.permissionsVersion !== current.permissionsVersion) throw unauthorized();
        return await this.sessions.approve(input.data.code, actor, async trace => {
          ctx.trace = trace;
          await this.record(ctx, 'pair.approval_requested', {}, ['pending', 'approving']);
          const latest = await this.access.check(actor);
          if (user.permissionsVersion !== latest.permissionsVersion ||
            !req.accessTokenExpiresAt || req.accessTokenExpiresAt.getTime() <= Date.now()) throw unauthorized();
        });
      }

      await this.limit('read.ip', 600, { ipAddress });
      await this.limit('read.global', 1200);
      auditDenial = true;
      const sessionKey = credentialKey(auth, 'Corel');
      const session = this.sessions.require(sessionKey);
      ctx.actor = session.actor;
      ctx.trace = session.trace;
      await this.limit('read', 90, { userId: session.actor.id });
      const parsed = searchInput.safeParse(action === 'details' ? {} : req.query);
      if (!parsed.success) throw invalid();
      const id = action === 'details' ? key.safeParse(req.params.key) : undefined;
      if (id && (!id.success || Object.keys(req.query).length)) throw invalid();
      const orderId = id?.data;
      requestedOrder = orderId;
      const checkAccess = async (ids: string[]) => {
        try {
          return await this.access.check(session.actor, ids, !!orderId);
        } catch (error) {
          if (error instanceof ApiError && error.statusCode === 401) {
            await this.sessions.revoke(sessionKey, () =>
              this.record(ctx, 'session.revoked', { reason: 'parent_inactive' }, ['active', 'revoked']));
          }
          throw error;
        }
      };
      const user = await checkAccess(orderId ? [orderId] : []);
      ctx.actor = { ...session.actor, username: user.username, role: user.role };
      ctx.orderId = orderId;
      const params = [...scopeParams(user), ...(orderId ? [orderId] : [parsed.data.before || null, parsed.data.search])];
      const abort = new AbortController();
      const cancel = () => abort.abort();
      res.once('close', cancel);
      try {
        if (res.destroyed || req.aborted) throw unavailable();
        this.sessions.require(sessionKey);
        const { ids, body } = await this.read(ctx, params, abort.signal);
        await checkAccess(ids);
        await this.record(ctx, 'read.authorized', { action, rows: body.items.length });
        await checkAccess(ids);
        this.sessions.require(sessionKey);
        if (abort.signal.aborted || res.destroyed) throw unavailable();
        return body;
      } finally {
        res.off('close', cancel);
      }
    } catch (error) {
      const safe = error instanceof ApiError ? error : unavailable();
      if (safe instanceof CorelReaderError && safe.retryAfterSeconds) res.set('Retry-After', String(safe.retryAfterSeconds));
      else if (safe.statusCode === 429) res.set('Retry-After', '60');
      if (auditDenial && (safe instanceof CorelReaderError || safe.statusCode !== 429)) {
        await this.record(ctx, action + '.denied', { reason: safe.code, orderKey: requestedOrder });
      }
      throw safe;
    }
  }

  private async read(ctx: Context, params: unknown[], signal: AbortSignal) {
    const id = ctx.orderId ? 'corel.orders.details' : 'corel.orders.search';
    let admitted = false;
    let finished: number | null = null;
    const valid = (event: { operationId: string; requestId: string }) =>
      event.operationId === id && event.requestId === ctx.requestId;
    const result = await this.reader.run(id, params, {
      lane: 'interactive', freshness: 'strict', signal, requestId: ctx.requestId, deadlineMs: 10000,
      // SQL limits search to a single page plus the cursor sentinel. Neither operation accepts a partial result.
      result: 'complete', maxBytes, maxRows: ctx.orderId ? rowLimit : pageSize + 1,
      audit: {
        onAdmit: async event => {
          if (!valid(event) || admitted) throw unavailable();
          await this.record(ctx, 'read.admitted', { operation: id });
          admitted = true;
        },
        onFinish: async (event, { outcome, rowCount, truncated, durationMs }) => {
          if (!valid(event) || !admitted) throw unavailable();
          await this.record(ctx, 'read.finished', { operation: id, outcome, rowCount, truncated, durationMs });
          if (outcome === 'ok' && truncated === false) finished = rowCount;
        },
      },
    });
    if (!admitted || finished !== result.rows.length) throw unavailable();
    const output = project(result, ctx.orderId);
    if (Buffer.byteLength(JSON.stringify(output.body)) > maxBytes) throw tooLarge();
    return output;
  }
}
