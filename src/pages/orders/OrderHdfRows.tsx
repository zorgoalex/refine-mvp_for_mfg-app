import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import React, { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import Dropdown from 'antd/es/dropdown';
import { Link } from 'react-router-dom';
import { currentPreferencesUserId } from '../../api/profileApi';
import { authSession } from '../../api/authSession';
import { formatNumber } from '../../utils/numberFormat';
import { OrderCutBreakdown, OrderCutColumn } from './OrderCutColumn';
import { coverageLabels, hdfOverview, matchesCoverage, repeatHint, type CoverageState, type HdfCoverage } from './hdfCoverage';
import { cutJobDeepLink, cutJobVersionLabel } from './cutColumnHelpers';
import { hdfCellText, hdfNumber, hdfStatus, type HdfRow } from './hdfDetailRows';
import './OrderHdfRows.css';

export function useHdfOnly(orderId: number | undefined, hasRows: boolean, blocked = false) {
  const user = useSyncExternalStore(authSession.subscribe, currentPreferencesUserId, () => null);
  const scope = `${user}:${orderId}`;
  const [selected, select] = React.useState<string>();
  const only = selected === scope && hasRows && !blocked;
  React.useEffect(() => {
    if (!only) select(undefined);
  }, [only, scope]);
  const button = (pending = false) => hasRows && (
    <button type="button" className="order-hdf-only" aria-pressed={only}
      disabled={blocked || pending}
      title={pending ? 'Подтвердите или отмените выделение' : blocked ? 'Завершите правку или снимите выбор позиций без ХДФ'
        : only ? 'Вернуть все позиции и прежнее раскрытие' : 'Показать и раскрыть только позиции с ХДФ'}
      onClick={() => select(only ? undefined : scope)}
    >Только ХДФ</button>
  );
  return { only, button };
}

interface Props {
  orderId?: number;
  rows: Map<string, HdfRow>;
  columns: readonly { key?: React.Key }[];
  selectionWidth: number;
  canLinkBazis: boolean;
  mobile?: boolean;
  canViewCut?: boolean;
  only?: boolean;
}

function readExpanded(key: string | null) {
  try {
    const ids = key && JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set<number>(Array.isArray(ids) ? ids.filter(Number.isSafeInteger) : []);
  } catch {
    return new Set<number>();
  }
}

// View and edit can stay mounted at the same time. Only store saved source
// detail IDs, never row indexes, draft keys or order data.
function expansionStore(key: string | null) {
  const event = `order-hdf-change:${key}`;
  let notifyView = () => {};
  let snapshot = { saved: readExpanded(key), drafts: new Set<string>() };
  return {
    snapshot: () => snapshot,
    subscribe(notify: () => void) {
      function refresh(e?: Event) {
        if (e instanceof CustomEvent && e.detail === snapshot.saved) return;
        snapshot = { ...snapshot, saved: readExpanded(key) };
        notify();
      }
      function onStorage(e: StorageEvent) {
        if (e.key === key || e.key === null) refresh();
      }
      notifyView = notify;
      if (!key) return () => { notifyView = () => {}; };
      window.addEventListener('storage', onStorage);
      window.addEventListener(event, refresh);
      return () => {
        notifyView = () => {};
        window.removeEventListener('storage', onStorage);
        window.removeEventListener(event, refresh);
      };
    },
    save(next: typeof snapshot) {
      snapshot = next;
      notifyView();
      if (!key) return;
      try {
        if (next.saved.size) localStorage.setItem(key, JSON.stringify([...next.saved]));
        else localStorage.removeItem(key);
        window.dispatchEvent(new CustomEvent(event, { detail: next.saved }));
      } catch {
        // Storage can be disabled. Keep the current table interactive.
      }
    },
  };
}

function useHdfView({ orderId, rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut, only = false }: Props) {
  const user = useSyncExternalStore(authSession.subscribe, currentPreferencesUserId, () => null);
  const key = orderId && user != null ? `order-details:hdf:${user}:${orderId}` : null;
  // The temporary filter starts fully expanded and tracks exceptions in
  // memory. It never writes to the order's saved expansion preference.
  const normal = useMemo(() => expansionStore(key), [key, user, orderId]);
  const temporary = useMemo(() => expansionStore(null), [normal, only]);
  const store = only ? temporary : normal;
  const distribution = useContext(OrderCutColumn);
  const jobs = distribution?.hdfJobs;
  const overview = useMemo(() => hdfOverview(rows, jobs, canLinkBazis), [rows, jobs, canLinkBazis]);
  const showCoverage = !!canViewCut && canLinkBazis;
  const [documentKey, setDocumentKey] = React.useState<string>();
  const related = useMemo(() => {
    const keys = new Set<string>();
    if (!documentKey) return keys;
    for (const [key, row] of rows) {
      const item = overview.items.get(row)!;
      if (item.cnc.jobs.some((j) => documentKey === `job-${j.cutJobId}`)
        || item.sets.some((s) => documentKey === `set-${s.bazisCutSetId}`)) keys.add(key);
    }
    return keys;
  }, [documentKey, overview, rows]);
  React.useEffect(() => setDocumentKey(undefined), [store, rows, columns, jobs]);
  const savedState = useSyncExternalStore(normal.subscribe, normal.snapshot, normal.snapshot);
  const filteredState = useSyncExternalStore(temporary.subscribe, temporary.snapshot, temporary.snapshot);
  const current = only ? filteredState : savedState;
  return useMemo(() => {
    function open(row: HdfRow) {
      const selected = row.detail.detail_id != null
        ? current.saved.has(row.detail.detail_id)
        : current.drafts.has(String(row.detail.temp_id));
      return selected !== only;
    }
    const all = rows.size > 0 && [...rows.values()].every(open);
    function apply(predicate: (row: HdfRow) => boolean, target?: HdfRow) {
      const next = { saved: new Set(current.saved), drafts: new Set(current.drafts) };
      for (const row of target ? [target] : rows.values()) {
        const { detail } = row;
        const selected = predicate(row) !== only;
        if (detail.detail_id != null) {
          if (selected) next.saved.add(detail.detail_id);
          else next.saved.delete(detail.detail_id);
        } else {
          const key = String(detail.temp_id);
          if (selected) next.drafts.add(key);
          else next.drafts.delete(key);
        }
      }
      setDocumentKey(undefined);
      store.save(next);
    }
    function toggle(target?: HdfRow) {
      apply(() => target ? !open(target) : !all, target);
    }
    function expand(group: CoverageState | 'all' | 'close') {
      apply((row) => group === 'all' || (group !== 'close' && matchesCoverage(overview.items.get(row)!, group)));
    }
    return { rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut, all, open, toggle, expand,
      overview, showCoverage, related, setDocumentKey, loading: distribution?.awaitingDistribution };
  }, [rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut, current, store, only, overview, showCoverage, related,
    distribution?.awaitingDistribution]);
}

const View = createContext<ReturnType<typeof useHdfView> | null>(null);

export function OrderHdfRows({ children, ...props }: React.PropsWithChildren<Props>) {
  const value = useHdfView(props);
  return <View.Provider value={value}>{children}</View.Provider>;
}

function Toggle({ row, children }: React.PropsWithChildren<{ row?: HdfRow }>) {
  const view = useContext(View);
  if (!view?.rows.size) return null;
  const expanded = row ? view.open(row) : view.all;
  const action = expanded ? 'Свернуть' : 'Развернуть';
  const label = row ? `${action} ХДФ позиции №${row.detail.detail_number}` : `${action} все строки ХДФ`;
  return (
    <button
      type="button" className="order-hdf-toggle" aria-expanded={expanded} aria-label={label} title={label}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => { e.stopPropagation(); view.toggle(row); }}
    >
      {expanded ? <MinusOutlined /> : <PlusOutlined />}
      {children}
    </button>
  );
}

export function HdfHeader() {
  const view = useContext(View);
  if (!view?.rows.size) return null;
  const { counts, quantity, area, withArea, excess } = view.overview;
  const total = view.rows.size;
  const groups: CoverageState[] = view.showCoverage
    ? ['excess', 'partial', 'none', 'stale', 'pending', 'unknown', 'exact']
    : ['stale', 'pending'];
  const summary = `${total} поз. · ${quantity} шт. · ${formatNumber(area, 2)} м²`;
  const groupName = (group: CoverageState) => group === 'unknown' && view.loading ? 'Загрузка…' : coverageLabels[group];
  const hint = [
    summary, withArea < total && `Площадь по актуальным расчётам (${withArea} из ${total})`,
    ...groups.map((group) => `${groupName(group)} — ${counts[group]}`),
    excess > 0 && view.showCoverage && `Сверх ${excess} шт. по документам. ${repeatHint}`,
  ].filter(Boolean).join('\n');
  return (
    <span className="order-hdf-header" title={hint}>
      <span className="order-hdf-heading">ХДФ <Toggle />
        <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <Dropdown trigger={['click']} menu={{
            onClick: ({ key, domEvent }) => {
              domEvent.stopPropagation();
              view.expand(key as CoverageState | 'all' | 'close');
            },
            items: [
              { key: 'info', disabled: true, label: <span>{summary}{withArea < total && <small><br />Площадь по актуальным расчётам ({withArea})</small>}</span> },
              { key: 'all', label: 'Раскрыть все' }, { key: 'close', label: 'Свернуть все' },
              { type: 'divider' },
              ...groups.map((group) => ({
                key: group, disabled: !counts[group],
                label: <span className="order-hdf-menu-item">
                  <i className="order-hdf-dot" data-state={group} />
                  {groupName(group)}{group === 'excess' && excess > 0 ? ` (+${excess} шт.)` : ''}
                  <b>{counts[group]}</b>
                </span>,
              })),
            ],
          }}>
            <button type="button" className="order-hdf-menu" aria-label="Раскрыть ХДФ по состоянию" aria-haspopup="menu">▾</button>
          </Dropdown>
        </span>
      </span>
      {view.showCoverage && <span className="order-hdf-counter" aria-label={hint}>
        {view.loading ? 'Загрузка…' : counts.unknown === total ? 'Нет данных' : `По плану ${counts.exact} из ${total}`}
        {excess > 0 && <strong className="order-cut-excess"> +{excess}</strong>}
      </span>}
    </span>
  );
}

export function HdfCell({ rowKey, withQuantity = false, editable }: {
  rowKey: React.Key; withQuantity?: boolean; editable?: boolean;
}) {
  const view = useContext(View);
  const row = view?.rows.get(String(rowKey));
  if (!row) return view && !view.mobile ? <>—</> : null;
  const status = hdfStatus(row);
  const item = view.overview.items.get(row)!;
  const marker = view.showCoverage && (
    <span className="order-hdf-mark" title={item.hint} aria-label={item.hint} role="img">
      <i className="order-hdf-dot" data-state={item.excess ? 'excess' : item.state} />
      {item.excess > 0 && <strong className="order-cut-excess">+{item.excess}</strong>}
    </span>
  );
  const parameter = row.detail.hdf_parameter_override_mm;
  const summary = (
    <span className="order-detail-hdf-cell" title={hdfCellText(row, parameter, withQuantity) ?? ''}>
      <span className={status ? 'order-detail-hdf-cell--status' : 'order-detail-hdf-cell__size'}>
        {hdfCellText(row, parameter)}
      </span>
      {!status && withQuantity && <span>{hdfNumber(row.quantity)} шт.</span>}
    </span>
  );
  // In the spreadsheet, double-clicking the value still edits the parameter.
  if (editable) return <span className="order-hdf-heading"><Toggle row={row} />{summary}{marker}</span>;
  return <Toggle row={row}>{summary}{marker}</Toggle>;
}

function cutLinks(
  row: HdfRow,
  view: NonNullable<React.ContextType<typeof View>>,
  distribution: React.ContextType<typeof OrderCutColumn>,
) {
  const part = row.part;
  if (!part) return {};
  const hasCut = view.mobile ? view.canViewCut : view.columns.some((column) => column.key === 'cut_job');
  const hasBazis = view.canLinkBazis && (view.mobile || view.columns.some((column) => column.key === 'bazis_cut_sets'));
  const item = view.overview.items.get(row)!;
  const sets = hasBazis ? item.sets : undefined;
  // Only an open HDF row gets a breakdown. The regular column's +/- controls ordinary details.
  const jobs = hasCut ? distribution?.hdfJobs?.get(part.order_hdf_detail_id) : undefined;
  let cut: React.ReactNode;
  if (jobs?.length) {
    cut = <OrderCutBreakdown row={item.cnc} combined={item.known && item.setCount > 0} missingLabel="Без ЧПУ" />;
  } else if (hasCut && distribution?.awaitingDistribution) {
    cut = <span className="order-cut-note">Загрузка…</span>;
  } else if (hasCut && !distribution?.hdfJobs && part.cut_job) {
    // Older servers may supply the internal ID instead of a display number.
    const number = cutJobVersionLabel(part.cut_job);
    cut = <Link to={cutJobDeepLink(part.cut_job)}>{number === String(part.cut_job.cutJobId) ? '—' : number}</Link>;
  }
  if (hasCut && distribution?.isError) {
    cut = <>{cut}<span className="order-cut-note">Нет данных</span></>;
  }
  const bazis = sets?.length ? (
    <div className="order-cut-breakdown">
      {item.known && sets.length > 1 && <div className="order-cut-total">Базис · {item.setCount} шт.</div>}
      {sets.map((set) => (
        <div className="order-cut-entry" key={set.bazisCutSetId}>
          <Link className="order-cut-pair" data-hdf-document={`set-${set.bazisCutSetId}`} to={`/bazis-cut/${set.bazisCutSetId}`}>
            <span className={set.excess ? 'order-cut-excess' : undefined}>{set.name?.trim() || 'Набор Базис-раскроя'}</span>
            {set.quantity != null && <span>{set.quantity} шт.</span>}
          </Link>
          {set.cutEnabled === false && <span className="order-cut-note">Не кроить</span>}
          {set.excess > 0 && <span className="order-cut-excess">Сверх {set.excess} шт.</span>}
        </div>
      ))}
    </div>
  ) : null;
  return { cut, bazis };
}

function HdfBalance({ item }: { item: HdfCoverage }) {
  if (!item.known) return null;
  return (
    <span className="order-hdf-balance" title={item.hint}>
      {item.stale && <small>Прежний план</small>}
      <b>{item.balance}</b>
      {item.cnc.assigned > 0 && item.setCount > 0 && <span>{item.split}</span>}
      {item.message && <span className={item.excess ? 'order-cut-excess' : undefined}>{item.message}</span>}
      {item.excess > 0 && <small>{Number(item.row.detail.production_round) > 1
        ? 'Переделка основной позиции' : 'Возможен повтор'}</small>}
    </span>
  );
}

// A sibling tr follows its parent through Ant sorting, grouping and paging.
// It has no data-row-key, selection handlers, editors or contribution to totals.
export function HdfChildRow({ rowKey }: { rowKey?: React.Key }) {
  const view = useContext(View);
  const distribution = useContext(OrderCutColumn);
  const row = view?.rows.get(String(rowKey));
  if (!view || !row || !view.open(row)) return null;
  const status = hdfStatus(row);
  const material = row.part?.hdf_sheet_material_name?.trim() || 'ХДФ';
  const { cut, bazis } = cutLinks(row, view, distribution);
  const item = view.overview.items.get(row)!;
  const balance = view.showCoverage ? <HdfBalance item={item} /> : null;
  const related = view.related.has(String(rowKey));
  const selectDocument = (target: EventTarget) =>
    view.setDocumentKey((target as Element).closest<HTMLElement>('[data-hdf-document]')?.dataset.hdfDocument);
  const events = {
    onMouseOver: (event: React.MouseEvent) => selectDocument(event.target),
    onMouseLeave: () => view.setDocumentKey(undefined),
    onFocus: (event: React.FocusEvent) => selectDocument(event.target),
    onBlur: () => view.setDocumentKey(undefined),
  };
  const values: Record<string, React.ReactNode> = {
    detail_number: <span className="order-hdf-branch">↳</span>,
    detail_name: row.detail.detail_name || '—',
    height: hdfNumber(row.heightMm),
    width: hdfNumber(row.widthMm),
    quantity: hdfNumber(row.quantity),
    area: status ? '—' : formatNumber(row.areaM2, 2),
    hdf_parameter_override_mm: <>{status || 'ХДФ'}{balance}</>,
    material, sheet_material_type_id: material,
    production_status_id: row.part?.production_status_name || '—',
    cut_job: cut || '—',
    bazis_cut_sets: bazis || '—',
    actions: null,
  };
  if (view.mobile) return (
    <div className="order-hdf-mobile" data-related={related || undefined} {...events}>
      <strong>{material}</strong> · {values.height} × {values.width} мм · {values.quantity} шт.
      {status && <div>{status}</div>}
      {balance}
      {cut && <div>Раскрой {cut}</div>}
      {bazis && <div>Базис-раскрой {bazis}</div>}
    </div>
  );
  return (
    <tr className="order-hdf-child" data-related={related || undefined} {...events} aria-label={`ХДФ позиции №${row.detail.detail_number}`}>
      {view.selectionWidth > 0 && <td className="ant-table-cell" style={{ position: 'sticky', left: 0, zIndex: 1 }} />}
      {view.columns.map((column) => {
        const name = String(column.key);
        return (
          <td className="ant-table-cell" key={name} data-hdf-column={name}
            style={name === 'detail_number' ? { position: 'sticky', left: view.selectionWidth, zIndex: 1 }
              : name === 'actions' ? { position: 'sticky', right: 0, zIndex: 1 } : undefined}>
            {name in values ? values[name] : '—'}
          </td>
        );
      })}
    </tr>
  );
}

export const HdfBodyRow = React.forwardRef<HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement> & { 'data-row-key'?: React.Key }
>((props, ref) => {
  const view = useContext(View);
  const key = props['data-row-key'];
  const related = view?.related.has(String(key));
  return (
    <>
      <tr ref={ref} {...props} data-hdf-related={related || undefined} />
      <HdfChildRow rowKey={key} />
    </>
  );
});
HdfBodyRow.displayName = 'HdfBodyRow';
