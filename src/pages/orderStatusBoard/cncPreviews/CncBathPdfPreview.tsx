import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '../../../ui/tooltipDelay';
import { Alert, Button, Modal, Select, Spin, message } from 'antd';
import { DownloadOutlined, PrinterOutlined } from '@ant-design/icons';
import { cutApi } from '../../../api/cutApi';
import { cutConfigApi } from '../../../api/cutConfigApi';
import type { CncTelegramBathCard } from '../../../api/types/cncTelegramApi.types';
import { pollPdf, triggerBlobDownload } from '../../cut/cutPageHelpers';
import { releaseCncPreviewLoadKey, stopCncCardClickPropagation, errorMessage } from '../interaction';
import type { CncPdfPagePreview } from '../cncPdfPreview';
import { formatCncBathCardCutNumber } from '../cncBoardModel';

const CNC_BATH_DEFAULT_PDF_TEMPLATE = 'bath_profiles';
const CNC_BATH_PDF_TEMPLATE_OPTIONS = [
  { value: CNC_BATH_DEFAULT_PDF_TEMPLATE, label: 'Профили ванн' },
  { value: 'standard', label: 'Стандартный' },
];

interface CncBathPdfPreviewProps {
  bath: CncTelegramBathCard;
  open: boolean;
  onClose: () => void;
}

export const CncBathPdfPreview: React.FC<CncBathPdfPreviewProps> = ({ bath, open, onClose }) => {
  const loadedPdfKeyRef = useRef<string | null>(null);
  const pagePreviewUrlsRef = useRef<string[]>([]);
  const bathDisplayCutNumber = formatCncBathCardCutNumber(bath);
  const [template, setTemplate] = useState(CNC_BATH_DEFAULT_PDF_TEMPLATE);
  const [templateOptions, setTemplateOptions] = useState(CNC_BATH_PDF_TEMPLATE_OPTIONS);
  const [url, setUrl] = useState<string | null>(null);
  const [pagePreviews, setPagePreviews] = useState<CncPdfPagePreview[]>([]);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloadLoading, setDownloadLoading] = useState(false);
  const [printLoading, setPrintLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const pdfPreviewKey =
    `${bath.cutJobId}:${bath.resultNo}:${bath.cutNumber}:${template}`;

  const revokePreviewUrl = useCallback(() => {
    setUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return null;
    });
  }, []);

  const revokePagePreviews = useCallback(() => {
    pagePreviewUrlsRef.current.forEach((previewUrl) => URL.revokeObjectURL(previewUrl));
    pagePreviewUrlsRef.current = [];
    setPagePreviews([]);
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadCncBathPdfTemplateOptions()
      .then((options) => {
        if (!cancelled) setTemplateOptions(options);
      })
      .catch(() => {
        if (!cancelled) setTemplateOptions(CNC_BATH_PDF_TEMPLATE_OPTIONS);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const fetchFreshPdf = useCallback(
    () =>
      pollPdf(
        () =>
          cutApi.fetchJobPdf(
            bath.cutJobId,
            true,
            undefined,
            false,
            template,
            'bottom-left',
            bath.resultNo,
          ),
        { maxAttempts: 12, delayMs: 1500 },
      ),
    [bath.cutJobId, bath.resultNo, template],
  );

  useEffect(() => {
    if (!open || loadedPdfKeyRef.current === pdfPreviewKey) return;
    let cancelled = false;
    let loaded = false;
    loadedPdfKeyRef.current = pdfPreviewKey;
    setLoading(true);
    setError(null);
    setPreviewError(null);
    setBlob(null);
    setFileName(null);
    revokePreviewUrl();
    revokePagePreviews();

    fetchFreshPdf()
      .then(async (result) => {
        if (cancelled) return;
        const nextUrl = URL.createObjectURL(result.blob);
        setUrl(nextUrl);
        setBlob(result.blob);
        setFileName(result.fileName ?? `bath-cut-${bath.cutNumber}.pdf`);

        try {
          const { renderCncPdfPagePreviews } = await import('../cncPdfPreview');
          const nextPagePreviews = await renderCncPdfPagePreviews(result.blob);
          if (cancelled) {
            revokeCncPdfPagePreviewUrls(nextPagePreviews);
            return;
          }
          pagePreviewUrlsRef.current = nextPagePreviews.map((preview) => preview.url);
          setPagePreviews(nextPagePreviews);
        } catch (renderError) {
          if (!cancelled) {
            setPreviewError(errorMessage(renderError, 'Не удалось показать предпросмотр PDF'));
          }
        }
        loaded = true;
      })
      .catch((previewError: unknown) => {
        if (cancelled) return;
        loadedPdfKeyRef.current = null;
        setError(errorMessage(previewError, 'Не удалось загрузить PDF'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      loadedPdfKeyRef.current = releaseCncPreviewLoadKey(
        loadedPdfKeyRef.current,
        pdfPreviewKey,
        loaded,
      );
    };
  }, [
    bath.cutJobId,
    bath.cutNumber,
    bath.resultNo,
    fetchFreshPdf,
    open,
    pdfPreviewKey,
    revokePagePreviews,
    revokePreviewUrl,
  ]);

  useEffect(() => () => {
    revokePagePreviews();
    revokePreviewUrl();
  }, [revokePagePreviews, revokePreviewUrl]);

  const downloadPdf = useCallback(async () => {
    if (!blob) return;
    setDownloadLoading(true);
    try {
      const result = await fetchFreshPdf();
      triggerBlobDownload(result.blob, result.fileName ?? fileName ?? `bath-cut-${bath.cutNumber}.pdf`);
    } catch (downloadError) {
      message.error(errorMessage(downloadError, 'Не удалось скачать PDF'));
    } finally {
      setDownloadLoading(false);
    }
  }, [bath.cutNumber, blob, fetchFreshPdf, fileName]);

  const printPdf = useCallback(async () => {
    if (!url) {
      message.warning('PDF ещё не готов для печати');
      return;
    }
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      message.warning('Браузер заблокировал окно PDF. Разрешите всплывающие окна.');
      return;
    }
    printWindow.opener = null;
    setPrintLoading(true);
    try {
      const result = await fetchFreshPdf();
      const freshUrl = URL.createObjectURL(result.blob);
      printWindow.location.href = freshUrl;
      printWindow.focus();
      window.setTimeout(() => URL.revokeObjectURL(freshUrl), 60_000);
    } catch (printError) {
      printWindow.close();
      message.error(errorMessage(printError, 'Не удалось открыть PDF для печати'));
    } finally {
      setPrintLoading(false);
    }
  }, [fetchFreshPdf, url]);

  return (
    <Modal
      open={open}
      onCancel={(event) => {
        event.stopPropagation();
        onClose();
      }}
      footer={null}
      title={(
        <div className="cnc-bath-card__block-heading cnc-bath-card__block-heading--modal">
          <span className="cnc-bath-card__block-label">
            Предпросмотр PDF · раскрой {bathDisplayCutNumber}
          </span>
          <span className="cnc-bath-card__block-job" title={bath.cutJobName}>
            {bath.cutJobName}
          </span>
        </div>
      )}
      className="cnc-bath-card__pdf-modal"
      width="min(96vw, 1440px)"
      modalRender={(modalNode) => (
        <div onClick={stopCncCardClickPropagation}>{modalNode}</div>
      )}
    >
      <div className="cnc-bath-card__pdf-body">
          <div className="cnc-bath-card__pdf-toolbar">
            <Select
              size="small"
              value={template}
              options={templateOptions}
              onChange={setTemplate}
              aria-label="Шаблон PDF ванны"
            />
            <Tooltip title="Скачать PDF">
              <Button
                size="small"
                icon={<DownloadOutlined />}
                disabled={!blob || downloadLoading}
                loading={downloadLoading}
                onClick={downloadPdf}
                aria-label="Скачать PDF ванны"
              />
            </Tooltip>
            <Tooltip title="Открыть PDF для печати">
              <Button
                size="small"
                icon={<PrinterOutlined />}
                disabled={!url || printLoading}
                loading={printLoading}
                onClick={printPdf}
                aria-label="Открыть PDF ванны для печати"
              />
            </Tooltip>
          </div>
          {loading && (
            <div className="cnc-bath-card__pdf-loading">
              <Spin size="small" />
            </div>
          )}
          {error && <Alert type="warning" showIcon message={error} />}
          {previewError && !error && (
            <Alert type="warning" showIcon message={previewError} />
          )}
          {pagePreviews.length > 0 && (
            <div
              className="cnc-bath-card__pdf-pages"
              aria-label={`PDF ${bath.cutJobName} ${bathDisplayCutNumber}`}
              data-testid="cnc-bath-pdf-preview-pages"
            >
              {pagePreviews.map((preview) => (
                <figure className="cnc-bath-card__pdf-page" key={preview.pageNumber}>
                  <figcaption>Страница {preview.pageNumber}</figcaption>
                  <img
                    className="cnc-bath-card__pdf-page-image"
                    src={preview.url}
                    alt={`PDF ${bath.cutJobName} ${bathDisplayCutNumber}, страница ${preview.pageNumber}`}
                  />
                </figure>
              ))}
            </div>
          )}
      </div>
    </Modal>
  );
};

type CncBathPdfTemplateOption = { value: string; label: string };
let cncBathPdfTemplateOptionsPromise: Promise<CncBathPdfTemplateOption[]> | null = null;

function revokeCncPdfPagePreviewUrls(previews: CncPdfPagePreview[]): void {
  previews.forEach((preview) => URL.revokeObjectURL(preview.url));
}

async function loadCncBathPdfTemplateOptions(): Promise<CncBathPdfTemplateOption[]> {
  if (!cncBathPdfTemplateOptionsPromise) {
    cncBathPdfTemplateOptionsPromise = cutConfigApi.get()
      .then((config) =>
        mergeCncBathPdfTemplateOptions(
          (config.pdfTemplates ?? [])
            .filter((template) => template.isActive)
            .map((template) => ({ value: template.code, label: template.name })),
        ),
      )
      .catch(() => CNC_BATH_PDF_TEMPLATE_OPTIONS);
  }
  return cncBathPdfTemplateOptionsPromise;
}

function mergeCncBathPdfTemplateOptions(
  options: CncBathPdfTemplateOption[],
): CncBathPdfTemplateOption[] {
  const byValue = new Map<string, CncBathPdfTemplateOption>();
  for (const option of CNC_BATH_PDF_TEMPLATE_OPTIONS) byValue.set(option.value, option);
  for (const option of options) byValue.set(option.value, option);
  const defaultOption = byValue.get(CNC_BATH_DEFAULT_PDF_TEMPLATE);
  const rest = Array.from(byValue.values())
    .filter((option) => option.value !== CNC_BATH_DEFAULT_PDF_TEMPLATE)
    .sort((left, right) => left.label.localeCompare(right.label, 'ru', { numeric: true }));
  return defaultOption ? [defaultOption, ...rest] : rest;
}
