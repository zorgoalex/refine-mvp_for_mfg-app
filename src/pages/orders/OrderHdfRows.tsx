import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import React, { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { currentPreferencesUserId } from '../../api/profileApi';
import { authSession } from '../../api/authSession';
import { formatNumber } from '../../utils/numberFormat';
import { OrderCutBreakdown, OrderCutColumn } from './OrderCutColumn';
import { hdfCutBalance } from './useOrderCutColumn';
import { cutJobDeepLink } from './cutColumnHelpers';
import { hdfCellText, hdfNumber, hdfStatus, type HdfRow } from './hdfDetailRows';
import './OrderHdfRows.css';

interface Props {
  orderId?: number;
  rows: Map<string, HdfRow>;
  columns: readonly { key?: React.Key }[];
  selectionWidth: number;
  canLinkBazis: boolean;
  mobile?: boolean;
  canViewCut?: boolean;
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

function useHdfView({ orderId, rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut }: Props) {
  const user = useSyncExternalStore(authSession.subscribe, currentPreferencesUserId, () => null);
  const key = orderId && user != null ? `order-details:hdf:${user}:${orderId}` : null;
  const store = useMemo(() => expansionStore(key), [key]);
  const current = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return useMemo(() => {
    function open(row: HdfRow) {
      return row.detail.detail_id != null
        ? current.saved.has(row.detail.detail_id)
        : current.drafts.has(String(row.detail.temp_id));
    }
    const all = rows.size > 0 && [...rows.values()].every(open);
    function toggle(target?: HdfRow) {
      // A draft change can temporarily hide other positions. Preserve their
      // choices until the edit is either saved or cancelled.
      const next = { saved: new Set(current.saved), drafts: new Set(current.drafts) };
      const expand = target ? !open(target) : !all;
      for (const { detail } of target ? [target] : rows.values()) {
        if (detail.detail_id != null) {
          if (expand) next.saved.add(detail.detail_id);
          else next.saved.delete(detail.detail_id);
        } else {
          const key = String(detail.temp_id);
          if (expand) next.drafts.add(key);
          else next.drafts.delete(key);
        }
      }
      store.save(next);
    }
    return { rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut, all, open, toggle };
  }, [rows, columns, selectionWidth, canLinkBazis, mobile, canViewCut, current, store]);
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
  return view?.rows.size ? <span className="order-hdf-heading">ХДФ <Toggle /></span> : null;
}

export function HdfCell({ rowKey, withQuantity = false, editable }: {
  rowKey: React.Key; withQuantity?: boolean; editable?: boolean;
}) {
  const view = useContext(View);
  const row = view?.rows.get(String(rowKey));
  if (!row) return view && !view.mobile ? <>—</> : null;
  const status = hdfStatus(row);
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
  if (editable) return <span className="order-hdf-heading"><Toggle row={row} />{summary}</span>;
  return <Toggle row={row}>{summary}</Toggle>;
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
  const sets = hasBazis ? part.bazis_cut_sets : undefined;
  // Only an open HDF row gets a breakdown. The regular column's +/- controls ordinary details.
  const jobs = hasCut ? distribution?.hdfJobs?.get(part.order_hdf_detail_id) : undefined;
  let cut: React.ReactNode;
  if (jobs?.length) {
    const balance = hdfCutBalance(row.quantity, jobs);
    cut = <OrderCutBreakdown row={balance} missingLabel="Без ЧПУ" />;
  } else if (hasCut && distribution?.awaitingDistribution) {
    cut = <span className="order-cut-note">Загрузка…</span>;
  } else if (hasCut && !distribution?.hdfJobs && part.cut_job) {
    // Older servers only supply a named reference. Its cutNumber may be an internal ID.
    cut = <Link to={cutJobDeepLink(part.cut_job)}>{part.cut_job.name?.trim() || 'Задание ЧПУ'}</Link>;
  }
  if (hasCut && distribution?.isError) {
    cut = <>{cut}<span className="order-cut-note">Нет данных</span></>;
  }
  const bazis = sets?.length ? (
    <div className="order-cut-breakdown">
      {sets.map((set) => (
        <div className="order-cut-entry" key={set.bazisCutSetId}>
          <Link className="order-cut-pair" to={`/bazis-cut/${set.bazisCutSetId}`}>
            <span>{set.name?.trim() || 'Набор Базис-раскроя'}</span>
            {set.quantity != null && <span>{set.quantity} шт.</span>}
          </Link>
        </div>
      ))}
    </div>
  ) : null;
  return { cut, bazis };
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
  const values: Record<string, React.ReactNode> = {
    detail_number: <span className="order-hdf-branch">↳</span>,
    detail_name: row.detail.detail_name || '—',
    height: hdfNumber(row.heightMm),
    width: hdfNumber(row.widthMm),
    quantity: hdfNumber(row.quantity),
    area: status ? '—' : formatNumber(row.areaM2, 2),
    hdf_parameter_override_mm: status || 'ХДФ',
    material, sheet_material_type_id: material,
    production_status_id: row.part?.production_status_name || '—',
    cut_job: cut || '—',
    bazis_cut_sets: bazis || '—',
    actions: null,
  };
  if (view.mobile) return (
    <div className="order-hdf-mobile">
      <strong>{material}</strong> · {values.height} × {values.width} мм · {values.quantity} шт.
      {status && <div>{status}</div>}
      {cut && <div>Раскрой {cut}</div>}
      {bazis && <div>Базис-раскрой {bazis}</div>}
    </div>
  );
  return (
    <tr className="order-hdf-child" aria-label={`ХДФ позиции №${row.detail.detail_number}`}>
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
>((props, ref) => (
  <>
    <tr ref={ref} {...props} />
    <HdfChildRow rowKey={props['data-row-key']} />
  </>
));
HdfBodyRow.displayName = 'HdfBodyRow';
