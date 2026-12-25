import { humanNameError } from '@shared/human-name';
import { decodeXmlText } from '@shared/xml-text';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InboxOutlined, LinkOutlined, LoadingOutlined, CheckCircleOutlined, CloudUploadOutlined, MinusOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { useInvalidate } from '@refinedev/core';
import { useSelect } from '../../ui/refineSelect';
import { Alert, Button, Descriptions, Input, Modal, Radio, Select, Space, Spin, Steps, Tree, Typography, Upload, message } from 'antd';
import { ApiError } from '../../api/apiError';
import { bazisApi } from '../../api/bazisApi';
import { isOutdatedBackendError, OUTDATED_BACKEND_MESSAGE } from '../../api/dowelingApi';
import { useBazisCardsCapability } from '../../hooks/useBazisCardsCapability';
import { projectsApi, type ProjectDto } from '../../api/projectsApi';
import { ordersApi } from '../../api/ordersApi';
import type { OrderListItemDto } from '../../api/types/orderApi.types';
import {
  clientOptionsFromProjects,
  filterProjectOptions,
  nextBindingOnClientPick,
  nextBindingOnOrderPick,
  nextBindingOnProjectPick,
} from './erpBindingFilters';
import type { BazisImportResponse, BazisProjectCard, BazisProjectListItem, MaterialMapping } from '../../api/types/bazisApi.types';
import { DraggableModalWrapper } from '../../components/DraggableModalWrapper';
import { MinimizedModalChip } from '../../components/MinimizedModalChip';
import { useKeepAlive } from '../../components/workspace/KeepAliveContext';
import { createBackendSelectProps, useOrderFormData } from '../../hooks/useOrderFormData';
import { MaterialMappingStep, materialMappingKey, type MaterialMappingValue, type UnmappedMaterialRow } from './MaterialMappingStep';
import { parseXmlPreview, XmlPreviewError, type XmlPreviewBreakdown, type XmlPreviewNode, type XmlPreviewResult } from './parseXmlPreview';
import { suggestBazisProjectName } from './bazisProjectName';

const { Dragger } = Upload;

function collectPreviewExpandKeys(nodes: XmlPreviewNode[], maxDepth: number, depth = 1): number[] {
  if (depth > maxDepth) return [];
  return nodes.flatMap((node) =>
    node.children && node.children.length > 0
      ? [node.key, ...collectPreviewExpandKeys(node.children, maxDepth, depth + 1)]
      : []);
}

function createWizardUuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SUMMARY_LABELS_RU: Record<string, string> = {
  totalNodes: 'Всего узлов',
  panels: 'Панели',
  hardware: 'Фурнитура',
  assemblies: 'Сборки',
  blocks: 'Блоки',
  uniqueMaterials: 'Уникальных материалов',
};

const SUMMARY_BREAKDOWN_KEYS: Record<string, keyof XmlPreviewBreakdown> = {
  totalNodes: 'allNodes',
  panels: 'panels',
  hardware: 'hardware',
  assemblies: 'assemblies',
  blocks: 'blocks',
  uniqueMaterials: 'materials',
};
const { Text } = Typography;

interface ImportWizardModalProps {
  open: boolean;
  /** Инкремент = запрос развернуть свёрнутую модалку (кнопка «Импорт XML») */
  restoreSignal?: number;
  onClose: () => void;
  onImported: () => void;
  onOpenTree: (revisionId: number, label: string, projectId: number | null) => void;
  /** Opened from a Bazis project card: the XML goes to this card. */
  dowelingOrderId?: number;
}

type BindingMode = 'bazis' | 'erp' | 'new';

interface SummaryState {
  bazisProjectId: number;
  bazisProjectName: string;
  projectId: number;
  revisionId: number;
  revisionNo: number;
  summary: Record<string, number>;
  warnings: string[];
  duplicateMessage?: string;
}

type StepKey = 'file' | 'binding' | 'import' | 'materials' | 'summary';

export const ImportWizardModal: React.FC<ImportWizardModalProps> = ({
  open,
  restoreSignal = 0,
  onClose,
  onImported,
  onOpenTree,
  dowelingOrderId,
}) => {
  const [currentStep, setCurrentStep] = useState<StepKey>('file');
  const cardsSupported = useBazisCardsCapability();
  // The route of an import is fixed at its first attempt, together with its key (R3 #1, #3): a retry after a lost answer
  // never goes to the legacy route, and the background capability poll does not restart a running import.
  const cardsSupportedRef = useRef(cardsSupported);
  cardsSupportedRef.current = cardsSupported;
  const importRouteRef = useRef<'cards' | 'legacy' | null>(null);
  const [minimized, setMinimized] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const invalidate = useInvalidate();
  const invalidateRef = useRef(invalidate);
  invalidateRef.current = invalidate;
  const { isActive: isTabActive } = useKeepAlive();
  const [xmlFile, setXmlFile] = useState<File | null>(null);
  const [bindingMode, setBindingMode] = useState<BindingMode>('bazis');
  const [bazisProjects, setBazisProjects] = useState<BazisProjectListItem[]>([]);
  const [bazisProjectsLoading, setBazisProjectsLoading] = useState(false);
  const [erpProjects, setErpProjects] = useState<ProjectDto[]>([]);
  const [erpProjectsLoading, setErpProjectsLoading] = useState(false);
  const [selectedBazisProjectId, setSelectedBazisProjectId] = useState<number | undefined>(undefined);
  const [selectedProjectId, setSelectedProjectId] = useState<number | undefined>(undefined);
  const [erpClientId, setErpClientId] = useState<number | undefined>(undefined);
  const [erpOrderId, setErpOrderId] = useState<number | undefined>(undefined);
  // Пин выбранного заказа ОБЪЕКТОМ: перезагрузка страницы списка (search/фильтры)
  // может выкинуть выбранный заказ из erpOrders — label и связи не должны теряться.
  const [erpSelectedOrder, setErpSelectedOrder] = useState<OrderListItemDto | undefined>(undefined);
  const [erpOrders, setErpOrders] = useState<OrderListItemDto[]>([]);
  const [erpOrdersLoading, setErpOrdersLoading] = useState(false);
  const [erpOrderSearch, setErpOrderSearch] = useState('');
  const [preview, setPreview] = useState<XmlPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectClientId, setNewProjectClientId] = useState<number | undefined>(undefined);
  const [createProjectKey, setCreateProjectKey] = useState<string>(createWizardUuid);
  // The import key is fixed per open, like the project key: a retry after a lost answer is the same import.
  const [importKey, setImportKey] = useState<string>(() => `bazis-import:${createWizardUuid()}`);
  const [importLoading, setImportLoading] = useState(false);
  // Гейт повторного запуска импорта БЕЗ участия в deps: importLoading в deps
  // самого эффекта отменял (cancelled=true) собственный запрос сразу после
  // setImportLoading(true) → ответ выбрасывался, спиннер зависал навсегда.
  const importLoadingRef = useRef(false);
  const [importErrorText, setImportErrorText] = useState<string | null>(null);
  const [summary, setSummary] = useState<SummaryState | null>(null);
  const [unmappedMaterials, setUnmappedMaterials] = useState<UnmappedMaterialRow[]>([]);
  const [mappingValues, setMappingValues] = useState<Record<string, MaterialMappingValue>>({});
  // Rows filled by likeness of the names (MaterialMappingStep), until the person changes them or a saved mapping comes.
  const [autoMappingKeys, setAutoMappingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [mappingLoading, setMappingLoading] = useState(false);

  const orderFormData = useOrderFormData();
  const useBackendReferences = orderFormData.enabled;
  const { selectProps: legacyClientSelectProps } = useSelect({
    resource: 'clients',
    optionLabel: 'client_name',
    optionValue: 'client_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    queryOptions: { enabled: open && !useBackendReferences && bindingMode === 'new' },
  });
  const resolvedClientProps = useBackendReferences
    ? createBackendSelectProps(orderFormData.references.clients, orderFormData.isLoading)
    : legacyClientSelectProps;

  const steps = useMemo(() => {
    const items: Array<{ key: StepKey; title: string; icon: React.ReactNode }> = [
      { key: 'file', title: 'Файл', icon: <InboxOutlined /> },
      { key: 'binding', title: 'Привязка', icon: <LinkOutlined /> },
      { key: 'import', title: 'Импорт', icon: importLoading ? <LoadingOutlined /> : <CloudUploadOutlined /> },
    ];

    if (unmappedMaterials.length > 0) {
      items.push({ key: 'materials', title: 'Материалы', icon: <LinkOutlined /> });
    }

    items.push({ key: 'summary', title: 'Готово', icon: <CheckCircleOutlined /> });
    return items;
  }, [importLoading, unmappedMaterials.length]);

  const currentStepIndex = steps.findIndex((step) => step.key === currentStep);

  // People work with names: the ERP project is shown by its code and name, never by its internal number.
  const erpProjectLabel = (projectId: number, fallbackName?: string | null): string | null => {
    const project = erpProjects.find((item) => item.projectId === projectId);
    if (project) return `${project.code} · ${project.name}`;
    if (fallbackName?.trim()) return fallbackName.trim();
    return bindingMode === 'new' && summary?.projectId === projectId && newProjectName.trim() ? newProjectName.trim() : null;
  };

  useEffect(() => {
    if (!isTabActive && open && !minimized) {
      setMinimized(true);
    }
  }, [isTabActive, minimized, open]);

  useEffect(() => {
    if (restoreSignal > 0) {
      setMinimized(false);
    }
  }, [restoreSignal]);

  const resetState = useCallback(() => {
    setMinimized(false);
    setCurrentStep('file');
    setXmlFile(null);
    setBindingMode('bazis');
    setSelectedBazisProjectId(undefined);
    setSelectedProjectId(undefined);
    setErpClientId(undefined);
    setErpOrderId(undefined);
    setErpSelectedOrder(undefined);
    setErpOrders([]);
    setErpOrderSearch('');
    setPreview(null);
    setPreviewError(null);
    setNewProjectName('');
    setNewProjectClientId(undefined);
    setCreateProjectKey(createWizardUuid());
    setImportKey(`bazis-import:${createWizardUuid()}`);
    importRouteRef.current = null;
    importLoadingRef.current = false;
    setImportLoading(false);
    setImportErrorText(null);
    setSummary(null);
    setUnmappedMaterials([]);
    setMappingValues({});
    setAutoMappingKeys(new Set());
    setMappingLoading(false);
  }, []);

  useEffect(() => {
    if (!open) {
      resetState();
      return;
    }

    let cancelled = false;

    const loadBindings = async () => {
      setBazisProjectsLoading(true);
      setErpProjectsLoading(true);
      try {
        const [bazisResponse, erpResponse] = await Promise.all([
          bazisApi.listProjects(),
          projectsApi.list(),
        ]);

        if (!cancelled) {
          setBazisProjects(bazisResponse);
          setErpProjects(erpResponse);
        }
      } catch (error) {
        if (!cancelled) {
          message.error(error instanceof Error ? error.message : 'Не удалось загрузить проекты');
        }
      } finally {
        if (!cancelled) {
          setBazisProjectsLoading(false);
          setErpProjectsLoading(false);
        }
      }
    };

    void loadBindings();

    return () => {
      cancelled = true;
    };
  }, [open, resetState]);

  // Заказы для взаимосвязанного поиска на шаге привязки (режим ERP-проекта):
  // сервер сужает по выбранным клиенту/проекту и строке поиска. Debounce —
  // через отложенный setTimeout; loading НЕ в deps (урок self-cancel бага).
  useEffect(() => {
    if (!open || bindingMode !== 'erp') {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setErpOrdersLoading(true);
      try {
        const response = await ordersApi.list({
          clientId: erpClientId,
          projectId: selectedProjectId,
          search: erpOrderSearch.trim() || undefined,
          pageSize: 50,
        });
        if (!cancelled) {
          setErpOrders(response.data);
        }
      } catch {
        if (!cancelled) {
          setErpOrders([]);
        }
      } finally {
        if (!cancelled) {
          setErpOrdersLoading(false);
        }
      }
    }, erpOrderSearch ? 300 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, bindingMode, erpClientId, selectedProjectId, erpOrderSearch]);

  // onImported приходит инлайн-лямбдой от родителя (новая ссылка на каждый рендер) —
  // через ref, чтобы не входить в deps импорт-эффекта и не отменять запрос re-run'ом.
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;

  useEffect(() => {
    if (!open || currentStep !== 'import' || importLoadingRef.current || summary != null || xmlFile == null) {
      return;
    }

    if (bindingMode === 'bazis' && selectedBazisProjectId == null) {
      return;
    }

    if (bindingMode === 'erp' && selectedProjectId == null) {
      return;
    }

    if (bindingMode === 'new' && (newProjectClientId == null || !newProjectName.trim())) {
      return;
    }

    let cancelled = false;

    const runImport = async () => {
      importLoadingRef.current = true;
      setImportLoading(true);
      setImportErrorText(null);

      try {
        let targetProjectId = selectedProjectId;
        if (bindingMode === 'new') {
          // idempotencyKey фиксируется на open: ретрай после падения импорта
          // не создаст второй проект
          const created = await projectsApi.create({
            clientId: newProjectClientId as number,
            name: newProjectName.trim(),
            idempotencyKey: createProjectKey,
          });
          if (cancelled) {
            return;
          }
          targetProjectId = created.projectId;
        }

        importRouteRef.current ??= cardsSupportedRef.current ? 'cards' : 'legacy';
        if (importRouteRef.current === 'legacy' && dowelingOrderId != null) {
          throw new ApiError({ code: 'HTTP_404', message: OUTDATED_BACKEND_MESSAGE, status: 404 });
        }
        const response = await bazisApi.import(
          xmlFile,
          {
            ...(bindingMode === 'bazis'
              ? { bazisProjectId: selectedBazisProjectId as number }
              : { projectId: targetProjectId as number }),
            ...(dowelingOrderId != null ? { dowelingOrderId } : {}),
            idempotencyKey: importKey,
            // Fixed per import: the card route, or (an older backend at the first attempt) the legacy import without a card.
            legacy: importRouteRef.current === 'legacy',
          },
        );
        if (cancelled) {
          return;
        }

        applyImportResponse(response);
        // An import may create the Bazis project card or give it its design engineer: open card lists and views follow.
        // The whole resource: a detail invalidation without the id of the card does not reach an open card.
        void invalidateRef.current({ resource: 'doweling_orders', invalidates: ['resourceAll'] });
        void invalidateRef.current({ resource: 'doweling_orders_view', invalidates: ['resourceAll'] });
        onImportedRef.current();
      } catch (error) {
        if (cancelled) {
          return;
        }

        if (error instanceof ApiError && error.code === 'BAZIS_REVISION_DUPLICATE' && selectedBazisProjectId != null) {
          try {
            const projectCard = await bazisApi.getProject(selectedBazisProjectId);
            const duplicateSummary = buildDuplicateSummary(projectCard, error);
            if (duplicateSummary) {
              setSummary(duplicateSummary);
              setUnmappedMaterials([]);
              setCurrentStep('summary');
              return;
            }
          } catch (cardError) {
            setImportErrorText(cardError instanceof Error ? cardError.message : error.message);
            return;
          }
        }

        setImportErrorText(formatImportError(error));
      } finally {
        importLoadingRef.current = false;
        setImportLoading(false);
      }
    };

    void runImport();

    return () => {
      cancelled = true;
    };
    // importLoading/onImported сознательно НЕ в deps: собственный setState не должен
    // перезапускать эффект и отменять in-flight импорт (deadlock вечного спиннера).
  }, [
    bindingMode,
    createProjectKey,
    currentStep,
    dowelingOrderId,
    importKey,
    newProjectClientId,
    newProjectName,
    open,
    selectedBazisProjectId,
    selectedProjectId,
    summary,
    xmlFile,
  ]);

  useEffect(() => {
    if (currentStep !== 'materials' || unmappedMaterials.length === 0) {
      return;
    }

    let cancelled = false;

    const loadExistingMappings = async () => {
      try {
        const response = await bazisApi.listMaterialMappings(unmappedMaterials.map((item) => item.name));
        if (cancelled) {
          return;
        }

        // A saved mapping wins over a value picked by likeness; the person's own choice wins over both.
        const saved = buildMappingValueState(response);
        const auto = autoMappingKeysRef.current;
        setMappingValues((prev) => ({
          ...saved,
          ...Object.fromEntries(Object.entries(prev).filter(([key]) => !(auto.has(key) && key in saved))),
        }));
        setAutoMappingKeys((prev) => new Set([...prev].filter((key) => !(key in saved))));
      } catch {
        // Non-blocking.
      }
    };

    void loadExistingMappings();

    return () => {
      cancelled = true;
    };
  }, [currentStep, unmappedMaterials]);

  const autoMappingKeysRef = useRef(autoMappingKeys);
  autoMappingKeysRef.current = autoMappingKeys;
  const mappingValuesRef = useRef(mappingValues);
  mappingValuesRef.current = mappingValues;
  const handleMappingChange = useCallback((mappingKey: string, nextValue: MaterialMappingValue, meta?: { auto: boolean }) => {
    // A value picked by likeness never replaces one that is already there.
    if (meta?.auto && mappingValuesRef.current[mappingKey] != null) return;
    setMappingValues((prev) => ({ ...prev, [mappingKey]: nextValue }));
    setAutoMappingKeys((prev) => {
      if (Boolean(meta?.auto) === prev.has(mappingKey)) return prev;
      const next = new Set(prev);
      if (meta?.auto) next.add(mappingKey); else next.delete(mappingKey);
      return next;
    });
  }, []);

  const applyImportResponse = (response: BazisImportResponse) => {
    setSummary({
      bazisProjectId: response.bazisProject.bazisProjectId,
      bazisProjectName: response.bazisProject.name,
      projectId: response.bazisProject.projectId,
      revisionId: response.revision.bazisRevisionId,
      revisionNo: response.revision.revisionNo,
      summary: response.revision.summary,
      warnings: response.warnings,
    });
    setUnmappedMaterials(response.unmappedMaterials);
    setCurrentStep(response.unmappedMaterials.length > 0 ? 'materials' : 'summary');
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  // Клик по маске / Esc НЕ должны терять работу визарда — сворачиваем.
  // Полное закрытие — только крестик и кнопка «Отмена».
  const handleCancelEvent = (event: React.MouseEvent | React.KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('.ant-modal-close')) {
      handleClose();
      return;
    }
    setMinimized(true);
  };

  const handleNext = async () => {
    if (currentStep === 'file') {
      if (!xmlFile) {
        message.warning('Выберите XML-файл');
        return;
      }
      setCurrentStep('binding');
      return;
    }

    if (currentStep === 'binding') {
      if (bindingMode === 'bazis' && selectedBazisProjectId == null) {
        message.warning('Выберите XML-проект');
        return;
      }
      if (bindingMode === 'erp' && selectedProjectId == null) {
        message.warning('Выберите ERP-проект');
        return;
      }
      if (bindingMode === 'new') {
        if (newProjectClientId == null) {
          message.warning('Выберите клиента нового проекта');
          return;
        }
        const nameError = humanNameError(newProjectName, 300);
        if (nameError) {
          message.warning(nameError);
          return;
        }
      }
      setCurrentStep('import');
      return;
    }

    if (currentStep === 'materials') {
      if (unmappedMaterials.some((item) => mappingValues[materialMappingKey(item)] == null || mappingValues[materialMappingKey(item)].targetKind == null)) {
        message.warning('Для каждого материала выберите соответствие или "Пропустить"');
        return;
      }

      setMappingLoading(true);
      try {
        await bazisApi.upsertMaterialMappings(
          unmappedMaterials.map((item) => {
            const mapping = mappingValues[materialMappingKey(item)];
            const sourceKind = normalizeSourceKind(item.kindGuess);
            if (mapping == null || sourceKind == null) {
              throw new Error(`Некорректное сопоставление для ${item.name}`);
            }

            return {
              sourceKind,
              bazisName: item.name,
              targetKind: mapping.targetKind ?? 'ignore',
              sheetMaterialTypeId: mapping.targetKind === 'sheet' ? mapping.targetId : null,
              filmId: mapping.targetKind === 'film' ? mapping.targetId : null,
              edgeTypeId: mapping.targetKind === 'edge' ? mapping.targetId : null,
              millingTypeId: mapping.targetKind === 'milling' ? mapping.targetId : null,
            };
          }),
        );
        setCurrentStep('summary');
      } catch (error) {
        message.error(error instanceof Error ? error.message : 'Не удалось сохранить сопоставления');
      } finally {
        setMappingLoading(false);
      }
    }
  };

  const handleBack = () => {
    if (currentStep === 'binding') {
      setCurrentStep('file');
      return;
    }

    if (currentStep === 'import') {
      setImportErrorText(null);
      setSummary(null);
      setCurrentStep('binding');
      return;
    }

    if (currentStep === 'materials') {
      // Возврат к привязке = новая попытка импорта: импорт-эффект гейтится
      // summary != null, без сброса шаг import застревает на прошлом состоянии
      // (Critic R2 finding 2).
      setSummary(null);
      setUnmappedMaterials([]);
      setMappingValues({});
      setAutoMappingKeys(new Set());
      setImportErrorText(null);
      setCurrentStep('binding');
      return;
    }

    if (currentStep === 'summary') {
      setCurrentStep(unmappedMaterials.length > 0 ? 'materials' : 'binding');
    }
  };

  const footer = currentStep === 'summary'
    ? null
    : (
      <Space>
        <Button onClick={handleClose}>Отмена</Button>
        <Button onClick={handleBack} disabled={currentStep === 'file' || importLoading || mappingLoading}>
          Назад
        </Button>
        <Button
          type="primary"
          onClick={() => void handleNext()}
          loading={importLoading || mappingLoading}
          disabled={currentStep === 'import'}
        >
          Далее
        </Button>
      </Space>
    );

  return (
    <>
      <Modal
      open={open && !minimized}
      onCancel={handleCancelEvent}
      footer={footer}
      destroyOnClose
      width={920}
      title={(
        <Space size={8}>
          <span>Импорт Bazis XML</span>
          <Button
            type="text"
            size="small"
            icon={<MinusOutlined />}
            title="Свернуть"
            onClick={() => setMinimized(true)}
          />
        </Space>
      )}
      modalRender={(modal) => <DraggableModalWrapper open={open && !minimized}>{modal}</DraggableModalWrapper>}
    >
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Steps current={currentStepIndex} items={steps} />

        {currentStep === 'file' ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Dragger
              accept=".xml"
              multiple={false}
              showUploadList={false}
              beforeUpload={(file) => {
                // antd 5.0.5: при `beforeUpload → false` onChange получает КЛОН File
                // без originFileObj — файл забираем прямо здесь (паттерн OcrTemplateEditor)
                setXmlFile(file);
                setPreview(null);
                setPreviewError(null);
                void file.arrayBuffer().then(
                  (buffer) => {
                    try {
                      setPreview(parseXmlPreview(decodeXmlText(new Uint8Array(buffer))));
                    } catch (error) {
                      setPreviewError(error instanceof Error ? error.message : 'Не удалось построить предпросмотр');
                    }
                  },
                  () => setPreviewError('Не удалось прочитать файл'),
                );
                return false;
              }}
            >
              <p className="ant-upload-drag-icon">
                <InboxOutlined />
              </p>
              <p className="ant-upload-text">Перетащите XML сюда или нажмите для выбора файла</p>
            </Dragger>
            {xmlFile ? <Alert type="success" showIcon message={`Файл выбран: ${xmlFile.name}`} /> : null}
            {previewError ? <Alert type="warning" showIcon message={previewError} /> : null}
            {preview ? (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <Text strong>
                  Состав проекта{preview.productName ? ` «${preview.productName}»` : ''} · узлов: {preview.totalNodes}
                </Text>
                <Tree<XmlPreviewNode>
                  treeData={preview.tree}
                  defaultExpandedKeys={collectPreviewExpandKeys(preview.tree, 2)}
                  selectable={false}
                  height={360}
                  virtual
                  blockNode
                />
              </Space>
            ) : null}
          </Space>
        ) : null}

        {currentStep === 'binding' ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <Radio.Group
              value={bindingMode}
              onChange={(event) => {
                const mode = event.target.value as BindingMode;
                setBindingMode(mode);
                if (mode === 'new' && !newProjectName) {
                  setNewProjectName(suggestBazisProjectName(preview?.bazisOrderNo, xmlFile?.name));
                }
              }}
            >
              <Space direction="vertical">
                <Radio value="bazis">Существующий XML-проект</Radio>
                <Radio value="erp">Существующий ERP-проект</Radio>
                <Radio value="new">Новый проект</Radio>
              </Space>
            </Radio.Group>

            {bindingMode === 'bazis' ? (
              <Select
                showSearch
                allowClear
                optionFilterProp="label"
                loading={bazisProjectsLoading}
                placeholder="Выберите XML-проект"
                value={selectedBazisProjectId}
                onChange={(value) => setSelectedBazisProjectId(value)}
                options={bazisProjects.map((item) => ({
                  value: item.bazisProjectId,
                  label: erpProjectLabel(item.projectId, item.projectName) ? `${item.name} · ${erpProjectLabel(item.projectId, item.projectName)}` : item.name,
                }))}
              />
            ) : null}

            {bindingMode === 'erp' ? (() => {
              const bindingState = { clientId: erpClientId, projectId: selectedProjectId, orderId: erpOrderId };
              const selectedOrder = erpSelectedOrder;
              const applyBinding = (next: { clientId?: number; projectId?: number; orderId?: number }) => {
                setErpClientId(next.clientId);
                setSelectedProjectId(next.projectId);
                setErpOrderId(next.orderId);
                if (next.orderId === undefined) {
                  setErpSelectedOrder(undefined);
                }
              };
              const projectOptions = filterProjectOptions(erpProjects, bindingState)
                .filter((project) => (selectedOrder ? project.projectId === selectedOrder.projectId : true));
              const clientOptions = clientOptionsFromProjects(
                selectedProjectId != null
                  ? erpProjects.filter((project) => project.projectId === selectedProjectId)
                  : erpProjects,
              );
              return (
                <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                  <Text type="secondary">
                    Поиск проекта по трём взаимосвязанным полям: выбор в любом сужает остальные.
                  </Text>
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    placeholder="Клиент"
                    style={{ width: '100%' }}
                    value={erpClientId}
                    onChange={(value) =>
                      applyBinding(
                        nextBindingOnClientPick(bindingState, value ?? undefined, erpProjects, selectedOrder),
                      )}
                    options={clientOptions}
                  />
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    loading={erpProjectsLoading}
                    placeholder="Выберите ERP-проект"
                    style={{ width: '100%' }}
                    value={selectedProjectId}
                    onChange={(value) =>
                      applyBinding(
                        nextBindingOnProjectPick(
                          bindingState,
                          erpProjects.find((project) => project.projectId === value),
                          selectedOrder,
                        ),
                      )}
                    options={projectOptions.map((item) => ({
                      value: item.projectId,
                      label: `${item.code} · ${item.name}`,
                    }))}
                  />
                  <Select
                    showSearch
                    allowClear
                    loading={erpOrdersLoading}
                    placeholder="ERP-заказ (поиск по номеру или названию)"
                    style={{ width: '100%' }}
                    value={erpOrderId}
                    filterOption={false}
                    onSearch={(value) => setErpOrderSearch(value)}
                    onChange={(value) => {
                      const picked = erpOrders.find((order) => order.orderId === value);
                      setErpSelectedOrder(picked);
                      applyBinding(nextBindingOnOrderPick(bindingState, picked));
                    }}
                    options={(
                      erpSelectedOrder && !erpOrders.some((order) => order.orderId === erpSelectedOrder.orderId)
                        ? [erpSelectedOrder, ...erpOrders]
                        : erpOrders
                    ).map((order) => ({
                      value: order.orderId,
                      label: `${order.fullNumber} · ${order.orderName}${order.clientName ? ` · ${order.clientName}` : ''}`,
                    }))}
                  />
                </Space>
              );
            })() : null}

            {bindingMode === 'new' ? (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <Select
                  {...resolvedClientProps}
                  showSearch
                  allowClear
                  optionFilterProp="label"
                  placeholder="Клиент нового проекта"
                  value={newProjectClientId}
                  onChange={(value) => setNewProjectClientId(value as number | undefined)}
                  style={{ width: '100%' }}
                />
                <Input
                  placeholder="Название проекта"
                  value={newProjectName}
                  onChange={(event) => setNewProjectName(event.target.value)}
                  maxLength={300}
                />
              </Space>
            ) : null}
          </Space>
        ) : null}

        {currentStep === 'import' ? (
          importErrorText ? (
            <Alert type="warning" showIcon message={importErrorText} />
          ) : (
            <Space direction="vertical" size="middle" style={{ width: '100%', alignItems: 'center' }}>
              <Spin size="large" />
              <Text>Импортирую XML и создаю ревизию…</Text>
            </Space>
          )
        ) : null}

        {currentStep === 'materials' ? (
          <MaterialMappingStep
            items={unmappedMaterials}
            values={mappingValues}
            autoKeys={autoMappingKeys}
            onChange={handleMappingChange}
          />
        ) : null}

        {currentStep === 'summary' && summary ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {summary.duplicateMessage ? (
              <Alert type="warning" showIcon message={summary.duplicateMessage} />
            ) : null}
            {summary.warnings.map((warning) => (
              <Alert key={warning} type="warning" showIcon message={warning} />
            ))}

            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label="XML-проект">{summary.bazisProjectName}</Descriptions.Item>
              <Descriptions.Item label="ERP-проект">{erpProjectLabel(summary.projectId) ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Ревизия">{summary.revisionNo}</Descriptions.Item>
              {Object.entries(summary.summary).map(([key, value]) => {
                const breakdownKey = SUMMARY_BREAKDOWN_KEYS[key];
                const items = breakdownKey ? preview?.breakdown?.[breakdownKey] ?? [] : [];
                return (
                  <Descriptions.Item key={key} label={SUMMARY_LABELS_RU[key] ?? key}>
                    <Space size={12}>
                      <span>{value}</span>
                      {items.length > 0 ? (
                        <Select
                          size="small"
                          style={{ minWidth: 260, maxWidth: 420 }}
                          placeholder={`Показать (${items.length})`}
                          value={null}
                          showSearch
                          optionFilterProp="label"
                          virtual
                          options={items.map((item, index) => ({ value: `${index}`, label: item }))}
                        />
                      ) : null}
                    </Space>
                  </Descriptions.Item>
                );
              })}
            </Descriptions>

            <Space wrap>
              {/* Создание ERP-заказа НАМЕРЕННО не отсюда: заказ создаётся из
                  карточки XML-проекта (вкладка «Панели»). Визард только
                  импортирует; синяя CTA «Создать заказ» подталкивала к
                  необязательному действию. */}
              <Button onClick={() => onOpenTree(summary.revisionId, buildRevisionLabel(summary), summary.projectId)}>
                Открыть дерево
              </Button>
              <Button type="primary" onClick={handleClose}>Закрыть</Button>
            </Space>
          </Space>
        ) : null}
      </Space>
    </Modal>
      {open && minimized ? (
        <MinimizedModalChip
          title={`Импорт Bazis XML · ${steps[currentStepIndex]?.title ?? ''}`}
          slot={0}
          onRestore={() => {
            if (location.pathname !== '/bazis') {
              navigate('/bazis');
            }
            setMinimized(false);
          }}
          onClose={handleClose}
        />
      ) : null}
    </>
  );
};

function formatImportError(error: unknown): string {
  if (isOutdatedBackendError(error)) {
    return OUTDATED_BACKEND_MESSAGE;
  }
  if (error instanceof ApiError) {
    return error.message;
  }

  return error instanceof Error ? error.message : 'Не удалось импортировать XML';
}

function buildDuplicateSummary(projectCard: BazisProjectCard, error: ApiError): SummaryState | null {
  const revisionNo = extractRevisionNo(error);
  const revision = revisionNo == null
    ? null
    : projectCard.revisions.find((item) => item.revisionNo === revisionNo) ?? null;

  if (!revision) {
    return null;
  }

  return {
    bazisProjectId: projectCard.bazisProjectId,
    bazisProjectName: projectCard.name,
    projectId: projectCard.projectId,
    revisionId: revision.bazisRevisionId,
    revisionNo: revision.revisionNo,
    summary: revision.summary,
    warnings: [],
    duplicateMessage: `Ревизия ${revision.revisionNo} уже есть`,
  };
}

function extractRevisionNo(error: ApiError): number | null {
  if (typeof error.details !== 'object' || error.details == null) {
    return null;
  }

  const value = (error.details as Record<string, unknown>).revisionNo;
  return typeof value === 'number' ? value : null;
}

function buildMappingValueState(items: MaterialMapping[]): Record<string, MaterialMappingValue> {
  return Object.fromEntries(items.map((item) => {
    const targetId = item.targetKind === 'sheet'
      ? item.sheetMaterialTypeId
      : item.targetKind === 'film'
        ? item.filmId
        : item.targetKind === 'edge'
          ? item.edgeTypeId
          : item.targetKind === 'milling'
            ? item.millingTypeId
            : null;

    return [
      materialMappingKey({ name: item.bazisName, kindGuess: item.sourceKind }),
      {
        targetKind: item.targetKind === 'ignore' || item.targetKind === 'sheet' || item.targetKind === 'film' || item.targetKind === 'edge' || item.targetKind === 'milling'
          ? item.targetKind
          : null,
        targetId: targetId ?? null,
      } satisfies MaterialMappingValue,
    ];
  }));
}

function normalizeSourceKind(value: string): 'sheet' | 'film' | 'edge' | 'milling' | null {
  if (value === 'sheet' || value === 'film' || value === 'edge' || value === 'milling') {
    return value;
  }

  return null;
}

function buildRevisionLabel(summary: SummaryState): string {
  return `${summary.bazisProjectName} · ревизия ${summary.revisionNo}`;
}
