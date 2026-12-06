import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';

/** The label print agent API: outside /api/v1, on the listener of the Bazis agent API (its own path). */
export const LABEL_PRINT_AGENT_API_PATH = 'api/integration/print-agents/v1';
/** The header the agent key travels in after the listener middleware took it out of Authorization. */
export const LABEL_PRINT_AGENT_KEY_HEADER = 'x-label-print-agent-key';

export interface LabelPrintRuntimeConfig {
  /** The feature flag and the listener it lives on: without the Bazis agent listener nothing can reach it. */
  enabled: boolean;
  agentPort: number;
  ingressSecrets: string[];
}

@Injectable()
export class LabelPrintRuntimeConfigService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>) {}

  get(): LabelPrintRuntimeConfig {
    const secrets = [
      this.config.get('BAZIS_AGENT_INGRESS_SECRET', { infer: true }),
      this.config.get('BAZIS_AGENT_INGRESS_SECRET_PREVIOUS', { infer: true }),
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    return {
      enabled: this.config.get('BACKEND_ENABLE_LABEL_PRINT_TRACKING', { infer: true })
        && this.config.get('BACKEND_ENABLE_BAZIS_SAW_ORDERS', { infer: true }),
      agentPort: this.config.get('BAZIS_AGENT_PORT', { infer: true }),
      ingressSecrets: secrets,
    };
  }
}
