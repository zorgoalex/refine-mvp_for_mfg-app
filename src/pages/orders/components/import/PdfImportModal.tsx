// Main PDF Import Modal with wizard steps (2 steps: upload + validation)

import React, { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect } from 'react';
import { useFilmNameIndex } from './hooks/useFilmNameIndex';
import { Alert, Modal, Steps, Button, Space, message, notification } from 'antd';
import { FilePdfOutlined, CheckCircleOutlined, ArrowLeftOutlined, ArrowRightOutlined, TableOutlined } from '@ant-design/icons';
import { useList } from '../../../../query/orderLifecycleQueries';
import { DraggableModalWrapper } from '../../../../components/DraggableModalWrapper';
import { usePdfParser, type PdfParserCheckpoint } from './hooks/usePdfParser';
import { useImportValidation } from './hooks';
import { PdfUploadStep } from './steps/PdfUploadStep';
import { PdfLayoutMappingStep, ValidationStep } from './steps';
import type { ReferenceData, ValidatedRow } from './types/importTypes';
import { IMPORT_DEFAULTS } from './types/importTypes';
import { useOrderFormStore } from '../../../../stores/orderFormStore';
import { calculateOrderDetailArea } from '../../../../utils/orderArea';
import { sortOptionsByRecency, useRecentReferences } from '../../../../hooks/useRecentReferences';
import {
  applyPdfSectionMaterialOverrides,
  pdfSectionMaterialKey,
  type PdfSectionMaterialOverrides,
} from './utils/pdfSectionMaterialMapping';
import { useKeepAlive } from '../../../../components/workspace/KeepAliveContext';
import { useWorkspaceCheckpointAdapter } from '../../../../workspace/workspaceCheckpointReact';
import {
  deleteWorkspaceCheckpointAdapterState,
  readWorkspaceCheckpointAdapterState,
} from '../../../../workspace/workspaceCheckpointRegistry';
import {
  releaseWorkspaceAttachment,
  retainWorkspaceAttachment,
} from '../../../../workspace/workspaceAttachmentRegistry';
import {
  isWorkspaceOperationOwnershipLost,
  runPageOwnedWorkspaceOperation,
  type PageOwnedWorkspaceOperationContext,
} from '../../../../workspace/workspaceOperationPins';
import {
  buildCreateDowelingRequest,
  createDowelingIdempotencyKey,
  dowelingApi,
  isOutdatedBackendError,
  OUTDATED_BACKEND_MESSAGE,
} from '../../../../api/dowelingApi';
import { useBazisCardsCapability } from '../../../../hooks/useBazisCardsCapability';
import { PdfBazisMatchPanel } from './steps/PdfBazisMatchPanel';
import {
  matchEmployeeByShortName,
  planBazisActions,
  productSummary,
  projectNumberOf,
  resolveBazisProject,
  pendingAfterFailure,
  runBazisActions,
  uniqueProjectNumbers,
  withPendingCreates,
  type BazisCardCandidate,
  type BazisPlanItem,
  type EmployeeOption,
} from './utils/bazisProjectMatch';
import { can } from '../../../../utils/permissions';
import { useSelect } from '@refinedev/antd';
import { createBackendSelectProps, useOrderFormData } from '../../../../hooks/useOrderFormData';
import { ApiError } from '../../../../api/apiError';

/** карточек с номером больше не бывает (повторы — единицы); если больше — поиск считается неполным */
const BAZIS_LOOKUP_PAGE = 200;

/**
 * Отказ сервера на эту попытку: 4xx с разобранным кодом backend (кроме таймаута и лимита). Про более раннюю попытку
 * с потерянным ответом он ничего не говорит — см. pendingAfterFailure.
 * Сеть, 5xx, 408/429, неразобранный ответ — исход неизвестен.
 */
export function isDefinitiveRejection(error: unknown): boolean {
  // код — из разобранного ответа backend; «HTTP_403» и т. п. значит, тело не разобрано (ответ мог дать не backend)
  return error instanceof ApiError
    && error.status >= 400 && error.status < 500
    && error.status !== 408 && error.status !== 429
    && typeof error.code === 'string' && error.code !== '' && !/^HTTP_/.test(error.code)
    && error.code !== 'RESPONSE_PARSE_ERROR';
}

/** создание Базис-проекта, отправленное без ответа: тело и ключ фиксированы для повтора */
interface PendingBazisCreate {
  request: ReturnType<typeof buildCreateDowelingRequest>;
  /** была попытка без ответа — исход неизвестен, команду можно только повторить или осознанно бросить */
  uncertain?: boolean;
  designEngineerId: number | null;
  designEngineer: string | null;
}

interface BazisCheckpoint {
  manualNumber: string;
  productFill: string;
  skipped: string[];
  designEngineerId: number | null;
  designerChosen: boolean;
  pending: Record<string, PendingBazisCreate>;
  createdClients: Array<[number, number | null]>;
}

export function readBazisCheckpoint(value: unknown): BazisCheckpoint {
  const source = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof BazisCheckpoint, unknown>>;
  const text = (item: unknown) => (typeof item === 'string' ? item : '');
  const id = (item: unknown) => (typeof item === 'number' && Number.isSafeInteger(item) && item > 0 ? item : null);
  const pending: Record<string, PendingBazisCreate> = {};
  if (source.pending && typeof source.pending === 'object') {
    for (const [number, item] of Object.entries(source.pending as Record<string, any>)) {
      const key = item?.request?.idempotencyKey;
      if (typeof key === 'string' && key && typeof item.request.dowelingOrderName === 'string') {
        pending[number] = {
          request: item.request,
          // после восстановления исход прежней попытки неизвестен
          uncertain: true,
          designEngineerId: id(item.designEngineerId),
          designEngineer: text(item.designEngineer) || null,
        };
      }
    }
  }
  return {
    manualNumber: text(source.manualNumber),
    productFill: text(source.productFill),
    skipped: Array.isArray(source.skipped) ? source.skipped.filter((item): item is string => typeof item === 'string') : [],
    designEngineerId: id(source.designEngineerId),
    designerChosen: source.designerChosen === true,
    pending,
    createdClients: Array.isArray(source.createdClients)
      ? source.createdClients.flatMap((pair) => (Array.isArray(pair) && id(pair[0]) ? [[id(pair[0])!, id(pair[1])] as [number, number | null]] : []))
      : [],
  };
}

function toBazisCards(rows: unknown[] | undefined): BazisCardCandidate[] {
  return (rows ?? []).map((card: any) => ({
    id: Number(card.doweling_order_id),
    name: String(card.doweling_order_name ?? ''),
    clientId: card.client_id == null ? null : Number(card.client_id),
    designEngineerId: card.design_engineer_id == null ? null : Number(card.design_engineer_id),
    designEngineer: card.design_engineer ?? null,
  }));
}

type PdfImportStep = 'upload' | 'mapping' | 'validation';

interface PdfImportModalProps {
  open: boolean;
  onClose: () => void;
}

const STEPS: { key: PdfImportStep; title: string; icon: React.ReactNode }[] = [
  { key: 'upload', title: 'Загрузка PDF', icon: <FilePdfOutlined /> },
  { key: 'mapping', title: 'Сопоставление', icon: <TableOutlined /> },
  { key: 'validation', title: 'Проверка', icon: <CheckCircleOutlined /> },
];

export const PdfImportModal: React.FC<PdfImportModalProps> = ({ open, onClose }) => {
  const { tabKey } = useKeepAlive();
  const workspaceKey = tabKey || '/orders/create';
  const restored = useRef(
    readWorkspaceCheckpointAdapterState(workspaceKey, 'pdf-import-wizard'),
  ).current;
  const restoreStartedRef = useRef(false);
  const [currentStep, setCurrentStep] = useState<PdfImportStep>('upload');

  const pdfParser = usePdfParser();
  const importValidation = useImportValidation();
  const [sectionMaterialOverrides, setSectionMaterialOverrides] =
    useState<PdfSectionMaterialOverrides>(() => readPdfSectionOverrides(
      restored?.sectionMaterialOverrides,
    ));

  const addPdfImportedDetail = useOrderFormStore((state) => state.addPdfImportedDetail);
  const recalculateFinancials = useOrderFormStore((state) => state.recalculateFinancials);
  const materialRecency = useRecentReferences('sheet_material_types');

  // Базис-проект («Заказ: № 1762 / …»), конструктор («Разработал: …») и изделие сопоставляются на шаге «Проверка»
  const header = useOrderFormStore((state) => state.header);
  const dowelingLinks = useOrderFormStore((state) => state.dowelingLinks);
  const addDowelingLink = useOrderFormStore((state) => state.addDowelingLink);
  const updateHeaderField = useOrderFormStore((state) => state.updateHeaderField);
  const cardsSupported = useBazisCardsCapability();
  // выбор сопоставления и незавершённые создания переживают выгрузку вкладки (checkpoint рабочего места)
  const restoredBazis = useRef(readBazisCheckpoint(restored?.bazis)).current;
  const [bazisManualNumber, setBazisManualNumber] = useState(restoredBazis.manualNumber);
  const [bazisProductFill, setBazisProductFill] = useState(restoredBazis.productFill);
  const [bazisSkipped, setBazisSkipped] = useState<Set<string>>(() => new Set(restoredBazis.skipped));
  const [bazisDesignEngineerId, setBazisDesignEngineerId] = useState<number | null>(restoredBazis.designEngineerId);
  const [bazisDesignerChosen, setBazisDesignerChosen] = useState(restoredBazis.designerChosen);
  const [importing, setImporting] = useState(false);
  // создание без ответа: та же команда (ключ и тело) повторяется, пока не придёт ответ или окно не закроют
  const bazisPendingRef = useRef<Record<string, PendingBazisCreate>>(restoredBazis.pending);
  // номера с созданием без ответа — для панели (ref сам перерисовку не вызывает)
  const [bazisPendingNumbers, setBazisPendingNumbers] = useState<string[]>(() => Object.keys(restoredBazis.pending));
  const setBazisPending = useCallback((number: string, value: PendingBazisCreate | null) => {
    if (value) bazisPendingRef.current[number] = value;
    else delete bazisPendingRef.current[number];
    setBazisPendingNumbers(Object.keys(bazisPendingRef.current));
  }, []);
  // клиент карточек, созданных этим окном (у ссылки в форме клиента нет)
  const createdCardClientsRef = useRef<Map<number, number | null>>(new Map(restoredBazis.createdClients));
  // закрытие окна начинает новое поколение: поздний ответ прежнего импорта форму не трогает
  const importGenerationRef = useRef(0);

  useWorkspaceCheckpointAdapter(workspaceKey, 'pdf-import-wizard', {
    // во время импорта (идёт команда) снимок не делается: операция закреплена и вкладку не выгрузят
    canCapture: () => !pdfParser.isLoading && !importing,
    capture: () => ({
      open,
      currentStep,
      sectionMaterialOverrides,
      parser: pdfParser.createCheckpoint(),
      validatedRows: importValidation.validatedRows,
      bazis: {
        manualNumber: bazisManualNumber,
        productFill: bazisProductFill,
        skipped: [...bazisSkipped],
        designEngineerId: bazisDesignEngineerId,
        designerChosen: bazisDesignerChosen,
        pending: bazisPendingRef.current,
        createdClients: [...createdCardClientsRef.current],
      } satisfies BazisCheckpoint,
    }),
  });

  useLayoutEffect(() => {
    if (!open || restoreStartedRef.current || restored?.open !== true) return;
    restoreStartedRef.current = true;
    const parserCheckpoint = readPdfParserCheckpoint(restored.parser);
    if (!parserCheckpoint) {
      setCurrentStep('upload');
      return;
    }
    pdfParser.restoreCheckpoint(parserCheckpoint);
    importValidation.restoreValidatedRows(readPdfValidatedRows(restored.validatedRows));
    setCurrentStep(readPdfImportStep(restored.currentStep));
  }, [importValidation, open, pdfParser, restored]);

  // Load reference data
  const { data: edgeTypesData } = useList({
    resource: 'edge_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
  });

  const { data: filmsData, isLoading: filmsLoading } = useList({
    resource: 'films',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
  });

  // Variant B: material resolution uses sheet_material_types (cuttable only)
  const { data: sheetMaterialTypesData, isLoading: sheetMaterialTypesLoading } = useList({
    resource: 'sheet_material_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    sorters: [{ field: 'sort_order', order: 'asc' }, { field: 'sheet_material_type_id', order: 'asc' }],
    meta: { fields: ['sheet_material_type_id', 'name', 'is_cuttable', 'sort_order'] },
  });

  const { data: millingTypesData } = useList({
    resource: 'milling_types',
    pagination: { pageSize: 10000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
  });

  const filmNameIndex = useFilmNameIndex(open);

  const orderClientId = header.client_id ? Number(header.client_id) : null;
  // клиента нового заказа можно выбрать прямо здесь — тот же список, что в шапке заказа
  const orderFormData = useOrderFormData();
  const { selectProps: hasuraClientSelectProps } = useSelect({
    resource: 'clients',
    optionLabel: 'client_name',
    optionValue: 'client_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    ...(header.client_id ? { defaultValue: header.client_id } : {}),
    queryOptions: { enabled: open && !header.order_id && !orderFormData.enabled },
  });
  const clientSelectProps = orderFormData.enabled
    ? createBackendSelectProps(orderFormData.references.clients, orderFormData.isLoading)
    : hasuraClientSelectProps;
  const hasOrderClient = Boolean(header.order_id) || orderClientId != null;
  const validationOpen = open && currentStep === 'validation';
  // только строки, которые войдут в заказ: Базис-проект по номеру из отброшенных строк не создаётся
  const parsedRows = useMemo(() => importValidation.validatedRows.filter((row) => row.isValid), [importValidation.validatedRows]);
  const pdfProjectNumbers = useMemo(() => uniqueProjectNumbers(parsedRows), [parsedRows]);
  const projectNumbers = pdfProjectNumbers.length
    ? pdfProjectNumbers
    : (projectNumberOf(bazisManualNumber) ? [projectNumberOf(bazisManualNumber)!] : []);
  const bazisCardsQuery = useList({
    resource: 'doweling_orders_view',
    pagination: { pageSize: BAZIS_LOOKUP_PAGE },
    filters: [{ field: 'doweling_order_name', operator: 'in', value: projectNumbers.length ? projectNumbers : ['—'] }],
    meta: { fields: ['doweling_order_id', 'doweling_order_name', 'client_id', 'design_engineer_id', 'design_engineer'] },
    queryOptions: { enabled: validationOpen && projectNumbers.length > 0 },
  });
  const { data: employeesData } = useList({
    resource: 'employees',
    pagination: { pageSize: 1000 },
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    sorters: [{ field: 'full_name', order: 'asc' }],
    queryOptions: { enabled: validationOpen },
  });
  const bazisCardsData = bazisCardsQuery.data;
  const bazisCardsLoading = projectNumbers.length > 0 && (bazisCardsQuery.isLoading || bazisCardsQuery.isFetching);
  // поиск годится, только если завершён без ошибки и вернул все Базис-проекты с этими номерами
  const bazisLookupReady = projectNumbers.length === 0 || (
    !bazisCardsLoading && !bazisCardsQuery.isError && Boolean(bazisCardsData)
    && (bazisCardsData!.total ?? 0) <= (bazisCardsData!.data?.length ?? 0));
  const bazisCards = useMemo<BazisCardCandidate[]>(() => toBazisCards(bazisCardsData?.data), [bazisCardsData]);
  const employees = useMemo<EmployeeOption[]>(() => (employeesData?.data ?? []).map((employee: any) => ({
    id: Number(employee.employee_id),
    name: String(employee.full_name ?? ''),
  })), [employeesData]);
  // Базис-проекты, уже связанные в форме (в том числе только что созданные прошлым импортом и ещё не сохранённые),
  // тоже кандидаты: иначе второй PDF того же проекта предложил бы создать Базис-проект ещё раз
  const formLinkedCards = useMemo<BazisCardCandidate[]>(() => dowelingLinks
    .filter((link) => !link.delete_flag && link.doweling_order?.doweling_order_name)
    .map((link) => ({
      id: link.doweling_order_id,
      name: String(link.doweling_order?.doweling_order_name ?? ''),
      // клиент — настоящий: из поиска или из ответа создания; неизвестен — null
      clientId: bazisCards.find((card) => card.id === link.doweling_order_id)?.clientId
        ?? createdCardClientsRef.current.get(link.doweling_order_id) ?? null,
      designEngineerId: link.doweling_order?.design_engineer_id ?? null,
      designEngineer: link.doweling_order?.design_engineer ?? null,
    })), [bazisCards, dowelingLinks]);
  const bazisResolutions = useMemo(() => projectNumbers.map((number) => resolveBazisProject({
    number,
    cards: [...formLinkedCards, ...bazisCards],
    orderClientId,
    linkedCardIds: dowelingLinks.filter((link) => !link.delete_flag).map((link) => link.doweling_order_id),
  })), [bazisCards, formLinkedCards, dowelingLinks, orderClientId, projectNumbers.join('\u0001')]); // eslint-disable-line react-hooks/exhaustive-deps
  const designerText = pdfParser.result?.metadata.designerName ?? null;
  const matchedDesignerId = useMemo(() => matchEmployeeByShortName(designerText, employees), [designerText, employees]);
  // конструктор из PDF подставляется, пока пользователь не выбрал сам
  useEffect(() => {
    if (!bazisDesignerChosen) setBazisDesignEngineerId(matchedDesignerId);
  }, [bazisDesignerChosen, matchedDesignerId]);
  const products = useMemo(() => productSummary(parsedRows), [parsedRows]);
  const originalClientId = useOrderFormStore((state) => state.originalHeader?.client_id);
  const canCreateBazis = cardsSupported && can('doweling.create');
  // привязку проверяет сохранение заказа (doweling.update) — без права её не предлагаем
  const canLinkBazis = can('doweling.update');
  const bazisPlan = useMemo(() => planBazisActions({
    resolutions: bazisResolutions,
    skipped: bazisSkipped,
    hasClient: hasOrderClient,
    lookupReady: bazisLookupReady,
    canCreate: canCreateBazis,
    canLink: canLinkBazis,
    newOrder: !header.order_id,
    designEngineerId: bazisDesignEngineerId,
    unsavedClientChange: Boolean(header.order_id) && originalClientId != null
      && Number(originalClientId) !== orderClientId,
  }), [bazisDesignEngineerId, bazisLookupReady, bazisResolutions, bazisSkipped, canCreateBazis, canLinkBazis, hasOrderClient, header.order_id, orderClientId, originalClientId]);

  // Update reference data when loaded
  useEffect(() => {
    const refData: ReferenceData = {
      filmNameIndex: filmNameIndex.items,
      // Автосопоставление плёнок — только когда готовы и справочник, и индекс названий.
      filmNameIndexStatus: filmsLoading ? 'loading' : filmNameIndex.status,
      edgeTypes: (edgeTypesData?.data || []).map((item: any) => ({
        id: item.edge_type_id,
        name: item.edge_type_name,
      })),
      films: (filmsData?.data || []).map((item: any) => ({
        id: item.film_id,
        name: item.film_name,
      })),
      millingTypes: (millingTypesData?.data || []).map((item: any) => ({
        id: item.milling_type_id,
        name: item.milling_type_name,
      })),
      // Variant B: material resolution uses sheet_material_types
      sheetMaterialTypes: sortOptionsByRecency(
        (sheetMaterialTypesData?.data || []).map((item: any) => ({
          value: item.sheet_material_type_id,
          label: item.name,
          sortOrder: item.sort_order,
          isCuttable: item.is_cuttable != null ? Boolean(item.is_cuttable) : true,
        })),
        materialRecency.recentIds,
      ).map((item) => ({
        id: item.value,
        name: item.label,
        isCuttable: item.isCuttable,
      })),
    };
    importValidation.setReferenceData(refData);
  }, [edgeTypesData, filmsData, filmsLoading, filmNameIndex, sheetMaterialTypesData, millingTypesData, materialRecency.recentIds]);

  const visibleSteps = useMemo(
    () => STEPS.filter(step =>
      step.key !== 'mapping' || pdfParser.needsLayoutMapping || currentStep === 'mapping'),
    [pdfParser.needsLayoutMapping, currentStep],
  );
  const currentStepIndex = visibleSteps.findIndex(s => s.key === currentStep);

  const handlePdfUpload = useCallback((file: File) => {
    return runPageOwnedWorkspaceOperation(workspaceKey, 'order-pdf-import', async () => {
      setSectionMaterialOverrides({});
      const retained = retainWorkspaceAttachment({
        workspaceKey,
        attachmentKey: 'pdf-file',
        value: file,
        kind: 'file',
      });
      if (!retained) {
        const error = new Error('Лимит памяти черновиков исчерпан. Закройте другой импорт и повторите.');
        message.error(error.message);
        throw error;
      }
      return pdfParser.parseFile(file);
    });
  }, [pdfParser.parseFile, workspaceKey]);

  const handleSectionMaterialMappingChange = useCallback((
    sourceName: string,
    materialId: number,
  ) => {
    setSectionMaterialOverrides(current => ({
      ...current,
      [pdfSectionMaterialKey(sourceName)]: materialId,
    }));
  }, []);

  const handleNext = useCallback(async () => {
    if (currentStep === 'upload') {
      if (pdfParser.needsLayoutMapping) {
        setCurrentStep('mapping');
        return;
      }
      if (pdfParser.importRows.length > 0) {
        importValidation.processDirectRows(pdfParser.importRows);
        setCurrentStep('validation');
      }
      return;
    }
    if (currentStep === 'mapping') {
      const rows = await runPageOwnedWorkspaceOperation(
        workspaceKey,
        'order-pdf-import',
        pdfParser.confirmLayouts,
      );
      if (!rows) return;
      importValidation.processDirectRows(applyPdfSectionMaterialOverrides(
        rows,
        sectionMaterialOverrides,
        importValidation.referenceData.sheetMaterialTypes,
      ));
      setCurrentStep('validation');
    }
  }, [currentStep, pdfParser, importValidation, sectionMaterialOverrides, workspaceKey]);

  const handleBack = useCallback(() => {
    const idx = currentStepIndex;
    if (idx > 0) {
      const prevStep = visibleSteps[idx - 1].key;

      // Reset validation when going back
      if (currentStep === 'validation') {
        importValidation.reset();
      }

      setCurrentStep(prevStep);
    }
  }, [currentStepIndex, currentStep, importValidation, visibleSteps]);

  const handleClose = useCallback(() => {
    // Reset all state
    pdfParser.reset();
    importValidation.reset();
    setSectionMaterialOverrides({});
    setCurrentStep('upload');
    setBazisManualNumber('');
    setBazisProductFill('');
    setBazisSkipped(new Set());
    setBazisDesignEngineerId(null);
    setBazisDesignerChosen(false);
    bazisPendingRef.current = {};
    setBazisPendingNumbers([]);
    createdCardClientsRef.current = new Map();
    importGenerationRef.current += 1;
    setImporting(false);
    releaseWorkspaceAttachment(workspaceKey, 'pdf-file');
    deleteWorkspaceCheckpointAdapterState(workspaceKey, 'pdf-import-wizard');
    onClose();
  }, [pdfParser, importValidation, onClose, workspaceKey]);

  // закрыть, когда у создания Базис-проекта нет ответа, — только осознанно: Базис-проект мог уже появиться
  const requestClose = useCallback(() => {
    if (importing) return;
    const pending = Object.keys(bazisPendingRef.current);
    if (!pending.length) { handleClose(); return; }
    Modal.confirm({
      title: 'Закрыть импорт?',
      content: `Базис-проект ${pending.map((number) => `«${number}»`).join(', ')} мог быть создан — ответ сервера не пришёл. `
        + 'Если закрыть, проверьте Базис-проекты заказа вручную. Детали из PDF не импортированы.',
      okText: 'Закрыть',
      cancelText: 'Остаться',
      onOk: handleClose,
    });
  }, [handleClose, importing]);

  const linkCardInForm = useCallback((card: { id: number; name: string; designEngineerId: number | null; designEngineer: string | null; linkId?: number }) => {
    addDowelingLink({
      order_doweling_link_id: card.linkId,
      order_id: header.order_id ?? 0,
      doweling_order_id: card.id,
      doweling_order: {
        doweling_order_id: card.id,
        doweling_order_name: card.name,
        design_engineer_id: card.designEngineerId,
        design_engineer: card.designEngineer,
      },
    });
    updateHeaderField('doweling_order_id', card.id);
    updateHeaderField('doweling_order_name', card.name);
    updateHeaderField('design_engineer_id', card.designEngineerId ?? undefined);
    updateHeaderField('design_engineer', card.designEngineer ?? undefined);
  }, [addDowelingLink, header.order_id, updateHeaderField]);

  // Базис-проекты — та же команда, что быстрое создание в шапке заказа (POST /bazis/cards): сохранённый заказ
  // связывается в той же команде, новый — сохранением заказа (dowelingLinks). Ключ повтора на номер живёт,
  // пока окно открыто: повтор после потерянного ответа воспроизводит ту же команду, а не создаёт второй Базис-проект.
  const runBazisPlan = useCallback(async (items: BazisPlanItem[], owner: PageOwnedWorkspaceOperationContext) => runBazisActions(items, {
    orderClientId,
    canLink: canLinkBazis,
    assertOwner: owner.assertOwnerCurrent,
    revalidate: async () => {
      const fresh = await bazisCardsQuery.refetch();
      if (fresh.isError || !fresh.data) return 'error';
      // неполный ответ — как ошибка: среди непоказанных может быть этот Базис-проект
      if ((fresh.data.total ?? 0) > (fresh.data.data?.length ?? 0)) return 'error';
      return toBazisCards(fresh.data.data);
    },
    hasPendingCreate: (number) => Boolean(bazisPendingRef.current[number]),
    create: async (number) => {
      const orderDate = typeof header.order_date === 'string' ? header.order_date : '';
      // тело и ключ фиксируются при первой попытке и не пересобираются при повторе
      const pending = bazisPendingRef.current[number] ?? {
        request: buildCreateDowelingRequest({
          dowelingOrderName: number,
          designEngineerId: bazisDesignEngineerId!,
          operatorId: bazisDesignEngineerId!,
          productionStatusId: 1,
          dowelingOrderDate: /^\d{4}-\d{2}-\d{2}/.test(orderDate) ? orderDate.slice(0, 10) : new Date().toISOString().split('T')[0],
          orderId: header.order_id ?? null,
          clientId: header.order_id ? null : orderClientId,
          idempotencyKey: createDowelingIdempotencyKey('pdf-import-bazis-project'),
        }),
        designEngineerId: bazisDesignEngineerId,
        designEngineer: employees.find((employee) => employee.id === bazisDesignEngineerId)?.name ?? null,
      };
      setBazisPending(number, pending);
      try {
        const created = await dowelingApi.create(pending.request);
        const card = {
          id: created.dowelingOrder.dowelingOrderId,
          name: created.dowelingOrder.dowelingOrderName,
          clientId: created.dowelingOrder.clientId ?? orderClientId,
          linkId: created.link?.orderDowelingLinkId,
          designEngineerId: pending.designEngineerId,
          designEngineer: pending.designEngineer,
        };
        createdCardClientsRef.current.set(card.id, card.clientId);
        setBazisPending(number, null);
        return card;
      } catch (error) {
        // сервер ответил отказом — команда не выполнена (транзакция откатилась): повторять её незачем, следующая
        // попытка соберёт команду заново (другой конструктор) или номер можно снять. Иначе исход неизвестен — повтор.
        setBazisPending(number, pendingAfterFailure(pending, isDefinitiveRejection(error)));
        throw new Error(isOutdatedBackendError(error) ? OUTDATED_BACKEND_MESSAGE : (error as Error)?.message || 'Неизвестная ошибка');
      }
    },
    link: (card) => linkCardInForm({ ...card }),
    linked: (card) => linkCardInForm({
      id: card.id,
      name: card.name,
      linkId: card.linkId,
      designEngineerId: card.designEngineerId ?? null,
      designEngineer: card.designEngineer ?? null,
    }),
  }), [bazisCardsQuery, bazisDesignEngineerId, canLinkBazis, employees, header.order_date, header.order_id, linkCardInForm, orderClientId, setBazisPending]);

  const handleImport = useCallback(async () => {
    const validRows = importValidation.getValidRows();
    if (validRows.length === 0) {
      message.warning('Нет строк для импорта');
      return;
    }
    if (importing) return;
    if (bazisPlan.blockers.length) {
      message.warning(bazisPlan.blockers[0]);
      return;
    }
    const generation = importGenerationRef.current;
    setImporting(true);
    let bazisDone: string[] = [];
    try {
      // сначала Базис-проекты: при ошибке детали не вставляются, окно остаётся открытым для повтора
      let outcome: Awaited<ReturnType<typeof runBazisPlan>>;
      try {
        outcome = await runPageOwnedWorkspaceOperation(workspaceKey, 'order-pdf-import', (owner) => runBazisPlan(withPendingCreates(Object.keys(bazisPendingRef.current), bazisPlan.items), owner));
      } catch (error) {
        // сессия сменилась (вошёл другой пользователь): результат прежнего не показывается и в форму не попадает
        if (isWorkspaceOperationOwnershipLost(error)) return;
        throw error;
      }
      if (generation !== importGenerationRef.current) return;
      bazisDone = outcome.done;
      if (outcome.failed) {
        const stuck = bazisPendingRef.current[outcome.failed.number]?.uncertain;
        notification.error({
          message: stuck
            ? `Базис-проект «${outcome.failed.number}»: исход создания неизвестен — детали ещё не импортированы`
            : `Базис-проект «${outcome.failed.number}» не создан — детали ещё не импортированы`,
          description: stuck
            ? `${outcome.failed.message} Базис-проект мог быть создан первой попыткой: повторите позже или закройте импорт и проверьте поле «Базис-проекты» заказа.`
            : `${outcome.failed.message} Нажмите «Импортировать» ещё раз или снимите отметку.`,
        });
        return;
      }
    } finally {
      if (generation === importGenerationRef.current) setImporting(false);
    }
    const manualProject = pdfProjectNumbers.length ? null : projectNumberOf(bazisManualNumber) ?? (bazisManualNumber.trim() || null);
    const productFill = bazisProductFill.trim() || null;

    let importedDetails = 0;
    const usedMaterialIds = new Set<number>();

    for (const row of validRows) {
      const height = row.height || 0;
      const width = row.width || 0;
      const quantity = row.quantity || 1;

      const area = calculateOrderDetailArea(height, width, quantity);

      const detail = {
        height,
        width,
        quantity,
        area,
        edge_type_id: row.edge_type_id || IMPORT_DEFAULTS.edge_type_id,
        film_id: row.film_id || null,
        // Variant B: material_id is always null; sheet_material_type_id carries the reference
        material_id: null,
        sheet_material_type_id: row.sheet_material_type_id || null,
        milling_type_id: row.milling_type_id || IMPORT_DEFAULTS.milling_type_id,
        priority: IMPORT_DEFAULTS.priority,
        note: row.note || null,
        basis_project: row.basisProject || manualProject,
        basis_product: row.basisProduct || productFill,
        basis_data: row.basisData || null,
        basis_designation: row.basisDesignation || null,
        detail_name: row.detailName || null,
        doweling: row.doweling === true || /присадка/i.test(row.note ?? ''),
      };

      addPdfImportedDetail(detail);
      if (Number.isSafeInteger(row.sheet_material_type_id) && Number(row.sheet_material_type_id) > 0) {
        usedMaterialIds.add(Number(row.sheet_material_type_id));
      }
      importedDetails++;
    }

    usedMaterialIds.forEach(materialRecency.promote);
    recalculateFinancials();

    message.success([`Импортировано ${importedDetails} деталей`, ...bazisDone].join('; '));

    // Close modal
    handleClose();
  }, [importValidation, addPdfImportedDetail, materialRecency.promote, recalculateFinancials, handleClose, importing, pdfProjectNumbers.length, bazisManualNumber, bazisProductFill, bazisPlan, runBazisPlan, workspaceKey]);

  // Validation for next button
  const canGoNext = useMemo(() => {
    switch (currentStep) {
      case 'upload':
        return (
          (pdfParser.importRows.length > 0 || pdfParser.needsLayoutMapping)
          && !pdfParser.isLoading
        );
      case 'mapping':
        return pdfParser.genericTables.length > 0 && !sheetMaterialTypesLoading;
      case 'validation':
        return importValidation.stats.validRows > 0;
      default:
        return false;
    }
  }, [currentStep, pdfParser, importValidation.stats, sheetMaterialTypesLoading]);

  const renderStepContent = () => {
    switch (currentStep) {
      case 'upload':
        return (
          <PdfUploadStep
            isLoading={pdfParser.isLoading}
            error={pdfParser.error}
            fileName={pdfParser.fileName}
            result={pdfParser.result}
            importRows={pdfParser.importRows}
            needsLayoutMapping={pdfParser.needsLayoutMapping}
            detectedTables={pdfParser.genericTables.length}
            onFileUpload={handlePdfUpload}
          />
        );

      case 'validation':
        return (
          <>
          <PdfBazisMatchPanel
            resolutions={bazisResolutions}
            numberFromPdf={pdfProjectNumbers.length > 0}
            manualNumber={bazisManualNumber}
            onManualNumberChange={setBazisManualNumber}
            skipped={bazisSkipped}
            onSkippedChange={(number, skip) => setBazisSkipped((current) => {
              const next = new Set(current);
              if (skip) next.add(number); else next.delete(number);
              return next;
            })}
            hasClient={hasOrderClient}
            clientSelectProps={clientSelectProps}
            onClientChange={(clientId) => updateHeaderField('client_id', clientId ?? undefined)}
            canCreate={canCreateBazis}
            canLink={canLinkBazis}
            pendingNumbers={bazisPendingNumbers}
            newOrder={!header.order_id}
            lookupFailed={projectNumbers.length > 0 && bazisCardsQuery.isError}
            blockers={bazisPlan.blockers}
            loading={bazisCardsLoading}
            designerText={designerText}
            designerMatched={matchedDesignerId != null}
            employees={employees}
            designEngineerId={bazisDesignEngineerId}
            onDesignEngineerChange={(id) => { setBazisDesignerChosen(true); setBazisDesignEngineerId(id); }}
            products={products.products}
            rowsWithoutProduct={products.missing}
            productFill={bazisProductFill}
            onProductFillChange={setBazisProductFill}
          />
          <ValidationStep
            validatedRows={importValidation.validatedRows}
            referenceData={importValidation.referenceData}
            stats={importValidation.stats}
            unresolvedRefs={importValidation.unresolvedRefs}
            onUpdateRow={importValidation.updateRow}
            onRemoveRow={importValidation.removeRow}
            onBatchReplace={importValidation.batchReplaceReference}
            onMaterialUsed={materialRecency.promote}
          />
          </>
        );

      case 'mapping':
        return (
          <PdfLayoutMappingStep
            tables={pdfParser.genericTables}
            mappings={pdfParser.layoutMappings}
            matches={pdfParser.patternMatches}
            issues={pdfParser.layoutIssues}
            sheetMaterialTypes={importValidation.referenceData.sheetMaterialTypes}
            sheetMaterialTypesLoading={sheetMaterialTypesLoading}
            sectionMaterialOverrides={sectionMaterialOverrides}
            onTargetChange={pdfParser.setColumnTarget}
            onSectionMaterialMappingChange={handleSectionMaterialMappingChange}
            onGeometryCandidateRoleChange={pdfParser.setGeometryCandidateRole}
            onUnresolvedLineAction={pdfParser.setUnresolvedLineAction}
          />
        );

      default:
        return null;
    }
  };

  return (
      <Modal
        title={
          <Space>
            <FilePdfOutlined style={{ color: '#f5222d' }} />
            <span>Импорт деталей из PDF</span>
            {pdfParser.result?.metadata.orderNumber && (
              <span style={{ fontWeight: 'normal', color: '#666' }}>
                — Базис-проект №{pdfParser.result.metadata.orderNumber}
              </span>
            )}
          </Space>
        }
        open={open}
        // пока создаётся Базис-проект, окно не закрывается: его ответ должен дойти до формы этого импорта
        onCancel={importing ? undefined : requestClose}
        closable={!importing}
        maskClosable={!importing}
        width={1200}
        style={{ top: 20 }}
        bodyStyle={{
          minHeight: 'min(500px, calc(100dvh - 200px))',
          maxHeight: 'calc(100dvh - 200px)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <Button
              onClick={handleBack}
              disabled={currentStepIndex === 0 || importing}
              icon={<ArrowLeftOutlined />}
            >
              Назад
            </Button>
            <Space>
              <Button onClick={requestClose} disabled={importing}>Отмена</Button>
              {currentStep === 'validation' ? (
                <Button
                  type="primary"
                  onClick={() => void handleImport()}
                  loading={importing}
                  disabled={importValidation.stats.validRows === 0 || importValidation.filmIndexLoading || bazisPlan.blockers.length > 0}
                >
                  Импортировать ({importValidation.stats.validRows} строк)
                </Button>
              ) : (
                <Button
                  type="primary"
                  onClick={handleNext}
                  disabled={!canGoNext}
                  icon={<ArrowRightOutlined />}
                >
                  Далее
                </Button>
              )}
            </Space>
          </div>
        }
        modalRender={(modal) => (
          <DraggableModalWrapper open={open} workspaceKey={workspaceKey}>
            {modal}
          </DraggableModalWrapper>
        )}
      >
        <Steps
          current={currentStepIndex}
          items={visibleSteps.map(s => ({ key: s.key, title: s.title, icon: s.icon }))}
          style={{ marginBottom: 24, flexShrink: 0 }}
          size="small"
        />

        <div
          data-testid="pdf-import-step-scroll"
          style={{ flex: 1, minHeight: 0, overflow: 'auto', overscrollBehavior: 'contain' }}
        >
          {pdfParser.patternSaveWarning && (
            <Alert
              type="warning"
              showIcon
              message={pdfParser.patternSaveWarning}
              style={{ marginBottom: 12 }}
            />
          )}
          {renderStepContent()}
        </div>
      </Modal>
  );
};

function readPdfImportStep(value: unknown): PdfImportStep {
  return value === 'mapping' || value === 'validation' ? value : 'upload';
}

function readPdfSectionOverrides(value: unknown): PdfSectionMaterialOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, materialId]) => (
    typeof materialId === 'number' && Number.isSafeInteger(materialId) && materialId > 0
      ? [[key, materialId]]
      : []
  )));
}

function readPdfParserCheckpoint(value: unknown): PdfParserCheckpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const checkpoint = value as unknown as PdfParserCheckpoint;
  return Array.isArray(checkpoint.importRows)
    && Array.isArray(checkpoint.genericTables)
    && checkpoint.layoutMappings !== null
    && typeof checkpoint.layoutMappings === 'object'
    && Array.isArray(checkpoint.patternMatches)
    && Array.isArray(checkpoint.layoutIssues)
    && checkpoint.unresolvedLineActions !== null
    && typeof checkpoint.unresolvedLineActions === 'object'
    ? checkpoint
    : null;
}

function readPdfValidatedRows(value: unknown): ValidatedRow[] {
  return Array.isArray(value)
    ? value.filter((row): row is ValidatedRow => (
        !!row && typeof row === 'object' && !Array.isArray(row)
        && typeof row.isValid === 'boolean'
        && Array.isArray(row.errors)
        && Array.isArray(row.warnings)
      ))
    : [];
}
