import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Tooltip } from '../../../ui/tooltipDelay';
import { Alert, Button, Spin } from 'antd';
import { PrinterOutlined, TagsOutlined } from '@ant-design/icons';
import { isApiError } from '../../../api/apiError';
import { cncTelegramApi } from '../../../api/cncTelegramApi';
import type { CncTelegramPacketCutSheet } from '../../../api/types/cncTelegramApi.types';
import { ImagePrintPreviewModal } from '../../../components/ImagePrintPreviewModal';
import type {
  CutSheetLabelCoverage,
  CutSheetLabelDetailInstance,
} from '../../cut/CutSheetLabelGenerateAction';
import type { LabelCutMapFallbackImage } from '../../../api/types/labelsApi.types';
import { fetchCncMdfBoardSheetSvg } from '../cncMdfSheetPreview';
import { stopCncCardClickPropagation } from '../interaction';
import { CncPinchZoomImage } from './CncPinchZoomImage';

const LazyCutSheetLabelGenerateAction = lazy(async () => ({
  default: (await import('../../cut/CutSheetLabelGenerateAction')).CutSheetLabelGenerateAction,
}));
const CncLabelActionLoadingButton: React.FC = () => (
  <Button className="app-hit-area-sm" size="small" icon={<TagsOutlined />} loading disabled>
    Бирки
  </Button>
);

interface CncTelegramSheetImagePreviewProps {
  imageUrl: string | null;
  title: string;
  open: boolean;
  cutJobId: number | null;
  cutJobDisplayNumber: string | null;
  cutResultNo: number | null;
  labelSheet: CncTelegramPacketCutSheet | null;
  printHeader?: string;
  labelDetailInstances: CutSheetLabelDetailInstance[];
  labelCoverage: CutSheetLabelCoverage | null;
  cutMapFallbackImage: LabelCutMapFallbackImage | null;
}

export const CncTelegramSheetImagePreview: React.FC<CncTelegramSheetImagePreviewProps> = ({
  imageUrl,
  title,
  open,
  cutJobId,
  cutJobDisplayNumber,
  cutResultNo,
  labelSheet,
  printHeader,
  labelDetailInstances,
  labelCoverage,
  cutMapFallbackImage,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [previewSource, setPreviewSource] = useState<'svg' | 'screenshot' | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);

  useEffect(() => {
    setObjectUrl(null);
    setPreviewSource(null);
    setError(null);
    setPrintPreviewOpen(false);
  }, [imageUrl, cutJobId, cutJobDisplayNumber, cutResultNo, labelSheet?.cutGroupId, labelSheet?.sheetIndex, labelSheet?.variant]);

  useEffect(() => {
    if (!open) setPrintPreviewOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open || objectUrl) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const loadScreenshotPreview = () => imageUrl
      ? cncTelegramApi.downloadSheetImage(imageUrl).then(({ blob }) => ({ blob, source: 'screenshot' as const }))
      : Promise.reject(new Error('Нет связанного превью раскроя'));
    const loadSvgPreview = () => cutJobId && labelSheet
      ? fetchCncMdfBoardSheetSvg({
          cutJobId,
          cutGroupId: labelSheet.cutGroupId,
          sheetIndex: labelSheet.sheetIndex,
          variant: labelSheet.variant,
          originTopLeft: true,
          axisOrigin: 'top-left',
          resultNo: cutResultNo ?? undefined,
          pieceMetadata: true,
          cutJobDisplayNumber,
        }).then((blob) => ({ blob, source: 'svg' as const }))
      : Promise.reject(new Error('Нет связанного SVG-раскроя'));
    const loadPreview = cutJobId && labelSheet
      ? loadSvgPreview().catch((svgError: unknown) => (imageUrl ? loadScreenshotPreview() : Promise.reject(svgError)))
      : loadScreenshotPreview();
    loadPreview
      .then(({ blob, source }) => {
        if (cancelled) return;
        setObjectUrl(URL.createObjectURL(blob));
        setPreviewSource(source);
      })
      .catch((downloadError: unknown) => {
        if (cancelled) return;
        const messageText = isApiError(downloadError)
          ? downloadError.message
          : 'Не удалось загрузить скрин';
        setError(messageText);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [imageUrl, objectUrl, open, cutJobId, cutJobDisplayNumber, cutResultNo, labelSheet]);

  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);

  if (!open) return null;
  const hasCutSheetScope = Boolean(cutJobId && labelSheet);
  const generatedSvgPreview = previewSource === 'svg' || (previewSource === null && hasCutSheetScope);
  const canGenerateLabels = labelDetailInstances.length > 0 && (hasCutSheetScope || cutMapFallbackImage !== null);
  const disabledLabelReason = labelDetailInstances.length === 0
    ? 'Нет сопоставленных деталей для бирок'
    : 'Нет связанного листа раскроя или доступного скрина';

  return (
    <>
      <div
        className="cnc-packet-card__sheet-panel"
        onClick={stopCncCardClickPropagation}
      >
        <div className="cnc-packet-card__sheet-actions" onClick={(event) => event.stopPropagation()}>
          {canGenerateLabels ? (
            <Suspense fallback={<CncLabelActionLoadingButton />}>
              <LazyCutSheetLabelGenerateAction
                detailInstances={labelDetailInstances}
                cutJobId={hasCutSheetScope ? cutJobId : null}
                cutGroupId={hasCutSheetScope ? labelSheet?.cutGroupId : null}
                sheetIndex={labelSheet?.sheetIndex ?? 0}
                sheetLabel={labelSheet ? `листа ${labelSheet.sheetNumber}` : 'скрина'}
                cutMapFallbackImage={hasCutSheetScope ? null : cutMapFallbackImage}
                labelCoverage={labelCoverage}
              />
            </Suspense>
          ) : (
            <Tooltip title={disabledLabelReason}>
              <span>
                <Button className="app-hit-area-sm" size="small" icon={<TagsOutlined />} disabled>
                  Бирки
                </Button>
              </span>
            </Tooltip>
          )}
          <Tooltip title="Печать скрина листа">
            <Button
              className="app-hit-area-sm"
              size="small"
              icon={<PrinterOutlined />}
              disabled={!objectUrl}
              aria-haspopup="dialog"
              aria-label={`Печать скрина листа ${title}`}
              onClick={() => setPrintPreviewOpen(true)}
            />
          </Tooltip>
        </div>
        <div className="cnc-packet-card__sheet-body">
          {previewSource === 'screenshot' && printHeader && (
            <div className="cnc-packet-card__sheet-heading">{printHeader}</div>
          )}
          {loading && (
            <div className="cnc-packet-card__sheet-loading">
              <Spin size="small" />
            </div>
          )}
          {error && <Alert type="warning" showIcon message={error} />}
          {objectUrl && (
            <CncPinchZoomImage
              viewportClassName="cnc-pinch-zoom--packet-sheet"
              className="cnc-packet-card__sheet-image"
              src={objectUrl}
              alt={`Скрин листа ${title}`}
            />
          )}
        </div>
      </div>
      <ImagePrintPreviewModal
        open={printPreviewOpen}
        imageUrl={objectUrl}
        title={`Скрин раскроя · ${title}`}
        status={generatedSvgPreview ? 'SVG-раскрой из задания' : 'Скрин из Telegram-чата'}
        alt={`Скрин листа ${title}`}
        printTitle={generatedSvgPreview ? `Раскрой ${title}` : `Раскрой Telegram ${title}`}
        printHeader={printHeader}
        printMode="stretch-page-height"
        onClose={() => setPrintPreviewOpen(false)}
      />
    </>
  );
};
