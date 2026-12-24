import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Alert, Collapse, Spin } from 'antd';
import { PictureOutlined } from '@ant-design/icons';
import type { CncTelegramBathCard } from '../../../api/types/cncTelegramApi.types';
import { releaseCncPreviewLoadKey, syncCncBathSelectedDetail, errorMessage } from '../interaction';
import { fetchCncMdfBoardSheetSvg } from '../cncMdfSheetPreview';
import { formatCncBathCardCutNumber } from '../cncBoardModel';
import {
  buildCompletedBathDetailCounts,
  buildCncBathDetailOrderFillMap,
  decorateCncBathSheetSvg,
} from '../cncBathSheetSvg';

interface CncBathSheetPreviewProps {
  bath: CncTelegramBathCard;
  detailed: boolean;
  detailedEnabled: boolean;
  selectedDetailId: number | null;
  onOpenDetailed: () => void;
  onCloseDetailed: () => void;
  onSelectDetail: (detailId: number) => void;
}

interface CncBathSheetPreviewItem {
  key: string;
  title: string;
  url?: string;
  svgText?: string;
}

export const CncBathSheetPreview: React.FC<CncBathSheetPreviewProps> = ({
  bath,
  detailed,
  detailedEnabled,
  selectedDetailId,
  onOpenDetailed,
  onCloseDetailed,
  onSelectDetail,
}) => {
  const [open, setOpen] = useState(detailed);
  const [previews, setPreviews] = useState<CncBathSheetPreviewItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sheetBodyRef = useRef<HTMLDivElement | null>(null);
  const previewUrlsRef = useRef<string[]>([]);
  const loadedPreviewKeyRef = useRef<string | null>(null);
  const completedKey = useMemo(
    () =>
      bath.items
        .map((item) => `${item.detailId}:${item.completedQuantity}:${item.quantity}`)
        .join('|'),
    [bath.items],
  );
  const orderFillKey = useMemo(
    () =>
      bath.items
        .map((item) => `${item.detailId}:${item.orderId}:${item.orderName}`)
        .join('|'),
    [bath.items],
  );
  const previewKey = useMemo(
    () =>
      `${bath.cutJobId}:${bath.resultNo}:${detailed ? 'd' : 's'}:${completedKey}:${orderFillKey}:${bath.sheets
        .map((sheet) => `${sheet.cutGroupId}:${sheet.variant}:${sheet.sheetIndex}`)
        .join('|')}`,
    [bath.cutJobId, bath.resultNo, bath.sheets, completedKey, detailed, orderFillKey],
  );
  const expanded = open;

  const revokePreviewUrls = useCallback(() => {
    previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrlsRef.current = [];
  }, []);

  useEffect(() => {
    if (!expanded) {
      setLoading(false);
      return;
    }
    if (loadedPreviewKeyRef.current === previewKey) return;
    let cancelled = false;
    let loaded = false;
    loadedPreviewKeyRef.current = previewKey;
    revokePreviewUrls();
    setPreviews([]);
    setLoading(true);
    setError(null);
    void (async () => {
      const completedDetailCounts = buildCompletedBathDetailCounts(bath);
      const orderFillByDetailId = buildCncBathDetailOrderFillMap(bath);
      for (const sheet of bath.sheets) {
        if (cancelled) return;
        const rotate90 = cncSheetPreviewRotate90(
          sheet.sheetWidthMm,
          sheet.sheetHeightMm,
          detailed ? false : true,
        );
        const blob = await fetchCncMdfBoardSheetSvg({
          cutJobId: bath.cutJobId,
          cutGroupId: sheet.cutGroupId,
          sheetIndex: sheet.sheetIndex,
          landscape: rotate90,
          variant: sheet.variant,
          originTopLeft: false,
          axisOrigin: 'bottom-left',
          resultNo: bath.resultNo,
          pieceMetadata: detailed,
          cutJobDisplayNumber: formatCncBathCardCutNumber(bath),
        });
        const svgText = detailed
          ? decorateCncBathSheetSvg(
              await blob.text(),
              completedDetailCounts,
              orderFillByDetailId,
            )
          : undefined;
        const url = detailed ? undefined : URL.createObjectURL(blob);
        if (cancelled) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (url) previewUrlsRef.current.push(url);
        setPreviews((current) => [
          ...current,
          {
            key: `${sheet.cutGroupId}:${sheet.variant}:${sheet.sheetIndex}`,
            title: `Лист ${sheet.sheetNumber}`,
            ...(url ? { url } : {}),
            ...(svgText ? { svgText } : {}),
          },
        ]);
      }
      loaded = true;
    })()
      .catch((previewError: unknown) => {
        if (cancelled) return;
        loadedPreviewKeyRef.current = null;
        setError(errorMessage(previewError, 'Не удалось загрузить раскладку ванны'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      loadedPreviewKeyRef.current = releaseCncPreviewLoadKey(
        loadedPreviewKeyRef.current,
        previewKey,
        loaded,
      );
    };
  }, [
    bath,
    detailed,
    expanded,
    previewKey,
    revokePreviewUrls,
  ]);

  useEffect(() => {
    syncCncBathSelectedDetail(sheetBodyRef.current, selectedDetailId);
  }, [previews, selectedDetailId]);

  useEffect(() => () => {
    revokePreviewUrls();
  }, [revokePreviewUrls]);

  const handleCollapseChange = useCallback((keys: string | string[]) => {
    const nextOpen = Array.isArray(keys) ? keys.includes('bath-sheet') : keys === 'bath-sheet';
    if (nextOpen && detailedEnabled && !detailed) {
      onOpenDetailed();
      return;
    }
    setOpen(nextOpen);
    if (!detailedEnabled) return;
    if (nextOpen) onOpenDetailed();
    else if (detailed) onCloseDetailed();
  }, [detailed, detailedEnabled, onCloseDetailed, onOpenDetailed]);

  const handleSheetClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!detailed) return;
      event.stopPropagation();
      const target = event.target;
      if (!(target instanceof Element)) return;
      const piece = target.closest('[data-detail-id]');
      const detailId = Number(piece?.getAttribute('data-detail-id'));
      if (Number.isInteger(detailId) && detailId > 0) onSelectDetail(detailId);
    },
    [detailed, onSelectDetail],
  );

  return (
    <Collapse
      className="cnc-packet-card__sheet"
      ghost
      activeKey={expanded ? ['bath-sheet'] : []}
      onChange={handleCollapseChange}
    >
      <Collapse.Panel
        key="bath-sheet"
        header={
          <span className="cnc-packet-card__collapse-label">
            <PictureOutlined /> Раскладка ванны
          </span>
        }
      >
        <div ref={sheetBodyRef} className="cnc-packet-card__sheet-body">
          {loading && (
            <div className="cnc-packet-card__sheet-loading">
              <Spin size="small" />
            </div>
          )}
          {error && <Alert type="warning" showIcon message={error} />}
          {previews.map((preview) => (
            <figure className="cnc-bath-card__sheet-figure" key={preview.key}>
              <figcaption>{preview.title}</figcaption>
              {preview.svgText ? (
                <div
                  className={[
                    'cnc-bath-card__sheet-svg',
                    detailed ? 'cnc-bath-card__sheet-svg--detailed' : '',
                  ].filter(Boolean).join(' ')}
                  role="img"
                  aria-label={`${preview.title} · ${bath.cutJobName}`}
                  onClick={handleSheetClick}
                  dangerouslySetInnerHTML={{ __html: preview.svgText }}
                />
              ) : preview.url ? (
                <img
                  className="cnc-packet-card__sheet-image"
                  src={preview.url}
                  alt={`${preview.title} · ${bath.cutJobName}`}
                />
              ) : null}
            </figure>
          ))}
        </div>
      </Collapse.Panel>
    </Collapse>
  );
};

function cncSheetPreviewRotate90(
  widthMm: number | null,
  heightMm: number | null,
  portrait: boolean,
): boolean {
  if (!widthMm || !heightMm || widthMm === heightMm) return false;
  return portrait ? widthMm > heightMm : widthMm < heightMm;
}
