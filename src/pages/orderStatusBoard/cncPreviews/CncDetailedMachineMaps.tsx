import React, { useEffect, useRef, useState } from 'react';
import { Tooltip } from '../../../ui/tooltipDelay';
import { Alert, Button, Spin, Tag } from 'antd';
import { CompressOutlined, ExpandOutlined, PictureOutlined } from '@ant-design/icons';
import { syncCncBathSelectedDetail, stopCncCardClickPropagation, errorMessage } from '../interaction';
import { formatCncPacketCompactNumber } from '../cncBoardModel';
import type { CncDetailedMachineSource } from '../cncDetailedMachine';
import {
  cncDetailedMachinePreviewsShareSheets,
  loadCncDetailedMachineScreenshot,
  loadCncDetailedMachineSvgPreview,
  type CncDetailedMachineSvgPreview,
} from '../cncDetailedMachinePreview';
import { CncPinchZoomImage } from './CncPinchZoomImage';

interface CncDetailedMachineMapsProps {
  sources: CncDetailedMachineSource[];
  selectedDetailId: number | null;
}

export const CncDetailedMachineMaps: React.FC<CncDetailedMachineMapsProps> = ({
  sources,
  selectedDetailId,
}) => {
  if (sources.length === 0) {
    return (
      <Alert
        type="info"
        showIcon
        message={selectedDetailId === null
          ? 'Для деталей этой ванны файлы станка не найдены'
          : 'Для выбранной детали файл станка не найден'}
        description={selectedDetailId === null
          ? 'Карточки появятся здесь при наличии связанных деталей в файлах станка.'
          : 'Проверьте сопоставление детали с заданием на экране «Раскрой».'}
      />
    );
  }

  return (
    <div className="cnc-detailed-machine-maps" aria-live="polite">
      {selectedDetailId === null && (
        <div className="cnc-detailed-machine-maps__hint">
          <PictureOutlined aria-hidden="true" />
          <span>Выберите деталь на раскладке ванны, чтобы открыть предпросмотр.</span>
        </div>
      )}
      {sources.map((source) => (
        <CncDetailedMachineMapCard
          key={source.packet.packetId}
          source={source}
          selectedDetailId={selectedDetailId}
        />
      ))}
    </div>
  );
};

interface CncDetailedMachineMapCardProps {
  source: CncDetailedMachineSource;
  selectedDetailId: number | null;
}

const CncDetailedMachineMapCard: React.FC<CncDetailedMachineMapCardProps> = ({
  source,
  selectedDetailId,
}) => {
  const [manuallyExpanded, setManuallyExpanded] = useState(false);
  const [svgPreview, setSvgPreview] = useState<CncDetailedMachineSvgPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const svgBodyRef = useRef<HTMLDivElement | null>(null);
  const automaticallyExpanded = source.autoExpand && selectedDetailId !== null;
  const expanded = automaticallyExpanded || manuallyExpanded;
  const previewDetailId = source.autoExpand ? selectedDetailId : null;
  const manualToggleLabel = manuallyExpanded
    ? 'Свернуть карту файла станка'
    : 'Развернуть карту файла станка';

  useEffect(() => {
    setError(null);
    if (!expanded || source.previewKind !== 'svg') {
      setSvgPreview(null);
      setLoading(false);
      return;
    }

    setSvgPreview((current) => current
      && current.result.cutJobId === source.cutJobId
      && current.result.resultNo === source.resultNo
        ? current
        : null);

    let cancelled = false;
    setLoading(true);
    void loadCncDetailedMachineSvgPreview(source, previewDetailId)
      .then((preview) => {
        if (cancelled) return;
        setSvgPreview((current) => (
          cncDetailedMachinePreviewsShareSheets(current, preview) ? current : preview
        ));
      })
      .catch((previewError: unknown) => {
        if (cancelled) return;
        setSvgPreview(null);
        setError(errorMessage(previewError, 'Не удалось загрузить SVG-раскладку файла станка'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    expanded,
    previewDetailId,
    source.cutJobId,
    source.packet.packetId,
    source.previewKind,
    source.resultNo,
  ]);

  useEffect(() => {
    syncCncBathSelectedDetail(svgBodyRef.current, previewDetailId);
  }, [previewDetailId, svgPreview]);

  const showScreenshot = expanded && source.imageUrl !== null
    && (source.previewKind === 'screenshot' || (source.previewKind === 'svg' && error !== null));

  return (
    <article
      className={[
        'cnc-detailed-machine-map',
        source.otherMaterial ? 'cnc-detailed-machine-map--other-material' : '',
      ].filter(Boolean).join(' ')}
      data-cnc-auto-expand={source.autoExpand ? 'true' : 'false'}
      data-cnc-expanded={expanded ? 'true' : 'false'}
    >
      <header className="cnc-detailed-machine-map__header">
        <div>
          <strong>{source.packet.programName ?? 'Файл станка'}</strong>
          <span>{source.packet.materialName}</span>
        </div>
        <div className="cnc-detailed-machine-map__badges">
          {source.matchKind === 'fallback' && (
            <Tag color="warning">по № и размеру</Tag>
          )}
          {source.matchKind === 'whole_order' && (
            <Tag color="blue">весь заказ</Tag>
          )}
          {source.matchKind === 'order' && (
            <Tag color="gold">по заказу</Tag>
          )}
          {source.cutJobId !== null && source.resultNo !== null && (
            <a
              href={`/cut?job=${source.cutJobId}&result=${source.resultNo}`}
              target="_blank"
              rel="noreferrer"
              onClick={stopCncCardClickPropagation}
            >
              Раскрой {formatCncPacketCompactNumber(source.packet)}
            </a>
          )}
          {!source.autoExpand && (
            <Tooltip title={manualToggleLabel}>
              <Button
                type="text"
                className="cnc-detailed-machine-map__toggle"
                icon={manuallyExpanded ? <CompressOutlined /> : <ExpandOutlined />}
                aria-label={manualToggleLabel}
                aria-expanded={manuallyExpanded}
                onClick={() => setManuallyExpanded((current) => !current)}
              />
            </Tooltip>
          )}
        </div>
      </header>

      {expanded && loading && (
        <div className="cnc-detailed-machine-map__loading">
          <Spin size="small" /> Загрузка раскладки…
        </div>
      )}
      {expanded && error && (
        <Alert
          type="warning"
          showIcon
          message={showScreenshot ? 'SVG недоступна — показан скрин' : error}
          description={showScreenshot ? error : undefined}
        />
      )}
      {expanded && svgPreview && (
        <div ref={svgBodyRef} className="cnc-detailed-machine-map__sheets">
          {svgPreview.sheets.map((sheet) => (
            <figure key={sheet.key} className="cnc-detailed-machine-map__figure">
              <figcaption>Лист {sheet.sheetNumber}</figcaption>
              <div
                className="cnc-bath-card__sheet-svg cnc-detailed-machine-map__svg"
                role="img"
                aria-label={`Лист ${sheet.sheetNumber} · ${source.packet.programName ?? 'файл станка'}`}
                // SVG comes from the authenticated frozen-result renderer, not Telegram markup.
                dangerouslySetInnerHTML={{ __html: sheet.svgText }}
              />
            </figure>
          ))}
        </div>
      )}
      {showScreenshot && source.imageUrl && (
        <CncDetailedMachineScreenshot
          imageUrl={source.imageUrl}
          title={source.packet.programName ?? source.packet.externalPacketKey}
        />
      )}
      {expanded && !loading && !svgPreview && !showScreenshot && !error && (
        <Alert
          type="info"
          showIcon
          message={source.svgPermissionRequired
            ? 'Для просмотра SVG-раскладки нужен доступ к разделу «Раскрой»'
            : 'Для файла станка нет доступной раскладки или скрина'}
        />
      )}
    </article>
  );
};

interface CncDetailedMachineScreenshotProps {
  imageUrl: string;
  title: string;
}

const CncDetailedMachineScreenshot: React.FC<CncDetailedMachineScreenshotProps> = ({
  imageUrl,
  title,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let localObjectUrl: string | null = null;
    setObjectUrl(null);
    setError(null);
    void loadCncDetailedMachineScreenshot(imageUrl)
      .then((blob) => {
        if (cancelled) return;
        localObjectUrl = URL.createObjectURL(blob);
        setObjectUrl(localObjectUrl);
      })
      .catch((previewError: unknown) => {
        if (!cancelled) setError(errorMessage(previewError, 'Не удалось загрузить скрин файла станка'));
      });
    return () => {
      cancelled = true;
      if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    };
  }, [imageUrl]);

  if (error) return <Alert type="warning" showIcon message={error} />;
  if (!objectUrl) {
    return (
      <div className="cnc-detailed-machine-map__loading">
        <Spin size="small" /> Загрузка скрина…
      </div>
    );
  }
  return (
    <CncPinchZoomImage
      viewportClassName="cnc-pinch-zoom--detailed-machine"
      className="cnc-detailed-machine-map__screenshot"
      src={objectUrl}
      alt={`Скрин раскроя ${title}`}
    />
  );
};
