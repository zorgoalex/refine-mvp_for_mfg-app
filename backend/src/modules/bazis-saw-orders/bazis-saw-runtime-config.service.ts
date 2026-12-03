import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';

/** The agent API lives outside /api/v1, on its own listener (the contract of the Bazis agent). */
export const BAZIS_AGENT_API_PATH = 'api/integration/bazis-agents/v1';

/** Limits of one revision upload: the gzip body as sent and the JSON it unpacks to. */
export const BAZIS_REVISION_MAX_COMPRESSED_BYTES = 20 * 1024 * 1024;
export const BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

export interface BazisSawRuntimeConfig {
  enabled: boolean;
  agentPort: number;
  ingressSecrets: string[];
  matchOwner: 'none' | 'in_process';
  onecConsumer: boolean;
  matchActorUserId: number | null;
  /** Connections of the database pool: the matcher needs two (the pass lock and the order it changes). */
  poolMax: number;
}

@Injectable()
export class BazisSawRuntimeConfigService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>) {}

  get(): BazisSawRuntimeConfig {
    const secrets = [
      this.config.get('BAZIS_AGENT_INGRESS_SECRET', { infer: true }),
      this.config.get('BAZIS_AGENT_INGRESS_SECRET_PREVIOUS', { infer: true }),
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    const enabled = this.config.get('BACKEND_ENABLE_BAZIS_SAW_ORDERS', { infer: true });
    return {
      enabled,
      agentPort: this.config.get('BAZIS_AGENT_PORT', { infer: true }),
      ingressSecrets: secrets,
      // Both are ignored while the feature is off: a one-flag rollback switches everything off.
      matchOwner: enabled ? this.config.get('BACKEND_BAZIS_SAW_ONEC_MATCH_OWNER', { infer: true }) : 'none',
      onecConsumer: enabled && this.config.get('BACKEND_BAZIS_SAW_ONEC_CONSUMER', { infer: true }),
      matchActorUserId: this.config.get('BACKEND_BAZIS_SAW_MATCH_ACTOR_USER_ID', { infer: true }) ?? null,
      poolMax: this.config.get('DATABASE_POOL_MAX', { infer: true }),
    };
  }
}
