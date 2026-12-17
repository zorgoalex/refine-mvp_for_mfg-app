import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { CadEditorPage } from '../CadEditorPage';

vi.mock('react-router-dom', () => ({
  useLocation: () => ({}),
  useParams: () => ({ orderId: '12' }),
  useNavigate: () => vi.fn(),
}));
vi.mock('antd', () => ({
  Spin: 'section',
  Button: 'button',
  Select: 'select',
  Empty: 'div',
  message: { warning: vi.fn() },
  Tabs: 'div',
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ([key]: string[]) => (key === 'cad-workspace' ? { data: { variants: [] } } : { data: { data: [] } }),
}));
vi.mock('../../../utils/permissions', () => ({ can: () => true }));
vi.mock('../../../components/workspace/KeepAliveContext', () => ({
  useKeepAlive: () => ({ isActive: true, documentVisible: false, tabKey: '/cad/orders/12' }),
}));
vi.mock('../CadLibraryDialogs', () => ({ CadMappingDialog: () => null }));
vi.mock('../cadViewState', () => ({ loadCadTabs: () => null }));
vi.mock('../useCadEditorController', () => ({}));
vi.mock('../CadInspector', () => ({}));
vi.mock('../CadCanvas', () => ({}));
vi.mock('../CadSidePanel', () => ({}));
vi.mock('../CadExportDialog', () => ({}));
vi.mock('../CadCompositionTree', () => ({}));
vi.mock('../CadCommandPalette', () => ({}));
vi.mock('@refinedev/kbar', () => ({}));
vi.mock('../../../ui/tooltipDelay', () => ({}));
vi.mock('../../../ui/Segmented', () => ({}));
vi.mock('../../../api/cadApi', () => ({}));
vi.mock('../../../api/ordersApi', () => ({}));
vi.mock('./CadSheets', () => ({
  default: ({ tabKey, onWorkshop, blocked }: { blocked: boolean; tabKey: string; onWorkshop: (name: string) => void }) => (
    <button disabled={blocked} onClick={() => onWorkshop('Тест')}>
      {tabKey}
    </button>
  ),
}));

it('keeps the mounted workshop on capability refresh and returns to a single tab owner on explicit entry', async () => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<CadEditorPage sheetsEnabled={false} />);
  });
  const picker = root.root.findByType('select');
  await act(async () => {
    root.update(<CadEditorPage sheetsEnabled />);
  });
  expect(root.root.findByType('select')).toBe(picker);
  const plan = () => root.root.findAllByType('button').find((b) => b.children.includes('Раскрои'))!;
  await act(async () => {
    plan().props.onClick();
  });
  await vi.waitFor(() => expect(root.root.findByType('button').children).toEqual(['/cad/orders/12']));
  await act(async () => {
    root.root.findByType('button').props.onClick();
  });
  expect(root.root.findByType('select').props.options).toEqual([{ value: 12, label: 'Тест' }]);
  await act(async () => {
    plan().props.onClick();
  });
  expect(root.root.findAllByType('select')).toHaveLength(0);
  const planner = root.root.findByType('button');
  await act(async () => {
    root.update(<CadEditorPage sheetsEnabled={false} />);
  });
  expect(root.root.findByType('button')).toBe(planner);
  expect(planner.props.disabled).toBe(true);
  await act(async () => {
    root.update(<CadEditorPage sheetsEnabled />);
  });
  expect(root.root.findByType('button')).toBe(planner);
  expect(planner.props.disabled).toBe(false);
  await vi.waitFor(() => expect(root.root.findByType('button').children).toEqual(['/cad/orders/12']));
  act(() => root.unmount());
});
