import React from 'react';
import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { CadPage } from '../CadPage';
import { CadEditorPage } from '../CadEditorPage';

const tab = vi.hoisted(() => ({ isActive: true }));
vi.mock('../../../components/workspace/KeepAliveContext', () => ({ useKeepAlive: () => tab }));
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
    const root = create(<CadPage />);
    expect(root.root.findAllByType(CadEditorPage).length > 0).toBe(status !== 403 && status !== 401);
    root.unmount();
  }
  query.mockReturnValue({ isError: true });
  const root = create(<CadPage />);
  expect(root.root.findAllByType(CadEditorPage)).toHaveLength(0);
  root.unmount();
});

it('suspends a mounted direct planner on loss of capabilities and recovers the same instance', () => {
  const data = { enabled: true, editorEnabled: true, independentInstances: true, sheetsEnabled: true };
  query.mockReturnValue({ data, isSuccess: true });
  const root = create(<CadPage />);
  const planner = root.root.findByType(CadEditorPage);
  planner.props.plannerMounted.current = true;
  for (const result of [
    { data, isError: true, error: { status: 403 } },
    { data, isError: true, error: { status: 502 } },
    { data: { ...data, enabled: false } },
    { data: { ...data, editorEnabled: false } },
    { data: { ...data, independentInstances: false } },
    { data: { ...data, sheetsEnabled: false } },
  ]) {
    query.mockReturnValue(result);
    act(() => root.update(<CadPage />));
    expect(root.root.findByType(CadEditorPage)).toBe(planner);
    expect(planner.props.sheetsEnabled).toBe(false);
  }
  tab.isActive = false;
  act(() => root.update(<CadPage />));
  expect(query.mock.lastCall?.[2].enabled).toBe(false);
  query.mockReturnValue({ data, isFetching: true });
  tab.isActive = true;
  act(() => root.update(<CadPage />));
  expect(query.mock.lastCall?.[2].enabled).toBe(true);
  expect(planner.props.checkingAccess).toBe(true);
  expect(planner.props.sheetsEnabled).toBe(false);
  query.mockReturnValue({ data, isSuccess: true });
  act(() => root.update(<CadPage />));
  expect(root.root.findByType(CadEditorPage)).toBe(planner);
  expect(planner.props.sheetsEnabled).toBe(true);
  root.unmount();
});
