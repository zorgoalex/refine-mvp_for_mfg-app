import { CadCutters } from '../CadCutters';
import { useCadDesktop } from '../OrderNavigation';
import { useOptionalUiVariant } from '../../../ui-variant/UiVariantProvider';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, Input } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { authSession } from '../../../api/authSession';
import { ordersApi } from '../../../api/ordersApi';
import { cadApi } from '../../../api/cadApi';
import { parameterText, orderDrawings, previewDrawings, type OrderSource, type DrawingRow } from './orderDrawings';
import type { CadCatalog } from '@shared/cad-api';
import type { CadVariant } from '@shared/cad-workspace';
import { levelLabel } from '@shared/cad-bindings';
import BindingDialog from './BindingDialog';
import './sheets.css';

type ProjectMenu = {
  orders: { id: number; name: string }[];
  index: number;
  checked: string[];
  focus: (index: number) => void;
};
type Props = {
  memory?: React.MutableRefObject<{ user: ReturnType<typeof cadUser>; search: string; page: number } | undefined>;
  initial?: number;
  project?: ProjectMenu;
  select?: (id?: number) => void;
  selected?: number;
  mappingRevision?: number;
  readOnly?: boolean;
  onBound?: () => void;
};
export function cadUser() {
  return authSession.getUser()?.id ?? 'anon';
}

export default function CadDirectory(props: Props) {
  return <Directory key={cadUser()} {...props} />;
}
function Directory({ memory, initial, project, selected, select, mappingRevision, readOnly, onBound }: Props) {
  const variant = useOptionalUiVariant()?.variant;
  const workbench = useCadDesktop() && variant === 'workbench';
  const [local, setLocal] = useState(initial);
  const current = project ? selected : local;
  const choose = select ?? setLocal;
  const previous = memory?.current?.user === cadUser() ? memory.current : undefined;
  const [search, change] = useState(previous?.search ?? '');
  const [page, go] = useState(previous?.page ?? 1);
  const [filter, setFilter] = useState(search.trim());
  React.useLayoutEffect(() => {
    if (memory) memory.current = { user: cadUser(), search, page: filter === search.trim() ? page : 1 };
  }, [memory, search, filter, page]);
  useEffect(() => {
    if (search.trim() === filter) return;
    const timer = setTimeout(() => {
      setFilter(search.trim());
      go(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, filter]);
  const list = useQuery(
    ['cad-all-orders', cadUser(), filter, page, ...(memory ? ['workbench'] : [])],
    () => ordersApi.list({ search: filter, page, pageSize: 50, sortBy: 'orderDate', sortOrder: 'desc' }),
    { retry: false, cacheTime: memory ? 15_000 : 0, staleTime: memory ? 15_000 : 0, refetchOnWindowFocus: false }
  );
  const pages = list.data?.pagination.totalPages ?? 0;
  return (
    <>
      <aside className="cad-directory" aria-label="Заказы ERP">
        {project && (
          <>
            <b>{workbench ? 'Заказы проекта' : 'Листы проекта'} · {project.orders.length}</b>
            <div className="cad-members">
              {project.orders.map((o, i) => {
                const count = project.checked.filter((key) => key.startsWith(i + ':')).length;
                return (
                  <button
                    key={o.id}
                    aria-pressed={!current && project.index === i}
                    onClick={() => {
                      choose(undefined);
                      project.focus(i);
                    }}
                  >
                    № {o.name || '—'}
                    {count > 0 ? ' · ✓ ' + count : ''}
                  </button>
                );
              })}
            </div>
            <Button size="small" onClick={() => (current ? choose(undefined) : choose(project.orders[project.index].id))}>
              {current ? 'К проекту' : 'Детали заказа'}
            </Button>
          </>
        )}
        <b>Все заказы{list.data ? ' · ' + list.data.pagination.total.toLocaleString('ru-RU') : ''}</b>
        <Input
          size="small"
          allowClear
          placeholder="Найти заказ"
          aria-label="Поиск по всем заказам"
          value={search}
          onChange={(e) => change(e.target.value)}
        />
        <div className="cad-order-scroll" key={page + ':' + filter}>
          {list.isError ? (
            <Button onClick={() => void list.refetch()}>Повторить поиск</Button>
          ) : list.isLoading ? (
            'Загрузка…'
          ) : !list.data?.data.length ? (
            'Нет заказов'
          ) : (
            list.data.data.map((o) => (
              <button
                className="cad-order-row"
                key={o.orderId}
                aria-pressed={current === o.orderId}
                onClick={() => choose(o.orderId)}
              >
                <strong>№ {o.orderName || '—'}</strong>
                <time dateTime={o.orderDate}>{o.orderDate?.split('-').reverse().join('.') || '—'}</time>
                <span title="Деталей">{o.partsCount ?? ''}</span>
              </button>
            ))
          )}
        </div>
        <div className="cad-pager">
          <button aria-label="Назад" disabled={page <= 1} onClick={() => go(page - 1)}>
            ‹
          </button>
          <span>
            {page} / {Math.max(pages, 1)}
          </span>
          <button aria-label="Далее" disabled={page >= pages} onClick={() => go(page + 1)}>
            ›
          </button>
        </div>
      </aside>
      {current ? (
        <OrderDetails
          workbench={workbench}
          key={current + ':' + mappingRevision}
          id={current}
          alreadyOpen={current === initial}
          readOnly={readOnly}
          onBound={onBound}
        />
      ) : (
        !project && <div className="cad-order-empty">Выберите заказ слева для просмотра деталей и назначений CAD</div>
      )}
    </>
  );
}

function OrderDetails({
  workbench,
  id,
  alreadyOpen,
  readOnly,
  onBound,
}: {
  workbench: boolean;
  id: number;
  alreadyOpen: boolean;
  readOnly?: boolean;
  onBound?: () => void;
}) {
  const navigate = useNavigate();
  const [data, setData] = useState<OrderSource>();
  const [result, notify] = useState(0);
  const [catalog, setCatalog] = useState<CadCatalog>();
  const [pending, wait] = useState(true);
  const [retry, again] = useState(0);
  const [choice, choose] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    wait(true);
    setData(undefined);
    setCatalog(undefined);
    async function load() {
      const order = await ordersApi.getById(id, { signal: controller.signal });
      if (cancelled || order.header.orderId !== id) return;
      setData({ order });
      const [workspace, project, mappings] = await Promise.all([
        cadApi.workspace(id).catch(() => undefined),
        cadApi.sheetPrepare([id]).catch(() => undefined),
        cadApi.mappings().catch(() => undefined),
      ]);
      if (cancelled) return;
      const variants = workspace?.variants.filter((v) => v.sources.some((s) => s.orderId === id));
      setData({ order, project, mappings, variants });
      if (
        project?.bindingAccess?.individual ||
        variants?.some((v) => v.groups.some((g) => g.orderId === id && g.recipe)) ||
        project?.source.orders.some((o) => o.details.some((d) => d.recipe || d.bindings?.length)) ||
        mappings?.some((m) => m.recipe)
      ) {
        void cadApi
          .catalog()
          .then((value) => {
            if (!cancelled) setCatalog(value);
          })
          .catch(() => {});
      }
    }
    void load()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) wait(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, retry]);
  const choices = data?.variants ?? [];
  const variant = choices.find((v) => v.id === choice);
  return (
    <section className="cad-order-details">
      <div className="cad-detail-tools">
        <strong>Детали заказа № {data?.order.header.orderName || '—'}</strong>
        {choices.length > 0 && (
          <select aria-label="Источник назначений" value={variant?.id ?? ''} onChange={(e) => choose(e.target.value)}>
            <option value="">Для раскроя</option>
            {choices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} · версия {v.version}
              </option>
            ))}
          </select>
        )}
        <Button size="small" disabled={pending} onClick={() => again(retry + 1)}>
          Обновить
        </Button>
        {!alreadyOpen && (
          <Button size="small" type="primary" onClick={() => navigate('/cad/orders/' + id)}>
            Открыть в CAD
          </Button>
        )}
      </div>
      {result > 0 && (
        <span role="status">Назначение обновлено · записей {result}. В новых проектах применяется автоматически.</span>
      )}
      {pending ? (
        <span role="status">Загружаю детали и назначения…</span>
      ) : !data ? (
        <span>Заказ недоступен. Повторите загрузку.</span>
      ) : (
        <>
          {!data.variants && <span>Не удалось проверить сохранённые варианты CAD.</span>}
          {!data.project && !variant && (
            <span role="alert">Назначения для раскроя недоступны. Нажмите «Обновить», чтобы повторить проверку.</span>
          )}
          {!variant && choices.length > 1 && (
            <span>У заказа несколько вариантов. Выберите вариант для просмотра назначений.</span>
          )}
        </>
      )}
      {data && (
        <DetailsTable
          workbench={workbench}
          canEdit={!readOnly && !!data.project?.bindingHash && !!data.project.bindingAccess?.individual}
          done={(count) => {
            notify(count);
            choose('');
            again((n) => n + 1);
            onBound?.();
          }}
          key={variant?.id ?? 'global'}
          data={data}
          catalog={catalog}
          variant={variant}
        />
      )}
    </section>
  );
}
function DetailsTable({
  workbench,
  data,
  catalog,
  variant,
  canEdit,
  done,
}: {
  workbench: boolean;
  canEdit: boolean;
  done: (count: number) => void;
  data: OrderSource;
  catalog?: CadCatalog;
  variant?: CadVariant;
}) {
  const { rows, conflict } = useMemo(() => orderDrawings(data, variant), [data, variant]);
  const [edit, show] = useState<DrawingRow>();
  const [filter, setFilter] = useState('');
  const mills = Array.from(new Set(rows.map((r) => r.milling))).sort((a, b) => a.localeCompare(b, 'ru'));
  const selected = filter.startsWith('=') && !mills.includes(filter.slice(1)) ? '' : filter;
  const visible = rows.filter(({ milling }) => {
    const modern = /^(модерн|modern)$/iu.test(milling.trim());
    return (
      !selected ||
      selected === '=' + milling ||
      (selected === 'modern'
        ? modern
        : selected === 'mill' && !modern && !/^(без фрезеровки|не указана|—|)$/iu.test(milling.trim()))
    );
  });
  const [changed, setChanged] = useState(false);
  const [paths, draw] = useState<Map<DrawingRow, string[]>>();
  useEffect(() => {
    let cancelled = false;
    draw(undefined);
    setChanged(false);
    void previewDrawings(rows, data.project, data.order.header.orderId, variant, () => cancelled).then((p) => {
      if (!cancelled) {
        setChanged(p === null);
        draw(p ?? new Map());
      }
    });
    return () => {
      cancelled = true;
    };
  }, [rows]);
  return (
    <>
      {edit && canEdit && data.project && (
        <BindingDialog
          row={edit}
          project={data.project}
          variant={variant}
          catalog={catalog}
          close={() => show(undefined)}
          done={done}
        />
      )}
      <div className="cad-detail-tools">
        <select aria-label="Фрезеровка заказа" value={selected} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Все фрезеровки</option>
          <option value="mill">С фрезеровкой</option>
          <option value="modern">Модерн</option>
          {mills.map((m) => (
            <option key={m} value={'=' + m}>
              · {m}
            </option>
          ))}
        </select>
        <span>
          {workbench
            ? `Поз. ${new Set(visible.map(r => r.detail.id)).size} из ${new Set(rows.map(r => r.detail.id)).size} · ${visible.reduce((sum, r) => sum + r.quantity, 0)} шт.`
            : `${visible.length} / ${rows.length}`}
        </span>
      </div>
      {changed && <span>Заказ или назначение изменилось. Обновите данные для просмотра эскизов.</span>}
      {conflict && <span>Состав варианта расходится с заказом. Проверьте количество и позиции в редакторе.</span>}
      <div className="cad-order-scroll">
        <table>
          <thead>
            <tr>
              <th>Поз.</th>
              <th>Эскиз</th>
              <th>Размер, мм</th>
              <th>Шт.</th>
              <th>Материал</th>
              <th>Фрезеровка ERP</th>
              <th>{variant ? 'Назначение в варианте' : 'Для раскроя'}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const { detail: d, recipe, group } = row;
              const shape = paths?.get(row);
              const template =
                recipe && catalog?.recipes.find((r) => r.code === recipe.code && r.version === recipe.version);
              return (
                <tr key={group?.id ?? row.drawing?.key ?? d.id}>
                  <td>
                    {d.detailNumber ?? '—'}
                    {row.ordinal && ' · ' + row.ordinal}
                  </td>
                  <td>
                    {shape && (
                      <svg aria-label="Эскиз фрезеровки" viewBox={`-2 -2 ${d.width + 4} ${d.height + 4}`} fill="none">
                        <g transform={`translate(0 ${d.height}) scale(1 -1)`}>
                          <rect width={d.width} height={d.height} stroke="black" vectorEffect="non-scaling-stroke" />
                          {shape.map((path, i) => (
                            <path key={i} d={path} stroke="#135b92" vectorEffect="non-scaling-stroke" />
                          ))}
                        </g>
                      </svg>
                    )}
                  </td>
                  <td>
                    {d.width} × {d.height}
                  </td>
                  <td>{row.quantity}</td>
                  <td>{d.materialName || '—'}</td>
                  <td>{row.milling || '—'}</td>
                  <td>
                    {recipe ? (
                      <>
                        {row.drawing?.layer && levelLabel[row.drawing.layer.level] + ' · '}
                        {template?.display_name || row.drawing?.layer?.title || 'Шаблон CAD'} · {recipe.version}
                        <CadCutters recipe={template} />
                        {Object.keys(recipe.parameters).length > 0 && (
                          <details>
                            <summary>Параметры</summary>
                            {Object.entries(recipe.parameters).map(([field, value]) => (
                              <div key={field}>{parameterText(template, field, value)}</div>
                            ))}
                          </details>
                        )}
                        {!row.warning && !shape && <small>{paths ? 'Эскиз недоступен' : 'Получаю эскиз…'}</small>}
                      </>
                    ) : (
                      !row.warning && '—'
                    )}
                    {canEdit &&
                      !changed &&
                      !row.warning &&
                      !!d.millingTypeId &&
                      (variant
                        ? variant.kind === 'working' && variant.sources.length === 1 && group?.recipe
                        : row.drawing || row.canAssign) && (
                        <Button size="small" type="link" onClick={() => show(row)}>
                          {variant ? 'В раскрой' : 'Назначить'}
                        </Button>
                      )}
                    {row.warning && <small>{row.warning}</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p>В заказе нет деталей</p>}
      </div>
    </>
  );
}
