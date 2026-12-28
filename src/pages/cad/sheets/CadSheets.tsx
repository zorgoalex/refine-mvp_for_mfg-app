import React, { useEffect, useRef, useState } from 'react';
import CadDirectory, { cadUser } from './CadDirectory';
import { Alert, Button, Checkbox, Input, Modal, Space, Spin, message } from 'antd';
import { useQuery } from '@tanstack/react-query';
import type { SheetGeometry, SheetProject, SheetState } from '@shared/cad-sheets';
import { authSession } from '../../../api/authSession';
import { getAuthCacheNamespace } from '../../../query/authCacheNamespace';
import { useKeepAlive } from '../../../components/workspace/KeepAliveContext';
import { can } from '../../../utils/permissions';
import { canPlan, resolveTransfer } from '../orderEntry';
import { OrderArrival, ReturnToOrder, useCadDesktop } from '../OrderNavigation';
import { cadApi } from '../../../api/cadApi';
import { ordersApi } from '../../../api/ordersApi';
import { cadDocumentsEqual } from '@shared/cad-workspace';
import { resolveDrawings, levelLabel, withoutBindings } from '@shared/cad-bindings';
import { sheetDrawing } from '@shared/cad-sheet-drawings';
import { useTabStore } from '../../../stores/tabStore';
import MotionDialog from './MotionDialog';
import { useDrawingDownload } from './useDrawingDownload';
import { useBazisMembership } from './useBazisMembership';
import { useOptionalUiVariant } from '../../../ui-variant/UiVariantProvider';
import { SheetViewSwitch } from './SheetViewSwitch';
import { useSheetViewport } from './useSheetViewport';
import { FullscreenOutlined, FullscreenExitOutlined } from '@ant-design/icons';
import { SheetSession } from './sheetSession';
import html from './studio.html?raw';
import css from './studio.css?raw';
import script from './studio.js?raw';
import clearance from './clearance.js?raw';
import './sheets.css';

const src = html.replace('__STYLE__', () => css).replace('__STUDIO__', () => clearance + '\n' + script);
type CadSelection = {
  clickedPick: boolean;
  pick: number;
  activePick: boolean;
  order: number;
  variant: number;
  page: number;
  ids: number[];
  marked?: number[];
  explicit?: boolean;
};
type OpenProject = {
  cadSelection?: CadSelection;
  data: SheetProject;
  geometry: SheetGeometry;
  generation: number;
  openedAt: number;
  owner: string;
  copyName?: string;
};
type Recovery = { cadSelection?: CadSelection; state: SheetState; data: SheetProject; name: string };
type Props = {
  tabKey?: string;
  active: boolean;
  initial?: number;
  blocked?: boolean;
  checkingAccess?: boolean;
  onProjects?: () => void;
  direct?: boolean;
  onProjectChange?: (open: boolean) => void;
  onWorkshop?: (name?: string) => void;
  onClose: () => void;
};
function describeError(e: unknown) {
  const err = e as { status?: number; code?: string };
  if (err.status === 409) return 'Версия проекта, состав заказов или настройки изменились. Откройте проект заново.';
  if (err.status === 403 || err.status === 404) return 'Проект или один из заказов недоступен.';
  if (err.code === 'CAD_SHEET_SOURCE')
    return 'Проверьте размеры, количество и листовой материал каждой позиции. В проекте допускается до 1 000 деталей.';
  if (err.status === 413 || err.status === 422)
    return 'Проверьте параметры проекта. Допускается до 200 страниц, 5 000 размещений и 10 000 экземпляров по всем вариантам.';
  return 'Не удалось получить подтверждение от сервера. Повторите попытку.';
}

function CheckPlannerAccess() {
  const desktop = useCadDesktop();
  const status = useQuery(['cad-capabilities'], cadApi.capabilities, { enabled: false, retry: false });
  if (!desktop || !can('orders.view') || !can('cad.view') || !can('cad.edit') || !can('cut.view')) return null;
  return <Button size="small" loading={status.isFetching} onClick={() => void status.refetch()}>Проверить доступ</Button>;
}

export default function CadSheets({
  tabKey,
  active: visible,
  blocked = false,
  checkingAccess,
  initial,
  direct,
  onProjectChange,
  onWorkshop,
  onClose,
  onProjects,
}: Props) {
  const active = visible && !blocked;
  const { activationRevision } = useKeepAlive();
  const [starting, begin] = useState(!!(direct && initial));
  const [selected, select] = useState<Map<number, string>>(() => new Map(initial ? [[initial, 'Открытый заказ']] : []));
  const [query, search] = useState(''),
    [page, setPage] = useState(1),
    [orderPage, changePage] = useState(1);
  const [filter, setFilter] = useState('');
  const [busy, loading] = useState(false),
    [error, fail] = useState('');
  const [project, open] = useState<OpenProject>();
  React.useLayoutEffect(() => {
    onProjectChange?.(!!project);
  }, [project, onProjectChange]);
  const sequence = useRef(0);
  const inFlight = useRef(false);
  React.useLayoutEffect(() => {
    if (!blocked) return;
    sequence.current++;
    inFlight.current = false;
    loading(false);
  }, [blocked]);
  useEffect(
    () => () => {
      sequence.current++;
      inFlight.current = false;
    },
    []
  );
  useEffect(() => {
    if (query.trim() === filter) return;
    const timer = setTimeout(() => {
      setFilter(query.trim());
      changePage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [query, filter]);
  // Only a newly mounted order enters directly. Returning to the picker or
  // reactivating a cached workspace must not start a second draft.
  useEffect(() => {
    if (!starting || !active) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled && !inFlight.current) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [starting, active]);
  const enabled = active && !project && !starting && !direct;
  const plans = useQuery(['cad-sheets', cadUser(), page], () => cadApi.sheetList(page), {
    enabled,
    retry: false,
    cacheTime: 0,
  });
  const orders = useQuery(
    ['cad-sheet-orders', cadUser(), filter, orderPage],
    () => ordersApi.list({ search: filter, page: orderPage, pageSize: 50, sortBy: 'orderDate', sortOrder: 'desc' }),
    { enabled, retry: false }
  );
  async function load(id?: string, recovery?: Recovery) {
    if (blocked || inFlight.current) return;
    const owner = getAuthCacheNamespace('cad');
    const attempt = ++sequence.current;
    inFlight.current = true;
    loading(true);
    fail('');
    try {
      const data = id
        ? await cadApi.sheetProject(id)
        : await cadApi.sheetPrepare(recovery?.data.source.orders.map((o) => o.id) ?? [...selected.keys()]);
      if (recovery && !cadDocumentsEqual(withoutBindings(data.source), withoutBindings(recovery.data.source))) {
        fail('Изменились состав заказа или настройки. Перенос раскладки отменён.');
        return;
      }
      const orderIds = data.source.orders.map((o) => o.id);
      const geometry: SheetGeometry = {};
      const assigned: number[] = [],
        examples: number[] = [];
      for (const { row, key } of resolveDrawings(data.source).drawings) {
        const { kind } = sheetDrawing(row);
        if (kind === 'assigned') assigned.push(key);
        if (kind === 'example') examples.push(key);
      }
      // A failure in a batch of examples must never suppress an explicit assignment.
      batches: for (const ids of [assigned, examples]) {
        for (let i = 0; i < ids.length; i += 20) {
          if (attempt !== sequence.current) return;
          const detailIds = ids.slice(i, i + 20);
          try {
            Object.assign(
              geometry,
              await cadApi.sheetPreview(
                id ? { planId: id, detailIds } : { orderIds, sourceHash: data.sourceHash, detailIds }
              )
            );
          } catch (e) {
            const { status, code } = (e ?? {}) as { status?: number; code?: string };
            if ([401, 403, 404, 409].includes(status ?? 0)) throw e;
            if (
              !status ||
              status === 429 ||
              status === 503 ||
              status === 500 ||
              status === 504 ||
              code === 'CAD_PREVIEW_UNAVAILABLE' ||
              code === 'CAD_PREVIEW_RATE_LIMITED' ||
              code === 'PREVIEW_BUSY'
            )
              break batches;
            // Failed batches are marked explicitly, later independent batches may still succeed.
          }
        }
      }
      if (attempt === sequence.current) {
        if (recovery && assigned.some((k) => !geometry[k])) {
          const missing = resolveDrawings(data.source).drawings.filter((d) => d.row.recipe && !geometry[d.key]);
          const labels = missing.slice(0, 8).map(({ row, ordinal }) => {
            const order = data.source.orders.find((o) => o.details.some((d) => d.id === row.id));
            return '№ ' + (order?.name || '—') + ' · поз. ' + row.pos + (ordinal ? ' · экз. ' + ordinal : '');
          });
          if (
            !window.confirm(
              'Недоступны эскизы (' +
                missing.length +
                ') — ' +
                labels.join(', ') +
                (missing.length > labels.length ? '…' : '') +
                '. Создать копию с габаритами этих деталей? Назначения сохранятся.'
            )
          ) {
            fail('Обновление отменено. Раскладка сохранена в открытой вкладке.');
            return;
          }
        }
        open({
          data: recovery ? { ...data, state: recovery.state } : data,
          geometry,
          generation: attempt,
          openedAt: activationRevision,
          owner,
          copyName: recovery?.name,
          cadSelection: recovery?.cadSelection,
        });
      }
    } catch (e) {
      if (attempt === sequence.current) fail(describeError(e));
    } finally {
      if (attempt === sequence.current) {
        inFlight.current = false;
        begin(false);
        loading(false);
      }
    }
  }
  const close = () => {
    sequence.current++;
    inFlight.current = false;
    if (direct && initial && onWorkshop) {
      select(new Map([[initial, 'Открытый заказ']]));
      begin(true);
    }
    onClose();
  };
  const locked =
    visible && blocked ? (
      <Alert
        type="warning"
        message="Доступ к раскрою приостановлен"
        action={direct && <CheckPlannerAccess />}
        description={<>{direct && <OrderArrival wait={checkingAccess} />}До восстановления доступа оставьте вкладку открытой. Несохранённые изменения хранятся только в этой вкладке.</>}
      />
    ) : null;
  if (blocked && !project) return locked;
  if (starting)
    return active ? (
      <div className="cad-sheet-opening">
        <Spin />
        Открываю заказ…<Button onClick={close}>Отмена</Button>
      </div>
    ) : null;
  if (project)
    return (
      <>
        {locked}
        <Planner
          key={project.generation}
          refreshing={busy}
          refreshError={error}
          recover={(r) => void load(undefined, r)}
          onProjects={onProjects}
          blocked={blocked}
          {...project}
          tabKey={tabKey}
          active={active}
          onWorkshop={
            direct && onWorkshop && project.data.source.orders.length === 1 && project.data.source.orders[0].id === initial
              ? () => onWorkshop?.(project.data.source.orders[0].name)
              : undefined
          }
          onBack={() => {
            open(undefined);
            if (direct) {
              begin(true);
              return;
            }
            setPage(1);
            void plans.refetch();
          }}
        />
      </>
    );
  // An order tab never hosts a different project, even after a load error.
  if (direct)
    return active ? (
      <>
        <OrderArrival reason="Не удалось открыть планирование. После загрузки повторите выбор из заказа." />
        <Alert
          type="error"
          message={error}
          action={
            <Space>
              <Button onClick={() => begin(true)}>Повторить</Button>
              {onWorkshop && <Button onClick={() => onWorkshop()}>Редактор фрезеровок</Button>}
              <Button onClick={close}>Закрыть</Button>
            </Space>
          }
        />
        <div className="cad-sheet-body">
          <CadDirectory initial={initial} />
        </div>
      </>
    ) : null;
  return (
    <Modal title="Раскрои CAD" open={active} onCancel={close} width={810} footer={null} maskClosable={false}>
      {error && <Alert type="error" message={error} />}
      <Spin spinning={busy} tip="Загружаю позиции и эскизы">
        <div className="cad-sheet-picker">
          <section>
            <b>Новый проект</b>
            <Input.Search allowClear placeholder="Найти заказ" value={query} onChange={(e) => search(e.target.value)} />
            <div className="cad-sheet-list">
              {orders.isFetching ? (
                <Spin />
              ) : orders.isError ? (
                <Button onClick={() => void orders.refetch()}>Повторить поиск</Button>
              ) : (
                orders.data?.data.map((o) => (
                  <Checkbox
                    key={o.orderId}
                    checked={selected.has(o.orderId)}
                    disabled={selected.size >= 25 && !selected.has(o.orderId)}
                    onChange={(e) => {
                      const next = new Map(selected);
                      if (e.target.checked) next.set(o.orderId, o.orderName);
                      else next.delete(o.orderId);
                      select(next);
                    }}
                  >
                    {o.orderName || 'Заказ без номера'}
                  </Checkbox>
                ))
              )}
              {!orders.isFetching && orders.data?.data.length === 0 && 'Заказы не найдены'}
            </div>
            <Space>
              <Button size="small" disabled={orderPage === 1} onClick={() => changePage(orderPage - 1)}>
                Назад
              </Button>
              {orderPage}
              <Button
                size="small"
                disabled={orderPage >= (orders.data?.pagination.totalPages ?? 0)}
                onClick={() => changePage(orderPage + 1)}
              >
                Далее
              </Button>
            </Space>
            <small>{[...selected.values()].join(', ') || 'Можно выбрать до 25 заказов'}</small>
            <Space>
              <Button type="primary" disabled={!selected.size || busy} onClick={() => void load()}>
                Создать · {selected.size}
              </Button>
              <Button onClick={() => select(new Map())}>Сбросить</Button>
            </Space>
          </section>
          <section>
            <b>Мои проекты</b>
            <div className="cad-sheet-list">
              {plans.isFetching ? (
                <Spin />
              ) : plans.isError ? (
                <Button onClick={() => void plans.refetch()}>Повторить загрузку</Button>
              ) : (
                plans.data?.plans.map((p) => (
                  <button key={p.id} disabled={busy} onClick={() => void load(p.id)}>
                    {p.name} <small> · версия {p.revision}</small>
                  </button>
                ))
              )}
              {!plans.isFetching && !plans.data?.plans.length && !plans.isError && 'Сохранённых проектов пока нет'}
            </div>
            <Space>
              <Button size="small" disabled={page === 1} onClick={() => setPage(page - 1)}>
                Назад
              </Button>
              {page}
              <Button size="small" disabled={!plans.data?.more} onClick={() => setPage(page + 1)}>
                Далее
              </Button>
            </Space>
            <small>Личные черновики. Сохранение не меняет заказ и не отправляет задание в производство.</small>
          </section>
        </div>
      </Spin>
    </Modal>
  );
}

function Planner({
  openedAt,
  owner,
  copyName,
  cadSelection,
  refreshing,
  refreshError,
  recover,
  tabKey,
  data,
  geometry,
  active,
  onBack,
  onProjects,
  blocked,
  onWorkshop,
}: OpenProject & {
  refreshing: boolean;
  refreshError: string;
  recover: (r: Recovery) => void;
  blocked: boolean;
  onProjects?: () => void;
  tabKey?: string;
  active: boolean;
  onBack: () => void;
  onWorkshop?: () => void;
}) {
  const [session] = useState(() => new SheetSession(data.plan));
  const port = useRef<MessagePort>();
  const marks = useRef<CadSelection>();
  const [displayPort, setDisplayPort] = useState<MessagePort>();
  const directory = useRef<{ user: ReturnType<typeof cadUser>; search: string; page: number }>();
  const frame = useRef<HTMLIFrameElement>(null);
  const [member, setMember] = useState<number>();
  const [selection, select] = useState<{ user: ReturnType<typeof cadUser>; id: number }>();
  const selected = selection?.user === cadUser() ? selection.id : undefined;
  const browsing = member !== undefined && !!selected;
  const desktop = useCadDesktop();
  const variant = useOptionalUiVariant()?.variant;
  const workbench = desktop && variant === 'workbench';
  const directEntry = desktop && !!onProjects;
  const { activationRevision, documentVisible } = useKeepAlive();
  const capabilities = useQuery(['cad-capabilities'], cadApi.capabilities, { enabled: active, retry: false });
  // A return to a cached project must finish checking the current source before accepting new positions.
  const [verifiedAt, verify] = useState(openedAt);
  const [sourceChanged, markChanged] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [resuming, setResuming] = useState(false);
  // The document keeps its freshness guard even if a resize hides the desktop controls.
  const [wasDesktop, rememberDesktop] = useState(directEntry);
  React.useLayoutEffect(() => {
    if (directEntry) rememberDesktop(true);
  }, [directEntry]);
  const protectSource = directEntry || wasDesktop;
  const checking = protectSource && verifiedAt !== activationRevision;
  const sourceLocked = checking || (protectSource && sourceChanged);
  const readOnly = !!data.stale || sourceLocked;
  const drawing = useDrawingDownload(
    data, active && !blocked && !refreshing && !browsing && !sourceLocked, port,
    capabilities.data?.motion === true, variant === 'workbench'
  );
  React.useLayoutEffect(() => {
    const inert = !active || browsing || readOnly || refreshing || !!drawing.motion;
    frame.current?.toggleAttribute('inert', inert);
    if (inert) frame.current?.blur();
    if (!active || member === undefined) select(undefined);
  }, [active, browsing, member, readOnly, refreshing, drawing.motion]);

  const [draft, setDraft] = useState<SheetState | undefined>(data.stale ? data.state : undefined),
    [busy, loading] = useState(false),
    [error, fail] = useState('');
  const [name, rename] = useState(
    () => copyName ?? data.plan?.name ?? ('Раскрой ' + data.source.orders.map((o) => o.name).join(', ')).slice(0, 100)
  );
  const [saved, remember] = useState({ name, state: '' });
  const dirty = !data.stale && (draft ? name !== saved.name || JSON.stringify(draft) !== saved.state : !!copyName);
  const viewEnabled = active && !blocked && !browsing && !readOnly && !refreshing && !busy && !drawing.motion;
  const access = useRef({ workbench, enabled: viewEnabled });
  React.useLayoutEffect(() => {
    access.current = { workbench, enabled: viewEnabled };
    if (drawing.ready.current) port.current?.postMessage({ type: 'sheetViewAccess', ...access.current });
  }, [workbench, viewEnabled, drawing.ready]);
  const viewport = useSheetViewport({
    frame, port, channel: displayPort, owner, activationRevision,
    active: active && workbench && !blocked,
    enabled: viewEnabled,
  });
  const screenLabel = viewport.expanded ? 'Выйти из полноэкранного режима' : 'На весь экран';
  const hasBazis = useBazisMembership({
    data, owner, channel: displayPort, activationRevision, openedAt,
    enabled: workbench && active && !blocked && !refreshing && documentVisible !== false,
    source: checking || resuming ? 'checking' : readOnly || checkFailed ? 'invalid' : onProjects ? 'verified' : 'project',
  });
  React.useLayoutEffect(() => () => {
    const channel = port.current;
    port.current = undefined;
    if (channel) {
      channel.onmessage = null;
      channel.close();
    }
  }, []);
  const unsaved = dirty || !!session.pending;
  // Keep the current edits (including an uncertain save) until the operator
  // explicitly chooses to load the new source.
  const [notice, setNotice] = useState('');
  const inactive = useRef(false);
  useEffect(() => {
    if (!onProjects) return;
    if (!active) {
      inactive.current = true;
      setResuming(true);
      return;
    }
    if (!inactive.current && !checking) return;
    inactive.current = false;
    let cancelled = false;
    setNotice('Проверяю актуальность заказа…');
    void cadApi.sheetPrepare(data.source.orders.map((o) => o.id)).then(
      (next) => {
        if (cancelled) return;
        const changed = next.sourceHash !== data.sourceHash;
        markChanged(changed);
        setCheckFailed(false);
        verify(activationRevision);
        setResuming(false);
        setNotice(changed ? 'Заказ или настройки изменились. Показан прежний состав.' : '');
      },
      () => {
        if (cancelled) return;
        setCheckFailed(true);
        verify(activationRevision);
        setResuming(false);
        setNotice('Не удалось проверить актуальность заказа.');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [active, data, activationRevision, checking]);

  // The workshop flushes and unmounts before an order enters the planner.
  // Both order and multi-order routes have exactly one tab owner.
  useEffect(() => {
    if (!tabKey || !unsaved) return;
    useTabStore.getState().setDirty(tabKey, true);
    return () => useTabStore.getState().setDirty(tabKey, false);
  }, [tabKey, unsaved]);
  useEffect(() => {
    if (!dirty && !session.pending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy, session]);
  function connect(frame: HTMLIFrameElement) {
    if (port.current) return;
    const { port1, port2 } = new MessageChannel();
    let latestDraft: SheetState | undefined;
    port.current = port1;
    let ready = false,
      first = true;
    port1.onmessage = ({ data: m }) => {
      if (port.current !== port1) return;
      if (!ready && m?.type === 'ready') {
        ready = true;
        drawing.ready.current = true;
        const { orders, profiles } = data.source;
        const preferred = profiles.findIndex((p) => p.name === lastProfile());
        const resolved = resolveDrawings(data.source);
        const drawings = Object.fromEntries(
          resolved.drawings.map(({ row, key, layer }) => {
            const { kind, label } = sheetDrawing(row);
            return [
              key,
              {
                kind,
                label: layer
                  ? levelLabel[layer.level] + ' · ' + layer.title + ' · ' + layer.recipe?.version + ' · для раскроя'
                  : label,
              },
            ];
          })
        );
        port1.postMessage({
          externalOrderList: true,
          workbench: access.current.workbench,
          viewEnabled: access.current.enabled,
          orderEntry: !!onProjects,
          canExport: drawing.state.current.allowed,
          motionAvailable: drawing.capability.current,
          readOnly: !!data.stale,
          cadSelection,
          orders,
          drawings,
          drawingKeys: resolved.keys,
          profiles,
          geometry,
          state: data.state,
          preferred: Math.max(preferred, 0),
        });
      } else if (ready && m?.type === 'drawing') {
        void drawing.download(m.options, access.current.workbench ? { context: m.context, draft: latestDraft } : undefined);
      } else if (
        ready &&
        m?.type === 'display' &&
        typeof m.jobs === 'boolean' &&
        Number.isInteger(m.index) &&
        m.index >= 0 &&
        m.index < data.source.orders.length
      ) {
        marks.current = !m.jobs && !data.stale ? m.selection : undefined;
        setDisplayPort(port1);
        setMember(m.jobs ? m.index : undefined);
      } else if (ready && m?.type === 'draft' && m.state?.format === 1 && Array.isArray(m.state.docs)) {
        // PostgreSQL JSONB changes object key order. Compare subsequent edits
        // against the rehydrated draft emitted by this exact editor instance.
        if (first && !copyName) remember((saved) => ({ ...saved, state: JSON.stringify(m.state) }));
        first = false;
        latestDraft = m.state;
        setDraft(m.state);
      }
    };
    frame.contentWindow?.postMessage('cad-sheet-init', '*', [port2]);
  }
  async function save() {
    if (blocked || !active || !draft || session.sending || data.stale || (sourceLocked && !session.pending)) return;
    loading(true);
    fail('');
    try {
      const body = await session.save(
        { state: draft, name: name.trim(), orderIds: data.source.orders.map((o) => o.id), sourceHash: data.sourceHash },
        cadApi.sheetSave
      );
      if (body) {
        remember({ name: body.name, state: JSON.stringify(body.state) });
        rename((current) => (current.trim() === body.name ? body.name : current));
        lastProfile(data.source.profiles[body.state.last].name);
      }
    } catch (e) {
      fail(describeError(e));
    } finally {
      loading(false);
    }
  }
  function back(leave: () => void) {
    if (session.sending) return;
    if (!dirty && !session.pending) return leave();
    Modal.confirm({
      title: 'Выйти из проекта?',
      content: session.pending
        ? 'Сохранение не подтверждено. Повторите его перед выходом.'
        : 'Несохранённые изменения будут потеряны.',
      okText: 'Выйти',
      cancelText: 'Остаться',
      onOk: leave,
    });
  }
  const details = resolveDrawings(data.source).drawings;
  const missing = details.filter(({ row, key }) => sheetDrawing(row).kind !== 'plain' && !geometry[key]).length;
  const examples = details.filter(({ row, key }) => sheetDrawing(row).kind === 'example' && geometry[key]).length;
  const projectActions = (
    <>
      <Button
        size="small"
        loading={refreshing}
        disabled={busy || blocked || !!session.pending || !draft}
        onClick={() => {
          if (
            draft &&
            window.confirm(
              'Создать личную копию с актуальными назначениями? Расстановка, выделение и ручные изменения сохранятся. Исходный сохранённый проект останется без изменений.'
            )
          )
            recover({ state: draft, cadSelection: marks.current, data, name: name.slice(0, 90) + ' · копия' });
        }}
      >
        Обновить привязки
      </Button>
      <Button size="small" onClick={onProjects ?? (() => back(onBack))} disabled={busy || blocked || refreshing}>
        К проектам
      </Button>
      {onWorkshop && (
        <Button size="small" disabled={busy || refreshing} onClick={() => back(onWorkshop)}>
          Редактор фрезеровок
        </Button>
      )}
    </>
  );
  return (
    <div className={viewport.expanded ? 'cad-sheet-host cad-sheet-expanded' : 'cad-sheet-host'} hidden={!active}>
      {directEntry && active && (
        <OrderArrival
          wait={!draft || checking || capabilities.isFetching}
          receive={intent => {
            const variant = draft?.docs[0]?.v;
            if (!draft || !Number.isInteger(variant) || !port.current || readOnly || checkFailed || busy || refreshing || drawing.motion ||
                session.pending || session.sending || capabilities.isError || !canPlan(capabilities.data, can)) {
              message.warning('Выбор не передан. Проверьте доступ и состояние проекта, затем повторите выбор в заказе.');
              return;
            }
            const ids = resolveTransfer(intent, data.source.orders);
            if (!ids) {
              message.warning('Выбор не передан. Изменились позиции, размеры, тираж или листовой материал. Обновите заказ.');
              return;
            }
            const current = new Set(draft.checked);
            const marked = marks.current;
            if (marked) for (const id of marked.ids) current.add(`${marked.order}:${marked.variant}:${id}`);
            const adding = intent.mode === 'jobs' && current.size > 0 && ids.some(i => !current.has(`0:${variant}:${i}`));
            if (adding && !window.confirm('В CAD уже есть отметки. Добавить к ним выбранные позиции? Отмена оставит текущий выбор.')) return;
            select(undefined);
            port.current.postMessage({ type: 'orderSelection', mode: intent.mode, ids, variant, adding });
          }}
        />
      )}
      {drawing.motion && <MotionDialog value={drawing.motion} onClose={drawing.closeMotion}/>}
      <header className={workbench ? 'cad-sheet-desktop' : undefined}>
        {workbench && <SheetViewSwitch frame={frame} channel={displayPort} enabled={viewEnabled} jobs={member !== undefined} />}
        {desktop && <ReturnToOrder orders={data.source.orders} />}
        {workbench ? (
          <details className="cad-project-menu" ref={viewport.menu}>
            <summary>Проект</summary>
            <div onClick={() => { if (viewport.menu.current) viewport.menu.current.open = false; }}>
              {projectActions}
            </div>
          </details>
        ) : projectActions}
        {data.stale && data.state && (
          <select
            aria-label="Страница сохранённого снимка"
            defaultValue={data.state.o + ':' + data.state.docs[data.state.o].v + ':-1'}
            onChange={(event) => {
              const [index, variant, page] = event.target.value.split(':').map(Number);
              port.current?.postMessage({ type: 'view', index, variant, page });
            }}
            style={{ maxWidth: 300 }}
          >
            {data.state.docs.map((doc, index) => (
              <optgroup
                key={index}
                label={data.source.orders[index]?.name || 'Общий раскрой ' + (index - data.source.orders.length + 1)}
              >
                {doc.vs.flatMap((variant, i) =>
                  ['Оригинал', ...variant.pages.map((p) => p.label)].map((label, j) => (
                    <option key={i + ':' + j} value={index + ':' + (i + 1) + ':' + (j - 1)}>
                      {data.source.orders[index]?.name || 'Общий ' + (index - data.source.orders.length + 1)} ·{' '}
                      {variant.title} · {label}
                    </option>
                  ))
                )}
              </optgroup>
            ))}
          </select>
        )}
        <Input
          size="small"
          aria-label="Название проекта"
          style={desktop ? { flex: '1 1 152px', minWidth: 112, maxWidth: 360 } : undefined}
          maxLength={100}
          value={name}
          onChange={(e) => rename(e.target.value)}
          disabled={readOnly || refreshing}
        />
        <span>
          {data.stale
            ? 'Снимок устарел · сохранение отключено'
            : dirty
            ? 'Не сохранено'
            : session.plan
            ? 'Версия ' + session.plan.revision
            : 'Новый проект'}
        </span>
        {hasBazis && (data.stale || sourceChanged || checkFailed) && (
          <span>БР ? · Состав заказа не подтверждён</span>
        )}
        {member === undefined && examples > 0 && (
          <span title="Показаны типовые версии по названию. Для производства требуется проверка технолога.">
            Типовые эскизы · {examples}
          </span>
        )}
        {missing > 0 && (
          <span title="Для этих позиций доступны только габариты. Проверьте соответствия в CAD.">
            Без эскиза · {missing}
          </span>
        )}
        {notice && (
          <span role="status">
            {notice}{' '}
            <Button size="small" disabled={busy || blocked || refreshing} onClick={() => back(onBack)}>
              Загрузить заново
            </Button>
          </span>
        )}
        <span role="alert">{refreshError || error}</span>
        <Button
          size="small"
          type="primary"
          disabled={refreshing || blocked || data.stale || !draft || (!session.pending && (sourceLocked || !name.trim()))}
          loading={busy}
          onClick={() => void save()}
        >
          {session.pending && !busy ? 'Повторить сохранение' : 'Сохранить'}
        </Button>
        {workbench && (
          <Button size="small" title={screenLabel} aria-label={screenLabel}
            icon={viewport.expanded ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            disabled={!viewport.expanded && (!displayPort || blocked)}
            onClick={viewport.toggle}>
            {viewport.expanded ? 'Выйти' : 'На весь экран'}
          </Button>
        )}
      </header>
      <div className="cad-sheet-body">
        {active && member !== undefined && (
          <CadDirectory
            memory={workbench ? directory : undefined}
            onBound={() => setNotice('Новые назначения доступны через «Обновить привязки».')}
            readOnly={sourceLocked || busy || refreshing || !!session.pending}
            selected={selected}
            select={(id) => select(id ? { user: cadUser(), id } : undefined)}
            project={{
              orders: data.source.orders,
              index: member,
              checked: draft?.checked ?? [],
              focus: (index) => port.current?.postMessage({ type: 'focus', index }),
            }}
            initial={onWorkshop ? data.source.orders[0].id : undefined}
          />
        )}
        <iframe
          ref={frame}
          style={{ pointerEvents: readOnly || refreshing ? 'none' : undefined }}
          hidden={browsing}
          title="Проект раскроя CAD"
          sandbox="allow-scripts"
          srcDoc={src}
          onLoad={(e) => connect(e.currentTarget)}
        />
      </div>
    </div>
  );
}

function lastProfile(value?: string) {
  try {
    const key = 'cad-sheet-profile:' + authSession.getUser()?.id;
    if (value) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
