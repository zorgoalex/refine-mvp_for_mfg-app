import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import React, { createContext, useContext, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { cutJobDeepLink, cutJobVersionLabel } from './cutColumnHelpers';
import { CutJobVersionLines } from './CutJobVersionLines';
import { orderCutBalances, type CutRow, type useOrderCutColumn } from './useOrderCutColumn';
import './OrderCutColumn.css';

// Both Ant tables memoize column titles and cells. Subscribe to live quantities and refs here
// so the rest of the table can keep its normal shouldCellUpdate behavior.
export const OrderCutColumn = createContext<ReturnType<typeof useOrderCutColumn> | null>(null);

export function OrderCutColumnHeader() {
  const view = useContext(OrderCutColumn);
  if (!view?.available) return <>Раскрой</>;
  const label = view.expanded ? 'Свернуть распределение по раскроям' : 'Показать распределение по раскроям';
  return (
    <span className="order-cut-heading">
      Раскрой
      <button
        type="button"
        aria-label={label}
        aria-expanded={view.expanded}
        title={label}
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); view.toggle(); }}
      >
        {view.expanded ? <MinusOutlined /> : <PlusOutlined />}
      </button>
    </span>
  );
}

export function OrderCutCell({ detailId, nameFontSize, draftQuantity }: {
  detailId: number;
  nameFontSize?: CSSProperties['fontSize'];
  draftQuantity?: number | null;
}) {
  const view = useContext(OrderCutColumn);
  const ref = view?.latest?.get(detailId);
  const saved = view?.rows?.get(detailId);
  const row = saved && draftQuantity != null && Number.isSafeInteger(draftQuantity) && draftQuantity > 0 && draftQuantity !== saved.target
    ? orderCutBalances([{ detail_id: detailId, quantity: draftQuantity }], saved.jobs).get(detailId)
    : saved;
  if (!view?.expanded || !row) {
    const excess = ref && row?.jobs.find((j) => j.cutJobId === ref.cutJobId && j.resultNo === ref.resultNo)?.excess;
    return (
      <>
        {ref ? (
          <Link
            to={cutJobDeepLink(ref)}
            aria-label={excess ? `${cutJobVersionLabel(ref)} ${ref.name}, сверх ${excess} шт.` : undefined}
            title={excess ? `${ref.name} · сверх ${excess} шт.` : ref.name}
            style={{ display: 'inline-block', maxWidth: '100%' }}
          >
            <CutJobVersionLines job={ref} nameFontSize={nameFontSize} excess={excess} />
          </Link>
        ) : !view?.expanded ? '—' : null}
        {view?.expanded && <span className="order-cut-note">{view.isError || view.rows ? 'Нет данных' : 'Загрузка…'}</span>}
      </>
    );
  }

  return <OrderCutBreakdown row={row} />;
}

export function OrderCutBreakdown({ row, missingLabel = 'Без раскроя', combined = false }: {
  row: CutRow; missingLabel?: string; combined?: boolean;
}) {
  const missing = row.target == null ? 0 : row.target - row.assigned;
  return (
    <div className="order-cut-breakdown">
      {row.target != null && row.jobs.length > 0 && (row.jobs.length > 1 || (!combined && missing !== 0)) && (
        <div className="order-cut-total">{combined ? `ЧПУ · ${row.assigned} шт.` : `${row.assigned} из ${row.target}`}</div>
      )}
      {row.jobs.map((job) => (
        <div className="order-cut-entry" key={job.cutJobId}>
          <Link className="order-cut-pair" data-hdf-document={'orderHdfDetailId' in job ? `job-${job.cutJobId}` : undefined}
            to={cutJobDeepLink(job)} title={job.name}>
            <span>
              {job.cutNumber?.trim() || '—'}{' '}
              <span className={job.excess ? 'order-cut-excess' : 'order-cut-name'}>{job.name.trim() || '—'}</span>
            </span>
            <span>{job.quantity} шт.</span>
          </Link>
          {job.excess > 0 && <span className="order-cut-excess">Сверх {job.excess} шт.</span>}
          {!job.inBasket && (
            <span className="order-cut-note" title="В действующем раскрое деталь ещё есть">Убрано из корзины</span>
          )}
        </div>
      ))}
      {!combined && missing > 0 && <div className="order-cut-pair order-cut-missing">{missingLabel} <span>{missing} шт.</span></div>}
      {!row.jobs.length && !missing && '—'}
    </div>
  );
}
