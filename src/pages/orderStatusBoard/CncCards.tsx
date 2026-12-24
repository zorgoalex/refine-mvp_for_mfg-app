import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Tooltip } from '../../ui/tooltipDelay';
import { Button, Tag, Typography } from 'antd';
import {
  CloseOutlined,
  CompressOutlined,
  ExpandOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  PictureOutlined,
} from '@ant-design/icons';
import { UNSAFE_NavigationContext } from 'react-router-dom';
import type {
  CncTelegramBathCard,
  CncTelegramBazisCutSetCard,
  CncTelegramPacket,
} from '../../api/types/cncTelegramApi.types';
import { OrderDeletedTag, ORDER_DELETED_REFERENCE_LINE_CLASS } from '../../components/OrderDeletedTag';
import type { CutSheetLabelCoverage, CutSheetLabelDetailInstance } from '../cut/CutSheetLabelGenerateAction';
import type { LabelCutMapFallbackImage } from '../../api/types/labelsApi.types';
import { cncPacketDisplayCutJobNumber, type CncCardDisplayMode } from './model';
import { useOperationalUi } from '../../ui-operational/OperationalPrimitives';
import { cncPacketHasOtherMaterialMarker, cncBazisCutSetHasOtherMaterial } from './cncDetailedMachine';
import {
  CNC_ORDER_DETAILS_SEPARATOR,
  formatCncBathCardCutNumber,
  formatDateTime,
  buildCncOrderSummaries,
  cncRelationOrderKeys,
  cncRelationCardClassName,
  formatCncPacketCompactNumber,
  type CncRelationCardState,
  type CncOrderSummary,
} from './cncBoardModel';
import { MdfBathDuplicateBadges } from './MdfBathDuplicatesDialog';
import { stopCncCardClickPropagation } from './interaction';
import { CncTelegramSheetImagePreview } from './cncPreviews/CncTelegramSheetImagePreview';
import { CncBathSheetPreview } from './cncPreviews/CncBathSheetPreview';
import { CncBathPdfPreview } from './cncPreviews/CncBathPdfPreview';

const CNC_DETAIL_CONFIDENCE_WARNING_THRESHOLD = 0.8;
const CNC_TOOL_COMMENT_PATTERN = /^(?:T\d+\s*S\d+\s*,?\s*)+$/i;

interface CncOrderSummaryLineProps {
  summary: CncOrderSummary;
  highlightedOrderKeys: ReadonlySet<string> | null;
  onOpenOrder: (orderId: number) => void;
}

const CncOrderSummaryLine: React.FC<CncOrderSummaryLineProps> = ({
  summary,
  highlightedOrderKeys,
  onOpenOrder,
}) => {
  const orderId = summary.orderId;
  const highlighted =
    highlightedOrderKeys !== null &&
    cncRelationOrderKeys(summary.orderName, orderId).some((orderKey) =>
      highlightedOrderKeys.has(orderKey),
    );
  const orderClassName = [
    'cnc-packet-card__summary-order',
    highlighted ? 'cnc-order-number--highlighted' : '',
  ].filter(Boolean).join(' ');

  return (
    <Typography.Text
      className={[
        'cnc-packet-card__summary',
        summary.orderDeleted ? ORDER_DELETED_REFERENCE_LINE_CLASS : '',
      ].filter(Boolean).join(' ')}
    >
      <span className="cnc-packet-card__summary-order-wrap">
        {orderId !== null ? (
          <Button
            type="link"
            className={orderClassName}
            aria-label={`Открыть заказ ${summary.orderName}`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenOrder(orderId);
            }}
          >
            {summary.orderName}
          </Button>
        ) : (
          <span className={orderClassName}>
            {summary.orderName}
          </span>
        )}
        <OrderDeletedTag deleted={summary.orderDeleted} />
      </span>
      <span className="cnc-packet-card__summary-meta">
        <span className="cnc-order-details-separator" aria-hidden="true">
          {CNC_ORDER_DETAILS_SEPARATOR}
        </span>
        {summary.details} дет.
      </span>
    </Typography.Text>
  );
};

interface CncOrderSummariesProps extends Omit<CncOrderSummaryLineProps, 'summary'> {
  label: string;
  summaries: CncOrderSummary[];
}

const CncOrderSummaries: React.FC<CncOrderSummariesProps> = ({ label, summaries, ...lineProps }) => (
  <div className="cnc-packet-card__summaries" aria-label={label}>
    {summaries.map((summary) => (
      <CncOrderSummaryLine key={summary.orderName} summary={summary} {...lineProps} />
    ))}
  </div>
);

interface CncCardItemRow {
  key: string;
  orderId?: number | null;
  orderName: string;
  orderDeleted?: boolean;
  detailNumber: number | null;
  widthMm: number | null;
  heightMm: number | null;
  quantity: number;
  warning?: string | null;
}

interface CncCardItemsTableProps {
  label: string;
  rows: CncCardItemRow[];
  /** Mark the lines of deleted orders. */
  showDeleted?: boolean;
  onOpenOrder: (orderId: number) => void;
}

const CncCardItemsTable: React.FC<CncCardItemsTableProps> = ({ label, rows, showDeleted, onOpenOrder }) => (
  <div className="cnc-packet-card__items" role="table" aria-label={label}>
    <div className="cnc-packet-card__item cnc-packet-card__item--head" role="row">
      <span>Заказ</span>
      <span>Деталь / размер</span>
      <span>Кол.</span>
    </div>
    {rows.map((row) => {
      const { orderId } = row;
      const orderCell = orderId ? (
        <Button
          type="link"
          className="cnc-packet-card__order-link"
          onClick={(event) => {
            event.stopPropagation();
            onOpenOrder(orderId);
          }}
        >
          {row.orderName}
        </Button>
      ) : row.orderName;

      return (
        <div
          className={[
            'cnc-packet-card__item',
            showDeleted && row.orderDeleted ? ORDER_DELETED_REFERENCE_LINE_CLASS : '',
          ].filter(Boolean).join(' ')}
          role="row"
          key={row.key}
        >
          <span>
            {showDeleted ? (
              <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                {orderCell}
                <OrderDeletedTag deleted={row.orderDeleted} />
              </span>
            ) : orderCell}
          </span>
          <span>
            <span>{row.detailNumber ? `#${row.detailNumber}` : '—'}</span>
            <span className="cnc-packet-card__size">{formatCncSize(row.widthMm, row.heightMm)}</span>
          </span>
          <span className="cnc-packet-card__qty">
            {row.quantity}
            {row.warning && (
              <Tooltip title={row.warning}>
                <span className="cnc-packet-card__qty-warning" aria-label={row.warning}>
                  !
                </span>
              </Tooltip>
            )}
          </span>
        </div>
      );
    })}
  </div>
);

interface CncCardDisplayToggleProps {
  visible: boolean;
  standardView: boolean;
  onToggle: () => void;
}

export const CncCardDisplayToggle: React.FC<CncCardDisplayToggleProps> = ({
  visible,
  standardView,
  onToggle,
}) => {
  if (!visible) return null;
  const label = standardView
    ? 'Вернуть компактный вид карточки'
    : 'Показать стандартный вид карточки';

  return (
    <Tooltip title={label}>
      <Button
        type="text"
        className="cnc-card-display-toggle"
        aria-label={label}
        aria-pressed={standardView}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <span className="cnc-card-display-toggle__icons" aria-hidden="true">
          <ExpandOutlined
            className={`cnc-card-display-toggle__icon ${
              standardView
                ? 'cnc-card-display-toggle__icon--hidden'
                : 'cnc-card-display-toggle__icon--visible'
            }`}
          />
          <CompressOutlined
            className={`cnc-card-display-toggle__icon ${
              standardView
                ? 'cnc-card-display-toggle__icon--visible'
                : 'cnc-card-display-toggle__icon--hidden'
            }`}
          />
        </span>
      </Button>
    </Tooltip>
  );
};

interface CncBazisCutSetCardViewProps {
  card: CncTelegramBazisCutSetCard;
  relationState: CncRelationCardState;
  relationsEnabled: boolean;
  highlightEnabled: boolean;
  highlightedOrderKeys: ReadonlySet<string> | null;
  summaryOnly: boolean;
  displayMode: CncCardDisplayMode;
  displayToggleVisible: boolean;
  onToggleDisplay: () => void;
  onSelectRelation: () => void;
  onOpenOrder: (orderId: number) => void;
  onOpenBazisCut: (setId: number) => void;
}

export const CncBazisCutSetCardView = memo<CncBazisCutSetCardViewProps>(({
  card,
  relationState,
  relationsEnabled,
  highlightEnabled,
  highlightedOrderKeys,
  summaryOnly,
  displayMode,
  displayToggleVisible,
  onToggleDisplay,
  onSelectRelation,
  onOpenOrder,
  onOpenBazisCut,
}) => {
  const orderSummaries = buildCncOrderSummaries(card.items);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const minimal = displayMode === 'minimal';
  const otherMaterial = cncBazisCutSetHasOtherMaterial(card);
  const openSet = (event: React.MouseEvent) => {
    event.stopPropagation();
    onOpenBazisCut(card.bazisCutSetId);
  };

  return (
    <div
      className={cncRelationCardClassName(
        [
          'status-board-card cnc-packet-card cnc-bazis-cut-card',
          minimal ? 'cnc-bazis-cut-card--minimal cnc-compact-card' : '',
          summaryOnly ? 'cnc-card--summary-only' : '',
          otherMaterial ? 'cnc-packet-card--other-material' : '',
        ].filter(Boolean).join(' '),
        relationState,
        highlightEnabled,
      )}
      data-cnc-material-kind={otherMaterial ? 'other' : undefined}
      data-cnc-relation-state={highlightEnabled ? relationState : undefined}
      data-cnc-card-view={minimal ? 'minimal' : summaryOnly ? 'compact' : 'standard'}
      data-bazis-cut-set-id={card.bazisCutSetId}
      data-cnc-clickable={relationsEnabled ? 'true' : undefined}
      role={relationsEnabled ? 'button' : undefined}
      tabIndex={relationsEnabled ? 0 : -1}
      onClick={relationsEnabled ? onSelectRelation : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (!relationsEnabled || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        onSelectRelation();
      }}
    >
      {minimal ? (
        <Button
          type="text"
          className="cnc-compact-card__number"
          aria-label={`Открыть Базис-раскрой БР-${card.bazisCutSetId}`}
          onClick={openSet}
        >
          БР-{card.bazisCutSetId}
        </Button>
      ) : (
        <>
      <div className="status-board-card__top">
        <div className="cnc-packet-card__title">
          <CncOrderSummaries
            label="Итоги по ERP-заказам набора"
            summaries={orderSummaries}
            highlightedOrderKeys={highlightedOrderKeys}
            onOpenOrder={onOpenOrder}
          />
        </div>
        <div className="cnc-bazis-cut-card__actions">
          <CncCardDisplayToggle
            visible={displayToggleVisible}
            standardView={!summaryOnly}
            onToggle={onToggleDisplay}
          />
          <Tooltip title={card.name}>
            <Button
              type="text"
              className="cnc-bazis-cut-card__badge"
              aria-label={`Открыть Базис-раскрой БР-${card.bazisCutSetId}`}
              onClick={openSet}
            >
              БР-{card.bazisCutSetId}
            </Button>
          </Tooltip>
        </div>
      </div>
      {!summaryOnly && (
        <>
          <div
            className="cnc-packet-card__tabs cnc-bazis-cut-card__tabs"
            role="group"
            aria-label="Данные Базис-раскроя"
            onClick={stopCncCardClickPropagation}
          >
            <Button
              type="text"
              className="cnc-packet-card__tab"
              icon={<FileTextOutlined />}
              aria-expanded={detailsOpen}
              aria-pressed={detailsOpen}
              onClick={() => setDetailsOpen((current) => !current)}
            >
              {card.itemQuantityTotal} дет.
            </Button>
          </div>

          {detailsOpen && (
            <div
              className="cnc-packet-card__items-panel"
              onClick={stopCncCardClickPropagation}
            >
              <CncCardItemsTable
                label="Детали Базис-раскроя"
                rows={card.items.map((item, index) => ({
                  ...item,
                  key: `${card.bazisCutSetId}:${item.detailId ?? 'manual'}:${index}`,
                }))}
                showDeleted
                onOpenOrder={onOpenOrder}
              />
            </div>
          )}

          <div className="status-board-card__footer">
            <span>Создан</span>
            <span>{formatGmtPlus5Date(card.createdAt)}</span>
          </div>
        </>
      )}
        </>
      )}
    </div>
  );
});
CncBazisCutSetCardView.displayName = 'CncBazisCutSetCardView';

interface CncTelegramPacketCardProps {
  packet: CncTelegramPacket;
  relationState: CncRelationCardState;
  relationsEnabled: boolean;
  highlightEnabled: boolean;
  highlightedOrderKeys: ReadonlySet<string> | null;
  summaryOnly: boolean;
  displayMode: CncCardDisplayMode;
  displayToggleVisible: boolean;
  onToggleDisplay: () => void;
  onSelectRelation: () => void;
  onOpenOrder: (orderId: number) => void;
}

interface PacketLabelDetailBuild {
  detailInstances: CutSheetLabelDetailInstance[];
  labelCoverage: CutSheetLabelCoverage | null;
}

function packetItemLabel(item: CncTelegramPacket['items'][number], fallbackDetailId?: number): string {
  const orderName = item.orderName.trim() || (item.matchOrderId ? String(item.matchOrderId) : 'заказ');
  const detailText = item.detailNumber !== null && item.detailNumber !== undefined
    ? `поз. ${item.detailNumber}`
    : `деталь ${fallbackDetailId ?? item.matchDetailId ?? 'без номера'}`;
  return `${orderName}, ${detailText}`;
}

function normalizedMatchedQuantity(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.trunc(value));
}

function coverageOrNull(
  expectedCount: number,
  includedCount: number,
  issues: CutSheetLabelCoverage['issues'],
): CutSheetLabelCoverage | null {
  return issues.length > 0 ? { expectedCount, includedCount, issues } : null;
}

function buildLabelDetailsFromPacketItems(items: CncTelegramPacket['items']): PacketLabelDetailBuild {
  const nextInstanceByDetailId = new Map<number, number>();
  const instances: CutSheetLabelDetailInstance[] = [];
  const issues: CutSheetLabelCoverage['issues'] = [];
  let expectedCount = 0;
  for (const item of items) {
    const quantity = Math.max(0, Math.trunc(item.quantity || 0));
    if (quantity === 0) continue;
    expectedCount += quantity;
    const detailId = item.matchDetailId;
    if (!Number.isInteger(detailId) || detailId <= 0) {
      issues.push({
        key: `item:${item.packetItemId}`,
        label: packetItemLabel(item),
        expectedQuantity: quantity,
        includedQuantity: 0,
        missingQuantity: quantity,
        reason: 'Строка файла не сопоставлена с деталью заказа.',
      });
      continue;
    }
    const availableQuantity = normalizedMatchedQuantity(item.matchDetailQuantity);
    if (availableQuantity === null) {
      issues.push({
        key: `item:${item.packetItemId}`,
        label: packetItemLabel(item, detailId),
        expectedQuantity: quantity,
        includedQuantity: 0,
        missingQuantity: quantity,
        reason: 'Сопоставленная деталь не найдена в ERP или удалена.',
      });
      continue;
    }
    const firstInstance = nextInstanceByDetailId.get(detailId) ?? 1;
    let includedQuantity = 0;
    for (let offset = 0; offset < quantity; offset += 1) {
      const instance = firstInstance + offset;
      if (instance <= availableQuantity) {
        instances.push({ detailId, instance });
        includedQuantity += 1;
      }
    }
    nextInstanceByDetailId.set(detailId, firstInstance + quantity);
    if (includedQuantity < quantity) {
      issues.push({
        key: `item:${item.packetItemId}`,
        label: packetItemLabel(item, detailId),
        expectedQuantity: quantity,
        includedQuantity,
        missingQuantity: quantity - includedQuantity,
        reason: `В ERP у детали количество ${availableQuantity}, а в файле раскроя экземпляров больше.`,
      });
    }
  }
  return {
    detailInstances: instances,
    labelCoverage: coverageOrNull(expectedCount, instances.length, issues),
  };
}

function buildLabelDetailsFromRepeatedDetailIds(
  detailIds: number[],
  items: CncTelegramPacket['items'],
): PacketLabelDetailBuild {
  const itemByDetailId = new Map<number, CncTelegramPacket['items'][number]>();
  for (const item of items) {
    const detailId = item.matchDetailId;
    if (Number.isInteger(detailId) && detailId > 0 && !itemByDetailId.has(detailId)) {
      itemByDetailId.set(detailId, item);
    }
  }
  const expectedByDetailId = new Map<number, number>();
  const includedByDetailId = new Map<number, number>();
  const nextInstanceByDetailId = new Map<number, number>();
  const instances: CutSheetLabelDetailInstance[] = [];
  let expectedCount = 0;

  for (const detailId of detailIds) {
    if (!Number.isInteger(detailId) || detailId <= 0) continue;
    expectedCount += 1;
    expectedByDetailId.set(detailId, (expectedByDetailId.get(detailId) ?? 0) + 1);
    const instance = nextInstanceByDetailId.get(detailId) ?? 1;
    nextInstanceByDetailId.set(detailId, instance + 1);
    const item = itemByDetailId.get(detailId);
    const availableQuantity = item ? normalizedMatchedQuantity(item.matchDetailQuantity) : undefined;
    if (availableQuantity === null || (availableQuantity !== undefined && instance > availableQuantity)) continue;
    instances.push({ detailId, instance });
    includedByDetailId.set(detailId, (includedByDetailId.get(detailId) ?? 0) + 1);
  }

  const issues: CutSheetLabelCoverage['issues'] = [];
  for (const [detailId, expectedQuantity] of expectedByDetailId.entries()) {
    const includedQuantity = includedByDetailId.get(detailId) ?? 0;
    if (includedQuantity >= expectedQuantity) continue;
    const item = itemByDetailId.get(detailId);
    const availableQuantity = item ? normalizedMatchedQuantity(item.matchDetailQuantity) : null;
    issues.push({
      key: `detail:${detailId}`,
      label: item ? packetItemLabel(item, detailId) : `Деталь ${detailId}`,
      expectedQuantity,
      includedQuantity,
      missingQuantity: expectedQuantity - includedQuantity,
      reason: availableQuantity === null
        ? 'Сопоставленная деталь не найдена в ERP или удалена.'
        : `В ERP у детали количество ${availableQuantity}, а в раскрое экземпляров больше.`,
    });
  }

  return {
    detailInstances: instances,
    labelCoverage: coverageOrNull(expectedCount, instances.length, issues),
  };
}

function cutMapFallbackImageFromPacket(packet: CncTelegramPacket): LabelCutMapFallbackImage | null {
  const storageKey = cncTelegramMediaStorageKey(packet.sheetImageUrl);
  if (!storageKey) return null;
  return {
    packetId: packet.packetId,
    sourceVersion: packet.sourceVersion,
    storageKey,
    contentType: packet.sheetImageContentType,
    sizeBytes: packet.sheetImageSizeBytes,
  };
}

function cncTelegramMediaStorageKey(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  const prefix = '/api/v1/cnc-telegram/media/';
  try {
    const path = imageUrl.startsWith('http://') || imageUrl.startsWith('https://')
      ? new URL(imageUrl).pathname
      : imageUrl.split('?', 1)[0] ?? imageUrl;
    const index = path.indexOf(prefix);
    if (index < 0) return null;
    const encoded = path.slice(index + prefix.length).split('/', 1)[0];
    return encoded ? decodeURIComponent(encoded) : null;
  } catch {
    return null;
  }
}

export const CncTelegramPacketCard = memo<CncTelegramPacketCardProps>(({
  packet,
  relationState,
  relationsEnabled,
  highlightEnabled,
  highlightedOrderKeys,
  summaryOnly,
  displayMode,
  displayToggleVisible,
  onToggleDisplay,
  onSelectRelation,
  onOpenOrder,
}) => {
  const isOperational = useOperationalUi();
  const displayComments = packet.comments.filter((comment) =>
    isCncDisplayComment(comment) && comment.trim() !== (packet.programName ?? '').trim(),
  );
  const orderSummaries = buildCncOrderSummaries(packet.items);
  const otherMaterial = cncPacketHasOtherMaterialMarker(packet);
  const svgCutSheet = packet.svgCutSheets?.[0] ?? null;
  const hasSheetImage = Boolean(packet.sheetImageUrl);
  const hasSvgSheetPreview = Boolean(packet.svgCutJobId && svgCutSheet);
  const hasSheetPreview = hasSheetImage || hasSvgSheetPreview;
  const sheetPrintHeader = cncMachineFileCutPrintHeader(packet);
  const labelDetailBuild = useMemo(
    () => svgCutSheet && svgCutSheet.detailIds.length > 0
      ? buildLabelDetailsFromRepeatedDetailIds(svgCutSheet.detailIds, packet.items)
      : buildLabelDetailsFromPacketItems(packet.items),
    [packet.items, svgCutSheet],
  );
  const labelDetailInstances = labelDetailBuild.detailInstances;
  const labelCoverage = labelDetailBuild.labelCoverage;
  const cutMapFallbackImage = useMemo(() => cutMapFallbackImageFromPacket(packet), [packet]);
  const [activeAuxView, setActiveAuxView] = useState<'items' | 'sheet' | null>(null);
  const minimal = displayMode === 'minimal';
  // navigation without subscribing to the location: a card re-renders on its own data, not on every route change
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const cutJobPath = cncPacketCutJobPath(packet);
  const compactCutNumber = formatCncPacketCompactNumber(packet);
  const displayCutJobNumber = cncPacketDisplayCutJobNumber(packet);
  const handleCutJobLinkClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      cutJobPath === null
    ) {
      return;
    }
    event.preventDefault();
    navigator.push(cutJobPath);
  }, [cutJobPath, navigator]);

  useEffect(() => {
    if (activeAuxView === 'sheet' && !hasSheetPreview) {
      setActiveAuxView(null);
    }
  }, [activeAuxView, hasSheetPreview]);

  useEffect(() => {
    if (displayMode !== 'screenshot') {
      setActiveAuxView((current) => current === 'sheet' ? null : current);
      return;
    }
    if (displayMode === 'screenshot' && hasSheetPreview) {
      setActiveAuxView('sheet');
    }
  }, [displayMode, hasSheetPreview, packet.packetId]);

  if (minimal) {
    return (
      <div
        className={cncRelationCardClassName(
          [
            'status-board-card cnc-packet-card cnc-packet-card--minimal cnc-compact-card',
            otherMaterial ? 'cnc-packet-card--other-material' : '',
          ].filter(Boolean).join(' '),
          relationState,
          highlightEnabled,
        )}
        data-cnc-card-view="minimal"
        data-cnc-material-kind={otherMaterial ? 'other' : undefined}
        data-cnc-relation-state={highlightEnabled ? relationState : undefined}
        data-cnc-clickable={relationsEnabled ? 'true' : undefined}
        onClick={relationsEnabled ? onSelectRelation : undefined}
      >
        {cutJobPath ? (
          <a
            className="cnc-compact-card__number cnc-compact-card__number--link"
            href={cutJobPath}
            aria-label={`Открыть задание на раскрой ${compactCutNumber}`}
            onClick={handleCutJobLinkClick}
          >
            {compactCutNumber}
          </a>
        ) : (
          <span className="cnc-compact-card__number" aria-label="Номер раскроя файла станка">
            {compactCutNumber}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={cncRelationCardClassName(
        [
          'status-board-card cnc-packet-card',
          summaryOnly ? 'cnc-card--summary-only' : '',
          otherMaterial ? 'cnc-packet-card--other-material' : '',
        ].filter(Boolean).join(' '),
        relationState,
        highlightEnabled,
      )}
      data-cnc-card-view={displayMode === 'screenshot' ? 'screenshot' : summaryOnly ? 'compact' : 'standard'}
      data-cnc-material-kind={otherMaterial ? 'other' : undefined}
      data-cnc-relation-state={highlightEnabled ? relationState : undefined}
      data-cnc-clickable={relationsEnabled ? 'true' : undefined}
      onClick={relationsEnabled ? onSelectRelation : undefined}
    >
      <div className="status-board-card__top">
        <div className="cnc-packet-card__title">
          <CncOrderSummaries
            label="Итоги по заказам"
            summaries={orderSummaries}
            highlightedOrderKeys={highlightedOrderKeys}
            onOpenOrder={onOpenOrder}
          />
          {!summaryOnly && (
            <>
              {isOperational ? (
                <Typography.Text className="cnc-packet-card__material" type="secondary">
                  {packet.materialName}
                </Typography.Text>
              ) : null}
              <Typography.Text className="cnc-packet-card__program">
                {packet.programName ?? packet.externalPacketKey}
              </Typography.Text>
            </>
          )}
        </div>
        {(displayToggleVisible || displayCutJobNumber != null) && (
          <div
            className="cnc-packet-card__status-icons"
            aria-label={summaryOnly ? 'Вид карточки и номер раскроя' : 'Статусы листа'}
          >
            <CncCardDisplayToggle
              visible={displayToggleVisible}
              standardView={!summaryOnly}
              onToggle={onToggleDisplay}
            />
            {displayCutJobNumber != null && (
              <Tooltip title={cutJobPath ? 'Открыть задание на раскрой' : 'Номер раскроя файла станка'}>
                {cutJobPath ? (
                  <a
                    className="cnc-packet-card__sequence cnc-packet-card__sequence--link"
                    href={cutJobPath}
                    aria-label={`Открыть задание на раскрой ${displayCutJobNumber}`}
                    onClick={handleCutJobLinkClick}
                  >
                    <span className="cnc-packet-card__sequence-sign">№</span>
                    {displayCutJobNumber}
                  </a>
                ) : (
                  <span className="cnc-packet-card__sequence">
                    <span className="cnc-packet-card__sequence-sign">№</span>
                    {displayCutJobNumber}
                  </span>
                )}
              </Tooltip>
            )}
          </div>
        )}
      </div>
      {!summaryOnly && (
        <>
          {(displayComments.length > 0 || packet.dowelingLinks.length > 0) && (
            <div className="cnc-packet-card__notes">
              {displayComments.map((comment, index) => (
                isCncReworkComment(comment) ? (
                  <Typography.Text
                    key={`${packet.packetId}:comment:${index}`}
                    strong
                    className="cnc-packet-card__note-rework"
                  >
                    {comment}
                  </Typography.Text>
                ) : isCncProgramFilename(comment) ? (
                  <Typography.Text
                    key={`${packet.packetId}:comment:${index}`}
                    strong
                    className="cnc-packet-card__note-file"
                  >
                    {comment}
                  </Typography.Text>
                ) : (
                  <span key={`${packet.packetId}:comment:${index}`}>{comment}</span>
                )
              ))}
              {packet.dowelingLinks.map((link, index) => (
                <span key={`${packet.packetId}:dowel:${index}`}>
                  {link.orderName}: присадка №{link.dowelingNumber}
                </span>
              ))}
            </div>
          )}

          {isOperational ? (
            <div className="cnc-packet-card__metrics">
              <span>{packet.itemQuantityTotal} деталей</span>
            </div>
          ) : null}

          <div
            className="cnc-packet-card__tabs"
            role="group"
            aria-label="Данные файла станка"
            onClick={stopCncCardClickPropagation}
          >
            <Button
              type="text"
              className="cnc-packet-card__tab"
              icon={<FileTextOutlined />}
              aria-expanded={activeAuxView === 'items'}
              aria-pressed={activeAuxView === 'items'}
              onClick={() => setActiveAuxView((current) => current === 'items' ? null : 'items')}
            >
              {packet.itemQuantityTotal} дет.
            </Button>
            <Button
              type="text"
              className="cnc-packet-card__tab"
              icon={<PictureOutlined />}
              disabled={!hasSheetPreview}
              aria-disabled={!hasSheetPreview}
              aria-expanded={activeAuxView === 'sheet'}
              aria-pressed={activeAuxView === 'sheet'}
              onClick={() => setActiveAuxView((current) => current === 'sheet' ? null : 'sheet')}
            >
              {hasSvgSheetPreview ? 'SVG' : hasSheetImage ? 'Скрин' : 'SVG'}
            </Button>
          </div>

          {activeAuxView === 'items' && (
            <div
              className="cnc-packet-card__items-panel"
              onClick={stopCncCardClickPropagation}
            >
              <CncCardItemsTable
                label="Результаты распознавания"
                rows={packet.items.map((item) => ({
                  ...item,
                  key: item.packetItemId,
                  orderId: item.orderId ?? item.matchOrderId,
                  warning: cncItemQuantityWarningTitle(item),
                }))}
                showDeleted
                onOpenOrder={onOpenOrder}
              />
            </div>
          )}

          {hasSheetPreview && (
            <CncTelegramSheetImagePreview
              imageUrl={packet.sheetImageUrl}
              title={packet.programName ?? packet.externalPacketKey}
              open={activeAuxView === 'sheet'}
              cutJobId={packet.svgCutJobId ?? null}
              cutJobDisplayNumber={cncPacketDisplayCutJobNumber(packet)}
              cutResultNo={packet.svgCutResultNo ?? null}
              labelSheet={svgCutSheet}
              printHeader={sheetPrintHeader ?? undefined}
              labelDetailInstances={labelDetailInstances}
              labelCoverage={labelCoverage}
              cutMapFallbackImage={cutMapFallbackImage}
            />
          )}

          <div className="status-board-card__footer">
            <span>В чате {formatDateTime(packet.sourceCreatedAt ?? packet.sourceUpdatedAt ?? packet.updatedAt)}</span>
          </div>
        </>
      )}
    </div>
  );
});
CncTelegramPacketCard.displayName = 'CncTelegramPacketCard';

interface CncTelegramBathCardViewProps {
  bath: CncTelegramBathCard;
  /** The bath still waits for its film, so a changed number of sheets matters. */
  awaitsFilm?: boolean;
  relationState: CncRelationCardState;
  relationsEnabled: boolean;
  highlightEnabled: boolean;
  highlightedOrderKeys: ReadonlySet<string> | null;
  detailed: boolean;
  detailedEnabled: boolean;
  summaryOnly: boolean;
  displayMode: CncCardDisplayMode;
  displayToggleVisible: boolean;
  selectedDetailId: number | null;
  onToggleDisplay: () => void;
  onSelect: () => void;
  onOpenDetailed: () => void;
  onCloseDetailed?: () => void;
  onSelectDetail: (detailId: number) => void;
  onOpenOrder: (orderId: number) => void;
}

export const CncTelegramBathCardView = memo<CncTelegramBathCardViewProps>(({
  bath,
  awaitsFilm = false,
  relationState,
  relationsEnabled,
  highlightEnabled,
  highlightedOrderKeys,
  detailed,
  detailedEnabled,
  summaryOnly,
  displayMode,
  displayToggleVisible,
  selectedDetailId,
  onToggleDisplay,
  onSelect,
  onOpenDetailed,
  onCloseDetailed = () => undefined,
  onSelectDetail,
  onOpenOrder,
}) => {
  const isOperational = useOperationalUi();
  const orderSummaries = buildCncOrderSummaries(bath.items);
  const interactive = relationsEnabled;
  const [activeAuxView, setActiveAuxView] = useState<'items' | 'pdf' | null>(null);
  const minimal = displayMode === 'minimal' && !detailed;
  const bathCutNumber = formatCncBathCardCutNumber(bath);
  const sheetChange = awaitsFilm && bath.previousSheetCount != null
    ? `Листов было ${bath.previousSheetCount}, стало ${bath.sheets.length}`
    : null;

  return (
    <div
      className={cncRelationCardClassName(
        [
          'status-board-card cnc-bath-card',
          detailed ? 'cnc-bath-card--detailed' : '',
          minimal ? 'cnc-bath-card--minimal cnc-compact-card' : '',
          summaryOnly ? 'cnc-card--summary-only' : '',
        ].filter(Boolean).join(' '),
        relationState,
        highlightEnabled,
      )}
      data-cnc-relation-state={highlightEnabled ? relationState : undefined}
      data-cnc-detailed-state={detailed ? 'active' : detailedEnabled ? 'available' : undefined}
      data-cnc-card-view={minimal ? 'minimal' : summaryOnly ? 'compact' : 'standard'}
      data-cnc-clickable={interactive ? 'true' : undefined}
      onClick={interactive ? onSelect : undefined}
    >
      {minimal ? (
          <>
          <span
            className="cnc-compact-card__number"
            aria-label={`Номер карты раскроя ${bathCutNumber}`}
          >
            {bathCutNumber}
            {sheetChange && (
              <span className="cnc-bath-card__sheet-change" title={sheetChange} aria-label={sheetChange}>
                {' '}{bath.previousSheetCount}→{bath.sheets.length} л.
              </span>
            )}
          </span>
          <MdfBathDuplicateBadges bath={bath} />
          </>
      ) : (
        <>
      <div className="status-board-card__top">
        <div className="cnc-packet-card__title">
          <CncOrderSummaries
            label="Итоги по заказам"
            summaries={orderSummaries}
            highlightedOrderKeys={highlightedOrderKeys}
            onOpenOrder={onOpenOrder}
          />
        </div>
        <div className="cnc-bath-card__actions">
          <CncCardDisplayToggle
            visible={displayToggleVisible}
            standardView={!summaryOnly}
            onToggle={onToggleDisplay}
          />
          {!summaryOnly && detailed && (
            <Tooltip title="Свернуть раскладку">
              <Button
                type="text"
                size="small"
                className="cnc-bath-card__detail-close"
                icon={<CloseOutlined />}
                aria-label="Свернуть подробный вид ванны"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseDetailed();
                }}
              />
            </Tooltip>
          )}
          <MdfBathDuplicateBadges bath={bath} />
          <Tag
            className="cnc-bath-card__cut-result-badge"
            aria-label={`Номер карты раскроя ${bathCutNumber}`}
          >
            {bathCutNumber}
          </Tag>
        </div>
      </div>
      {sheetChange && <div className="cnc-bath-card__sheet-change">{sheetChange}</div>}

      {!summaryOnly && (
        <>
          {isOperational ? (
            <div className="cnc-packet-card__metrics">
              <span>{bath.itemQuantityTotal} деталей</span>
            </div>
          ) : null}

          <div
            className="cnc-bath-card__tabs"
            role="group"
            aria-label="Данные ванны"
            onClick={stopCncCardClickPropagation}
          >
            <Button
              type="text"
              className="cnc-bath-card__tab"
              icon={<FileTextOutlined />}
              aria-expanded={activeAuxView === 'items'}
              aria-pressed={activeAuxView === 'items'}
              onClick={() => setActiveAuxView((current) => current === 'items' ? null : 'items')}
            >
              {bath.itemQuantityTotal} дет.
            </Button>
            <Button
              type="text"
              className="cnc-bath-card__tab"
              icon={<FilePdfOutlined />}
              aria-haspopup="dialog"
              aria-pressed={activeAuxView === 'pdf'}
              onClick={() => setActiveAuxView('pdf')}
            >
              PDF
            </Button>
          </div>

          {activeAuxView === 'items' && (
            <div
              className="cnc-bath-card__items-panel"
              onClick={stopCncCardClickPropagation}
            >
              <div className="cnc-bath-card__block-heading">
                <span className="cnc-bath-card__block-label">Список деталей</span>
                <span className="cnc-bath-card__block-job" title={bath.cutJobName}>
                  {bath.cutJobName}
                </span>
              </div>
              <CncCardItemsTable
                label="Детали ванны"
                rows={bath.items.map((item) => ({
                  ...item,
                  key: item.bathItemId,
                  warning: item.ready
                    ? null
                    : item.coverageUnknown
                      ? 'Нет данных учёта о распиленных деталях'
                      : `Готово ${item.completedQuantity} из ${item.quantity}`,
                }))}
                onOpenOrder={onOpenOrder}
              />
            </div>
          )}

          <CncBathPdfPreview
            bath={bath}
            open={activeAuxView === 'pdf'}
            onClose={() => setActiveAuxView(null)}
          />
          {bath.sheets.length > 0 && (
            <CncBathSheetPreview
              bath={bath}
              detailed={detailed}
              detailedEnabled={detailedEnabled}
              selectedDetailId={selectedDetailId}
              onOpenDetailed={onOpenDetailed}
              onCloseDetailed={onCloseDetailed}
              onSelectDetail={onSelectDetail}
            />
          )}

          <div className="status-board-card__footer">
            <span>Раскрой</span>
            <span>{formatGmtPlus5Date(bath.createdAt)}</span>
          </div>
        </>
      )}
        </>
      )}
    </div>
  );
});
CncTelegramBathCardView.displayName = 'CncTelegramBathCardView';

const GMT_PLUS_5_OFFSET_MS = 5 * 60 * 60 * 1000;

function formatGmtPlus5Date(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.trim().length === 0) return '—';
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  const date = new Date(timestamp + GMT_PLUS_5_OFFSET_MS);
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${date.getUTCFullYear()}`;
}

function formatCncSize(width: number | null, height: number | null): string {
  if (!width || !height) return '—';
  const formatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  return `${formatter.format(width)}×${formatter.format(height)}`;
}

function cncMachineFileCutPrintHeader(packet: CncTelegramPacket): string | null {
  const cardNumber = cncPacketDisplayCutJobNumber(packet);
  if (cardNumber !== null && cardNumber !== undefined) return `Раскрой №${cardNumber}`;
  if (
    packet.svgCutJobId !== null &&
    packet.svgCutJobId !== undefined &&
    packet.svgCutResultNo !== null &&
    packet.svgCutResultNo !== undefined
  ) {
    return `Раскрой №${packet.svgCutJobId}-${packet.svgCutResultNo}`;
  }
  return null;
}

function cncPacketCutJobPath(packet: CncTelegramPacket): string | null {
  return packet.svgCutJobId != null
    ? `/cut?job=${packet.svgCutJobId}`
    : null;
}

function isCncDisplayComment(comment: string): boolean {
  const trimmed = comment.trim();
  return !CNC_TOOL_COMMENT_PATTERN.test(trimmed) && !isCncMachineOnlyComment(trimmed);
}

function isCncMachineOnlyComment(comment: string): boolean {
  return /^CNC\s*#?\s*\d+$/i.test(comment.trim());
}

function isCncProgramFilename(comment: string): boolean {
  return /^CNC\s*#?\s*\d+_.+\.(?:txt|nc|cnc|iso)$/i.test(comment.trim());
}

function isCncReworkComment(comment: string): boolean {
  return /(?:^|[^а-яё])переделк[а-яё]*(?=$|[^а-яё])/i.test(comment.trim());
}

function cncItemQuantityWarningTitle(item: CncTelegramPacket['items'][number]): string {
  if (item.matchStatus === 'conflict') return 'Конфликт сопоставления с ERP';
  if (item.matchStatus === 'needs_review') return 'Нужна ручная проверка строки';
  if (item.detailNumber == null) return 'Номер детали не распознан';
  if (item.confidence < CNC_DETAIL_CONFIDENCE_WARNING_THRESHOLD) {
    return 'Низкая уверенность распознавания';
  }
  return '';
}
