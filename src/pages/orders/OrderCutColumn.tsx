import { MinusOutlined, PlusOutlined } from '@ant-design/icons';
import React, { createContext, useContext } from 'react';
import { Link } from 'react-router-dom';
import { cutJobDeepLink, cutJobVersionLabel } from './cutColumnHelpers';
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

export function OrderCutCell({ detailId, draftQuantity }: {
  detailId: number;
  draftQuantity?: number | null;
}) {
  const view = useContext(OrderCutColumn);
  const ref = view?.latest?.get(detailId);
  const saved = view?.rows?.get(detailId);
  const row = saved && draftQuantity != null && Number.isSafeInteger(draftQuantity) && draftQuantity > 0 && draftQuantity !== saved.target
    ? orderCutBalances([{ detail_id: detailId, quantity: draftQuantity }], saved.jobs).get(detailId)
    : saved;
  if (view?.expanded && row) return <OrderCutBreakdown row={row} />;

  const excess = ref && row?.jobs.find((j) => j.cutJobId === ref.cutJobId && j.resultNo === ref.resultNo)?.excess;
  const number = ref && cutJobVersionLabel(ref);
  const hint = excess ? `${number}, сверх ${excess} шт.` : undefined;
  return (
    <>
      {ref ? (
        <Link className="order-cut-number" to={cutJobDeepLink(ref)} aria-label={hint} title={hint}>
          <span className={excess ? 'order-cut-excess' : undefined}>{number}</span>
        </Link>
      ) : !view?.expanded ? <span className="order-cut-note">—</span> : null}
      {view?.expanded && <span className="order-cut-note">{view.isError || view.rows ? 'Нет данных' : 'Загрузка…'}</span>}
    </>
  );
}

export function OrderCutBreakdown({ row, missingLabel = 'Без раскроя', combined = false }: {
  row: CutRow; missingLabel?: string; combined?: boolean;
}) {
  const missing = row.target == null ? 0 : row.target - row.assigned;
  const total = combined ? `ЧПУ · ${row.assigned} шт.`
    : row.target == null ? `${row.assigned} шт.`
      : `${row.assigned} из ${row.target}${missing > 0 ? ` · ${missingLabel} ${missing} шт.` : ''}`;
  if (!row.jobs.length) return <span className="order-cut-note" title={total} aria-label={total}>—</span>;

  const columns = row.jobs.map((job) => {
    const number = job.cutNumber?.trim() || '—';
    const hint = [
      `${number} · ${job.quantity} шт.`,
      job.excess > 0 && `Сверх ${job.excess} шт.`,
      !job.inBasket && 'Убрано из корзины, в действующем раскрое деталь ещё есть',
    ].filter(Boolean).join(' · ');
    const documentKey = 'orderHdfDetailId' in job ? `job-${job.cutJobId}` : undefined;
    return { job, number, hint, documentKey };
  });

  return (
    <div className="order-cut-scroll">
      <table className="order-cut-matrix" aria-label={`Распределение по раскроям · ${total}`} title={total}>
        <thead>
          <tr>
            {columns.map(({ job, number, hint, documentKey }) => (
              <th scope="col" key={job.cutJobId}>
                <Link
                  to={cutJobDeepLink(job)}
                  data-hdf-document={documentKey}
                  title={`${hint}\n${total}`}
                  aria-label={hint}
                >
                  <span className={job.excess ? 'order-cut-excess' : undefined}>{number}</span>
                </Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            {columns.map(({ job, documentKey }) => (
              <td key={job.cutJobId} data-hdf-document={documentKey}>{job.quantity}</td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
