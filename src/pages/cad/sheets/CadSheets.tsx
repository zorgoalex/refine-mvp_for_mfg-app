import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Alert, Button, Checkbox, Input, Modal, Space, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import type { SheetGeometry, SheetProject, SheetState } from '@shared/cad-sheets';
import { authSession } from '../../../api/authSession';
import { cadApi } from '../../../api/cadApi';
import { ordersApi } from '../../../api/ordersApi';
import { SheetSession } from './sheetSession';
import html from './studio.html?raw';
import css from './studio.css?raw';
import script from './studio.js?raw';
import './sheets.css';

const src = html.replace('__STYLE__', () => css).replace('__STUDIO__', () => script);
type OpenProject = { data: SheetProject; geometry: SheetGeometry };
type Props = { active: boolean; initial?: number; onClose: () => void };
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

export default function CadSheets({ active, initial, onClose }: Props) {
  const [selected, select] = useState<Map<number, string>>(() => new Map(initial ? [[initial, 'Открытый заказ']] : []));
  const [query, search] = useState(''),
    [page, setPage] = useState(1),
    [orderPage, changePage] = useState(1);
  const [filter, setFilter] = useState('');
  const [busy, loading] = useState(false),
    [error, fail] = useState('');
  const [project, open] = useState<OpenProject>();
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    []
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter(query.trim());
      changePage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);
  const enabled = active && !project;
  const plans = useQuery(['cad-sheets', page], () => cadApi.sheetList(page), { enabled, retry: false, cacheTime: 0 });
  const orders = useQuery(
    ['cad-sheet-orders', filter, orderPage],
    () => ordersApi.list({ search: filter, page: orderPage, pageSize: 50 }),
    { enabled, retry: false }
  );
  async function load(id?: string) {
    const attempt = ++sequence.current;
    loading(true);
    fail('');
    try {
      const data = id ? await cadApi.sheetProject(id) : await cadApi.sheetPrepare([...selected.keys()]);
      const orderIds = data.source.orders.map((o) => o.id);
      const geometry: SheetGeometry = {};
      const mapped = data.source.orders
        .flatMap((o) => o.details)
        .filter((d) => d.recipe)
        .map((d) => d.id);
      for (let i = 0; i < mapped.length; i += 20) {
        if (attempt !== sequence.current) return;
        const detailIds = mapped.slice(i, i + 20);
        try {
          Object.assign(
            geometry,
            await cadApi.sheetPreview(id ? { planId: id, detailIds } : { orderIds, sourceHash: data.sourceHash, detailIds })
          );
        } catch (e) {
          if ([401, 403, 404, 409].includes((e as { status?: number })?.status ?? 0)) throw e;
          break; // Missing previews are explicitly marked in the editor.
        }
      }
      if (attempt === sequence.current) open({ data, geometry });
    } catch (e) {
      if (attempt === sequence.current) fail(describeError(e));
    } finally {
      if (attempt === sequence.current) loading(false);
    }
  }
  const close = () => {
    sequence.current++;
    onClose();
  };
  if (project)
    return (
      <Planner
        {...project}
        active={active}
        onBack={() => {
          open(undefined);
          setPage(1);
          void plans.refetch();
        }}
      />
    );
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
              <Button size="small" disabled={orders.data?.data.length !== 50} onClick={() => changePage(orderPage + 1)}>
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

function Planner({ data, geometry, active, onBack }: OpenProject & { active: boolean; onBack: () => void }) {
  const [session] = useState(() => new SheetSession(data.plan));
  const port = useRef<MessagePort>();
  const [draft, setDraft] = useState<SheetState>(),
    [busy, loading] = useState(false),
    [error, fail] = useState('');
  const [name, rename] = useState(
    () => data.plan?.name ?? ('Раскрой ' + data.source.orders.map((o) => o.name).join(', ')).slice(0, 100)
  );
  const [saved, remember] = useState({ name, state: '' });
  const dirty = !data.stale && !!draft && (name !== saved.name || JSON.stringify(draft) !== saved.state);
  useEffect(() => () => port.current?.close(), []);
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
    port.current = port1;
    let ready = false,
      first = true;
    port1.onmessage = ({ data: m }) => {
      if (!ready && m?.type === 'ready') {
        ready = true;
        const { orders, profiles } = data.source;
        const preferred = profiles.findIndex((p) => p.name === lastProfile());
        port1.postMessage({ orders, profiles, geometry, state: data.state, preferred: Math.max(preferred, 0) });
      } else if (ready && m?.type === 'draft' && m.state?.format === 1 && Array.isArray(m.state.docs)) {
        // PostgreSQL JSONB changes object key order. Compare subsequent edits
        // against the rehydrated draft emitted by this exact editor instance.
        if (first && data.state) remember((saved) => ({ ...saved, state: JSON.stringify(m.state) }));
        first = false;
        setDraft(m.state);
      }
    };
    frame.contentWindow?.postMessage('cad-sheet-init', '*', [port2]);
  }
  async function save() {
    if (!draft || session.sending || data.stale) return;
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
  function back() {
    if (!dirty && !session.pending) return onBack();
    Modal.confirm({
      title: 'Выйти из проекта?',
      content: session.pending
        ? 'Сохранение не подтверждено. Повторите его перед выходом.'
        : 'Несохранённые изменения будут потеряны.',
      okText: 'Выйти',
      cancelText: 'Остаться',
      onOk: onBack,
    });
  }
  const missing = data.source.orders
    .flatMap((o) => o.details)
    .filter((d) => d.milling && d.milling !== 'Без фрезеровки' && !geometry[d.id]).length;
  return createPortal(
    <div className="cad-sheet-host" hidden={!active}>
      <header>
        <Button size="small" onClick={back} disabled={busy}>
          К проектам
        </Button>
        <Input
          size="small"
          aria-label="Название проекта"
          maxLength={100}
          value={name}
          onChange={(e) => rename(e.target.value)}
          disabled={data.stale}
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
        {missing > 0 && (
          <span title="Для этих позиций доступны только габариты. Проверьте соответствия в CAD.">
            Без эскиза · {missing}
          </span>
        )}
        <span role="alert">{error}</span>
        <Button
          size="small"
          type="primary"
          disabled={data.stale || !draft || (!session.pending && !name.trim())}
          loading={busy}
          onClick={() => void save()}
        >
          {session.pending && !busy ? 'Повторить сохранение' : 'Сохранить'}
        </Button>
      </header>
      <iframe title="Проект раскроя CAD" sandbox="allow-scripts" srcDoc={src} onLoad={(e) => connect(e.currentTarget)} />
    </div>,
    document.body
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
