import { it, expect, vi } from 'vitest';
import { CadPage } from '../CadPage';
import { CadEditorPage } from '../CadEditorPage';

const query = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-query', () => ({ useQuery: query }));
vi.mock('../../../utils/permissions', () => ({ can: () => true }));
vi.mock('../../../api/cadApi', () => ({ cadApi: {} }));
vi.mock('../CadEditorPage', () => ({ CadEditorPage: () => null }));
vi.mock('../CadLegacyPage', () => ({ CadLegacyPage: () => null }));
vi.mock('antd', () => ({ Alert: () => null, Spin: () => null }));

it('retains a mounted editor on background outages but closes on revoked access', () => {
  const data = { enabled: true, editorEnabled: true, independentInstances: true, sheetsEnabled: true };
  for (const status of [undefined, 502, 403, 401]) {
    query.mockReturnValue({ data, isError: true, error: { status } });
    expect(CadPage().type === CadEditorPage).toBe(status !== 403 && status !== 401);
  }
  query.mockReturnValue({ isError: true });
  expect(CadPage().type).not.toBe(CadEditorPage);
});
