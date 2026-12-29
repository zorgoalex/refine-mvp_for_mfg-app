import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { CurrentUser } from '../../../permissions/current-user';
import { UnavailableCutConfigAdminRepository } from '../adapters/unavailable-cut-config-admin-repository';
import { CutConfigAdminService } from '../application/cut-config-admin.service';
import { CutConfigController } from './cut-config.controller';
import type { CutRuntimeConfigService } from './cut-runtime-config.service';

const user: CurrentUser = { id: '7', username: 'operator', role: 'operator', roleId: 1, permissions: ['cut.view'] };

function setup(cutEnabled: boolean, version: string | null) {
  const getVersion = vi.fn(async () => version);
  const config = new CutConfigAdminService({
    config: new UnavailableCutConfigAdminRepository(),
    engineVersion: { getVersion },
  });
  const runtime = {
    getFeatureFlags: () => ({ cutEnabled, cutReadOnly: true, cutAutoTrigger: false }),
  } as CutRuntimeConfigService;
  const response = { setHeader: vi.fn() } as unknown as Response;
  return { controller: new CutConfigController(config, runtime), response, getVersion };
}

describe('CutConfigController.getEngineVersion', () => {
  it('allows a viewer in read-only mode without caching the result', async () => {
    const { controller, response } = setup(true, '0.2.0+20261228.1');
    await expect(controller.getEngineVersion({ user }, response)).resolves.toEqual({ version: '0.2.0+20261228.1' });
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it.each([
    [false, user, 503, 'SERVICE_UNAVAILABLE'],
    [true, undefined, 401, 'AUTH_REQUIRED'],
    [true, { ...user, permissions: [] }, 403, 'PERMISSION_DENIED'],
    [true, user, 503, 'FREECUT_VERSION_UNAVAILABLE'],
  ] as const)('keeps failures private and checks access before contacting FreeCut (%#)', async (enabled, actor, statusCode, code) => {
    const { controller, response, getVersion } = setup(enabled, null);
    await expect(controller.getEngineVersion({ user: actor }, response)).rejects.toMatchObject({ statusCode, code });
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(getVersion).toHaveBeenCalledTimes(code === 'FREECUT_VERSION_UNAVAILABLE' ? 1 : 0);
  });
});
