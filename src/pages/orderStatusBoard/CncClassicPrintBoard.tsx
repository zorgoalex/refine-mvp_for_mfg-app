import type React from 'react';
import type { OrderStatusBoardCard } from '../../api/types/orderStatusBoardApi.types';
import type {
  CncTelegramBathCard,
  CncTelegramBazisCutSetCard,
  CncTelegramPacket,
} from '../../api/types/cncTelegramApi.types';
import {
  isCncBathColumnKey,
  isCncOrderColumnKey,
  type CncCardDisplayMode,
  type CncTelegramTodayDisplayColumnKey,
} from './model';
import {
  CNC_ORDER_DETAILS_SEPARATOR,
  formatCncBathCardCutNumber,
  formatStatusBoardOrderNumber,
  formatArea,
  cncColumnDisplayTitle,
  buildCncColumnTotals,
  buildCncOrderSummaries,
  formatCncPacketCompactNumber,
  type CncTelegramTodayDisplayColumn,
  type CncColumnTotals,
} from './cncBoardModel';

interface CncTelegramPrintBoardProps {
  columns: CncTelegramTodayDisplayColumn[];
  displayMode: CncCardDisplayMode;
  printDate: string;
}

type CncPrintCard =
  | { kind: 'packet'; packet: CncTelegramPacket }
  | { kind: 'bath'; bath: CncTelegramBathCard }
  | { kind: 'bazis-cut'; bazisCutSet: CncTelegramBazisCutSetCard }
  | { kind: 'order'; order: OrderStatusBoardCard };

interface CncPrintColumn {
  key: CncTelegramTodayDisplayColumnKey;
  title: string;
  total: number;
  totals: CncColumnTotals;
  cards: CncPrintCard[];
}

export const CncTelegramPrintBoard: React.FC<CncTelegramPrintBoardProps> = ({
  columns,
  displayMode,
  printDate,
}) => {
  const printColumns: CncPrintColumn[] = columns.map((column) => {
    const cards: CncPrintCard[] = isCncOrderColumnKey(column.key)
      ? (column.orderCards ?? []).map((entry) => ({
          kind: 'order' as const,
          order: entry.card,
        }))
      : isCncBathColumnKey(column.key)
        ? column.baths.map((bath) => ({ kind: 'bath', bath }))
        : [
            ...(column.bazisCutSets ?? []).map((bazisCutSet) => ({
              kind: 'bazis-cut' as const,
              bazisCutSet,
            })),
            ...column.packets.map((packet) => ({ kind: 'packet' as const, packet })),
          ];
    return {
      key: column.key,
      title: cncColumnDisplayTitle(column),
      total: column.total,
      totals: buildCncColumnTotals(column, null, null),
      cards,
    };
  });
  const rowCount = Math.max(
    0,
    ...printColumns.map((column) => column.cards.length),
  );

  return (
    <section
      className={`cnc-print-board cnc-print-board--${displayMode}`}
      aria-label="Печатная версия МДФ-доски"
    >
      <header className="cnc-print-board__title">
        <strong>МДФ-работы</strong>
        <span>{printDate}</span>
      </header>
      <table>
        <thead>
          <tr>
            {printColumns.map((column) => (
              <th key={column.key} scope="col">
                <div className="cnc-print-board__column-title">
                  <span>{column.title}</span>
                  <b>{column.total}</b>
                </div>
                <small>
                  {column.totals.details} дет. · {formatArea(column.totals.areaM2)}
                  {column.totals.otherDetails ? ` +${column.totals.otherDetails} не МДФ` : ''}
                </small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rowCount }, (_, rowIndex) => (
            <tr key={rowIndex}>
              {printColumns.map((column) => (
                <td key={column.key}>
                  {column.cards[rowIndex] ? (
                    <CncTelegramPrintCard
                      card={column.cards[rowIndex]}
                      displayMode={displayMode}
                    />
                  ) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

const CncTelegramPrintCard: React.FC<{
  card: CncPrintCard;
  displayMode: CncCardDisplayMode;
}> = ({ card, displayMode }) => {
  if (displayMode === 'minimal') {
    const numberOnly = card.kind === 'order'
      ? formatStatusBoardOrderNumber(card.order)
      : card.kind === 'bath'
        ? formatCncBathCardCutNumber(card.bath)
        : card.kind === 'bazis-cut'
          ? `БР-${card.bazisCutSet.bazisCutSetId}`
          : formatCncPacketCompactNumber(card.packet);
    return (
      <div className="cnc-print-card cnc-print-card--minimal">
        <strong className="cnc-print-card__minimal-number">{numberOnly}</strong>
      </div>
    );
  }

  if (card.kind === 'order') {
    return (
      <div className="cnc-print-card cnc-print-card--order">
        <strong className="cnc-print-card__order-number">
          {formatStatusBoardOrderNumber(card.order)}
        </strong>
        <span className="cnc-print-card__client">
          {card.order.clientName || 'Клиент не указан'}
        </span>
      </div>
    );
  }

  const bathCutNumber = card.kind === 'bath' ? formatCncBathCardCutNumber(card.bath) : null;
  const summaries = buildCncOrderSummaries(
    card.kind === 'bath'
      ? card.bath.items
      : card.kind === 'bazis-cut'
        ? card.bazisCutSet.items
        : card.packet.items,
  );
  return (
    <div className={`cnc-print-card${card.kind === 'bath' ? ' cnc-print-card--bath' : ''}`}>
      {card.kind === 'packet' && card.packet.cuttingSequenceNo != null && (
        <div className="cnc-print-card__sequence-row">
          <strong className="cnc-print-card__sequence">
            <span className="cnc-print-card__sequence-sign">№</span>
            {card.packet.cuttingSequenceNo}
          </strong>
        </div>
      )}
      <div className="cnc-print-card__summaries">
        {summaries.length > 0 ? summaries.map((summary) => (
          <div className="cnc-print-card__summary" key={summary.orderName}>
            <strong>{summary.orderName}</strong>
            <span className="cnc-order-details-separator" aria-hidden="true">
              {CNC_ORDER_DETAILS_SEPARATOR}
            </span>
            <span>{summary.details} дет.</span>
          </div>
        )) : (
          <strong className="cnc-print-card__order-number">Без заказа</strong>
        )}
      </div>
      {card.kind === 'bath' && (
        <span
          className="cnc-print-card__bath-cut-number"
          aria-label={`Номер карты раскроя ${bathCutNumber}`}
        >
          {bathCutNumber}
        </span>
      )}
      {card.kind === 'bazis-cut' && (
        <span className="cnc-print-card__bath-cut-number">
          БР-{card.bazisCutSet.bazisCutSetId} · {card.bazisCutSet.name}
        </span>
      )}
    </div>
  );
};
