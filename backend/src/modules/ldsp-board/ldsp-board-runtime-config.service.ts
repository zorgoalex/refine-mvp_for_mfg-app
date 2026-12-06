import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';

/** The board shows the saw orders, so it works only together with «Заказы Базис-распила». */
@Injectable()
export class LdspBoardRuntimeConfigService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>) {}

  enabled(): boolean {
    return this.config.get('BACKEND_ENABLE_LDSP_BOARD', { infer: true })
      && this.config.get('BACKEND_ENABLE_BAZIS_SAW_ORDERS', { infer: true });
  }
}
