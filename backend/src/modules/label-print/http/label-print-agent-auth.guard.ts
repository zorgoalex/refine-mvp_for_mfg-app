import { timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { auditService } from '../../../common/audit/audit.service';
import { ApiError } from '../../../common/errors/api-error';
import { RateLimitService } from '../../../rate-limit/rate-limit.service';
import type { RateLimitConsumeInput } from '../../../rate-limit/rate-limit.types';
import {
  LABEL_PRINT_AGENT_AUDIT_SOURCE, PgLabelPrintAgentsRepository, type LabelPrintAgentContext,
} from '../adapters/pg-label-print-agents-repository';
import { LABEL_PRINT_AGENT_KEY_HEADER, LabelPrintRuntimeConfigService } from '../label-print-runtime-config.service';

/** The header the Tailscale-only Traefik router stamps (shared with the Bazis agent router). */
const INGRESS_AUTH_HEADER = 'x-bazis-ingress-auth';
const NO_AGENT_KEY = 'label_print:no_agent_key';
const ALLOW_DISABLED_AGENT = 'label_print:allow_disabled_agent';

/** `register`: the agent has no key yet; the ingress secret and the pre-auth budget still apply. */
export const LabelPrintNoAgentKey = () => SetMetadata(NO_AGENT_KEY, true);
/** Routes an agent switched to `disabled` may still call to learn its mode. */
export const LabelPrintAllowDisabledAgent = () => SetMetadata(ALLOW_DISABLED_AGENT, true);

/** Failed attempts per client address (a success is refunded) and requests per authenticated agent. */
const PREAUTH_FAILURE_RULE = { feature: 'label_print_agent_auth_failures', maxRequests: 30, windowMs: 60_000 };
const AGENT_REQUEST_RULE = { feature: 'label_print_agent_requests', maxRequests: 600, windowMs: 60_000 };
/** At most one denied-audit row per (reason, address) per hour: forged headers cannot grow the tables. */
const DENIED_AUDIT_WINDOW_MS = 3_600_000;

export type LabelPrintDenyReason = 'ingress_auth_failed' | 'key_required' | 'unknown_key' | 'agent_id_mismatch'
  | 'agent_revoked' | 'registration_code_invalid';

export interface LabelPrintAgentRequest {
  headers: Record<string, string | string[] | undefined>;
  socket?: { localPort?: number; remoteAddress?: string };
  requestId?: string;
  labelPrintAgent?: LabelPrintAgentContext;
  labelPrintPreAuth?: { clientIp: string; requestId: string };
}

const header = (request: LabelPrintAgentRequest, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * Authenticates the label print agent:
 * 1. the request arrived on the agent listener (else 404);
 * 2. it came through the Tailscale-only Traefik router (ingress secret header);
 * 3. `Authorization: Bearer <key>` is the key of a registered agent that is not revoked — looked up on every
 *    request, so a revoked or superseded key stops working at once in every process;
 * 4. `X-Agent-Id` equals that agent.
 * The agent and its station are always taken from the key, never from the request. Agents of the Bazis agent API
 * live in other tables: a key of one API is unknown to the other.
 */
@Injectable()
export class LabelPrintAgentAuthGuard implements CanActivate {
  private readonly logger = new Logger(LabelPrintAgentAuthGuard.name);
  private readonly deniedAuditAt = new Map<string, number>();

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(LabelPrintRuntimeConfigService) private readonly runtime: LabelPrintRuntimeConfigService,
    @Inject(PgLabelPrintAgentsRepository) private readonly agents: PgLabelPrintAgentsRepository,
    @Inject(RateLimitService) private readonly rateLimit: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const config = this.runtime.get();
    const request = context.switchToHttp().getRequest<LabelPrintAgentRequest>();
    if (!config.enabled || request.socket?.localPort !== config.agentPort) {
      throw new ApiError(404, 'NOT_FOUND', 'Not found');
    }
    const requestId = header(request, 'x-request-id')?.slice(0, 100) || request.requestId || 'label-print-agent';
    // Traefik sets X-Real-Ip on this router; the agent listener is reachable only through it.
    const clientIp = header(request, 'x-real-ip')?.slice(0, 64) || request.socket?.remoteAddress || 'unknown';
    const failureBudget: RateLimitConsumeInput = {
      rule: PREAUTH_FAILURE_RULE,
      subject: { route: 'label-print-agent-auth', ipAddress: clientIp },
    };
    await this.rateLimit.assertAllowed(failureBudget);

    if (!matchesAnySecret(header(request, INGRESS_AUTH_HEADER), config.ingressSecrets)) {
      await this.deny('ingress_auth_failed', requestId, clientIp, null);
      throw new ApiError(403, 'UNAUTHORIZED', 'Forbidden');
    }
    if (this.reflector.getAllAndOverride<boolean>(NO_AGENT_KEY, [context.getHandler(), context.getClass()])) {
      // The registration route refunds the budget itself, on a valid code.
      request.labelPrintPreAuth = { clientIp, requestId };
      return true;
    }

    // The listener middleware moved the key out of Authorization (see mountBazisAgentHttp, sharedRoutes).
    const key = header(request, LABEL_PRINT_AGENT_KEY_HEADER);
    if (!key) {
      await this.deny('key_required', requestId, clientIp, null);
      throw new ApiError(401, 'UNAUTHORIZED', 'Agent key required');
    }
    const agent = await this.agents.findBySecret(key);
    if (!agent) {
      await this.deny('unknown_key', requestId, clientIp, null);
      throw new ApiError(401, 'UNAUTHORIZED', 'Unknown agent key');
    }
    if (agent.revokedAt !== null) {
      await this.deny('agent_revoked', requestId, clientIp, agent.agentId);
      throw new ApiError(401, 'UNAUTHORIZED', 'Agent key is revoked');
    }
    if (header(request, 'x-agent-id')?.toLowerCase() !== agent.agentId.toLowerCase()) {
      await this.deny('agent_id_mismatch', requestId, clientIp, agent.agentId);
      throw new ApiError(401, 'UNAUTHORIZED', 'X-Agent-Id does not match the agent key');
    }
    const allowDisabled = this.reflector.getAllAndOverride<boolean>(ALLOW_DISABLED_AGENT, [context.getHandler(), context.getClass()]);
    await this.rateLimit.refund(failureBudget);
    if (agent.mode === 'disabled' && !allowDisabled) {
      // A pause is temporary and the agent may learn of it only on its next configuration poll: the batch it sends
      // meanwhile must stay in its queue. A 4xx could be read as a final refusal; 503 with Retry-After never is.
      throw new ApiError(503, 'AGENT_DISABLED', 'Приём событий этого станка приостановлен');
    }
    await this.rateLimit.assertAllowed({ rule: AGENT_REQUEST_RULE, subject: { route: 'label-print-agent', resourceId: agent.agentId } });
    request.labelPrintAgent = { ...agent, requestId };
    return true;
  }

  /** Refunds the pre-auth budget of a registration that presented a valid code. */
  async refundPreAuth(clientIp: string): Promise<void> {
    await this.rateLimit.refund({ rule: PREAUTH_FAILURE_RULE, subject: { route: 'label-print-agent-auth', ipAddress: clientIp } });
  }

  /** The key, the code and the body are never written. Keys of the throttle use only the reason and the address. */
  async deny(reason: LabelPrintDenyReason, requestId: string, clientIp: string, agentId: string | null): Promise<void> {
    try {
      const throttleKey = `${reason}:${clientIp}`;
      const now = Date.now();
      if (now - (this.deniedAuditAt.get(throttleKey) ?? 0) < DENIED_AUDIT_WINDOW_MS) return;
      if (this.deniedAuditAt.size > 1000) this.deniedAuditAt.clear();
      this.deniedAuditAt.set(throttleKey, now);
      await this.agents.transaction(async (tx) => {
        const auditId = await auditService.recordDenied(tx, {
          event: 'label_print.ingest_denied', entityType: 'label_print_agent', entityId: agentId ?? 'unknown',
          actorUserId: null, actorUsername: agentId ? `label-print-agent:${agentId}` : null, actorRole: null,
          requestId, source: LABEL_PRINT_AGENT_AUDIT_SOURCE, reason, metadata: { clientIp },
        });
        await tx.query(
          `INSERT INTO label_print_audit_links (audit_id, actor_kind, agent_id, request_id, correlation_id) VALUES ($1, $2, $3, $4, $4)`,
          [auditId, agentId ? 'agent' : 'system', agentId, requestId]);
      });
    } catch (error) {
      // Denial bookkeeping must never turn a 401 into a 500.
      this.logger.warn(`Label print agent denial bookkeeping failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function matchesAnySecret(value: string | undefined, secrets: readonly string[]): boolean {
  if (!value || secrets.length === 0) return false;
  const given = Buffer.from(value);
  let ok = false;
  for (const secret of secrets) {
    const expected = Buffer.from(secret);
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}
