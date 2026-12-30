// Order Show Header (Read-only summary for show page)
import { withRoundSuffix } from '../../../../api/orderReworkApi';
// Adapted from OrderHeaderSummary for use with props instead of store

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tag, Space, Typography, Dropdown } from 'antd';
import type { MenuProps } from 'antd';
import { ArrowLeftOutlined, StarOutlined, EyeOutlined, PhoneOutlined, WalletOutlined } from '@ant-design/icons';
import { useList } from '../../../../query/orderLifecycleQueries';
import { useNavigate } from 'react-router-dom';
import { useOpenWithOrigin } from '../../../../utils/backToOrigin';
import { formatNumber } from '../../../../utils/numberFormat';
import { CURRENCY_SYMBOL } from '../../../../config/currency';
import { getMaterialColor } from '../../../../config/displayColors';
import { resolveHeaderMaterialName } from '../../../../utils/materialDisplayName';
import { ProductionStagesDisplay } from '../../../../components/ProductionStagesDisplay';
import { SETTING_KEYS } from '../../../../hooks/useAppSettings';
import { useOrderAppSettings } from '../../../../hooks/useOrderAppSettings';
import { buildProductionStagesDisplayConfig } from '../../../../utils/productionWorkflow';
import type { ProductionStatusRef, ProductionWorkflowConfig } from '../../../../types/productionWorkflow';
import { RowSeparator } from './RowSeparator';
import dayjs from 'dayjs';
import { calculateOrderTotalArea } from '../../../../utils/orderArea';
import { buildStageMarksSignature, resolveOrderStageCodes } from '../../currentProductionStatus';
import { useOperationalUi } from '../../../../ui-operational/OperationalPrimitives';
import { can } from '../../../../utils/permissions';
import { featureFlags } from '../../../../config/featureFlags';
import { collectOrderBasisProjects } from './orderBasisProjects';
import { resolveOrderBasisProject } from '../../../../utils/orderBasisProject';
import { getDowelingOrderShowPath } from '../../utils/dowelingOrderPaths';
import { canQueryHasuraResource } from '../../../../utils/resourcePermissions';
import { authSession } from '../../../../api/authSession';
import { buildOrderHeaderMaterialSummaryItems } from '../../orderMaterialsSummary';
import type { OrderHdfDetail } from '../../../../types/orders';
import { useOptionalUiVariant } from '../../../../ui-variant/UiVariantProvider';
import { orderDeadlineHint, orderStatusTone, paymentStatusTone } from '../../orderListWorkbench';
import { initials as clientInitials } from './OrderShowWorkbenchSide';
import { OrderShowCompactBar } from './OrderShowCompactBar';
import { shortOrderMaterials } from './orderBarModel';

const { Text } = Typography;

interface OrderShowHeaderProps {
  record: any; // order record from orders_view
  details: any[]; // order details array
  dowelingLinks?: any[]; // doweling links with nested doweling_order
  compactSticky?: boolean;
  // SP3: server-resolved COALESCE(sheet, material) display names from the parent
  // (order_details_view per detail / orders_view header). Preferred over the
  // internal materials fetch so sheet orders never show the (hidden) shadow name.
  detailMaterialNames?: string[];
  headerMaterialName?: string | null;
  showFinancials?: boolean;
  hdfDetails?: OrderHdfDetail[];
  /** «NewLine» page head: page-level actions rendered at the right of the title. */
  actions?: React.ReactNode;
  /** Compact bar: the page head's actions as icons, shown while the head is scrolled away. */
  compactActions?: React.ReactNode;
  /** quick buttons of that bar, shown while there is spare room; the reserve is what a click adds to the actions */
  compactQuick?: React.ReactNode;
  compactQuickReserve?: number;
  /** Compact bar: it needs (or no longer needs) the second row. */
  onCompactTwoRowsChange?: (twoRows: boolean) => void;
  /** «NewLine» page head: project code shown in the sub line. */
  projectLabel?: string | null;
  /** the project's card (`/projects/show/:id`) opens on a click on the project code */
  projectId?: number | null;
  onAddPayment?: () => void;
  /** Re-reads the order: the stage letters come from the backend projection. */
  onRefreshOrder?: () => void;
}

export const OrderShowHeader: React.FC<OrderShowHeaderProps> = ({
  record,
  details,
  dowelingLinks = [],
  compactSticky = false,
  detailMaterialNames,
  headerMaterialName,
  showFinancials = true,
  hdfDetails = [],
  actions,
  compactActions,
  compactQuick,
  compactQuickReserve,
  onCompactTwoRowsChange,
  projectLabel,
  projectId = null,
  onAddPayment,
  onRefreshOrder,
}) => {
  const navigate = useNavigate();
  // client and project open in their cards; the card's back arrow returns to this order
  const openWithOrigin = useOpenWithOrigin(record?.order_name ? `Заказ ${record.order_name}` : 'Заказ');
  const isOperational = useOperationalUi();
  const isWorkbench = useOptionalUiVariant()?.variant === 'workbench';
  const { getSetting } = useOrderAppSettings();
  const canViewEmployees = !featureFlags.useBackendPermissions || can('employees.view');
  const canViewReferences = !featureFlags.useBackendPermissions || can('references.view');
  const canViewProductionReferences = !featureFlags.useBackendPermissions || can('production.view');
  const canViewClients = !featureFlags.useBackendPermissions || can('clients.view');

  // State for client context menu
  const [clientMenuOpen, setClientMenuOpen] = useState(false);

  // Get the latest (last added) doweling link for header display
  const latestDowelingLink = useMemo(() => {
    if (!dowelingLinks || dowelingLinks.length === 0) return null;
    return dowelingLinks[dowelingLinks.length - 1];
  }, [dowelingLinks]);

  // Client context menu items
  const clientMenuItems: MenuProps['items'] = useMemo(() => {
    if (!record?.client_id || !canViewClients) return [];
    return [
      {
        key: 'view-client',
        icon: <EyeOutlined />,
        label: 'Просмотр клиента',
        onClick: () => {
          setClientMenuOpen(false);
          openWithOrigin(`/clients/show/${record.client_id}`);
        },
      },
    ];
  }, [canViewClients, record?.client_id, openWithOrigin]);
  const clientLinkTo = record?.client_id && canViewClients ? `/clients/show/${record.client_id}` : null;
  const projectLinkTo = projectId ? `/projects/show/${projectId}` : null;

  // Load employees for design_engineer lookup
  const { data: employeesData } = useList({
    resource: 'employees',
    pagination: { pageSize: 1000 },
    queryOptions: { enabled: canViewEmployees },
  });

  const employeesMap = useMemo(() => new Map(
    (employeesData?.data || []).map((e: any) => [e.employee_id, e.full_name])
  ), [employeesData]);

  // Calculate totals from details
  const totals = useMemo(() => {
    const positions_count = details.length;
    const parts_count = details.reduce((sum, d) => sum + (d.quantity || 0), 0);
    const total_area = calculateOrderTotalArea(details);

    return {
      positions_count,
      parts_count,
      total_area,
    };
  }, [details]);

  // Get unique material IDs from details
  const uniqueMaterialIds = useMemo(() => {
    const ids = details
      .map(d => d.material_id)
      .filter((id): id is number => id !== null && id !== undefined);
    return [...new Set(ids)];
  }, [details]);

  // Load materials list
  const { data: materialsData } = useList({
    resource: 'materials',
    filters: uniqueMaterialIds.length > 0 ? [
      { field: 'material_id', operator: 'in', value: uniqueMaterialIds }
    ] : [],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: uniqueMaterialIds.length > 0 && canViewReferences,
    },
  });

  // Load client phones
  const { data: clientPhonesData } = useList({
    resource: 'client_phones',
    filters: [
      { field: 'client_id', operator: 'eq', value: record?.client_id },
    ],
    pagination: { pageSize: 100 },
    queryOptions: {
      enabled: !!record?.client_id && canViewClients,
    },
  });

  // Format phone number as "8 xxx xxx xxxx"
  const formatPhone = (phone: string): string => {
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 11) {
      return `8 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7, 11)}`;
    } else if (digits.length === 10) {
      return `8 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 10)}`;
    }
    return phone;
  };

  // Find primary phone (or first available)
  const primaryPhone = useMemo(() => {
    const phones = clientPhonesData?.data || [];
    const primary = phones.find((p: any) => p.is_primary);
    const phoneNumber = primary?.phone_number || phones[0]?.phone_number;
    return phoneNumber ? formatPhone(phoneNumber) : null;
  }, [clientPhonesData]);

  // SP3: prefer the server-resolved COALESCE names from the parent; fall back to
  // the order header's own material (header-only orders), then to the internal
  // materials fetch (legacy safety). Never resolves the hidden shadow name.
  const resolvedMaterialNames = useMemo(() => {
    const fromParent = (detailMaterialNames || [])
      .map(n => (n == null ? '' : String(n).trim()))
      .filter(Boolean);
    if (fromParent.length > 0) return Array.from(new Set(fromParent));
    const headerName = resolveHeaderMaterialName({
      material_name_resolved: headerMaterialName ?? undefined,
      material_name: record?.material_name,
    });
    if (headerName) return [headerName];
    return (materialsData?.data || [])
      .map((m: any) => m.material_name)
      .filter(Boolean);
  }, [detailMaterialNames, headerMaterialName, record?.material_name, materialsData]);

  const materialSummaryItems = useMemo(
    () => buildOrderHeaderMaterialSummaryItems(resolvedMaterialNames, hdfDetails),
    [resolvedMaterialNames, hdfDetails],
  );

  // Create materials summary string
  const materialsSummary = materialSummaryItems.length > 0
    ? materialSummaryItems.map((item) => item.label).join(', ')
    : '—';
  const basisProjects = useMemo(() => collectOrderBasisProjects(details || []), [details]);
  // Load all production statuses for mapping
  const { data: allProductionStatusesData } = useList({
    resource: 'production_statuses',
    pagination: { pageSize: 100 },
    // IMPORTANT: explicit is_active filter disables dataProvider auto-filter, so we can map inactive statuses too
    filters: [{ field: 'is_active', operator: 'in', value: [true, false] }],
    sorters: [{ field: 'sort_order', order: 'asc' }, { field: 'production_status_id', order: 'asc' }],
    queryOptions: { enabled: canViewProductionReferences },
  });

  const statusesForWorkflow: ProductionStatusRef[] = useMemo(() => {
    return (allProductionStatusesData?.data || []).map((s: any) => ({
      production_status_id: s.production_status_id,
      production_status_code: s.production_status_code,
      production_status_name: s.production_status_name,
      sort_order: s.sort_order,
      color: s.color,
      is_active: !!s.is_active,
    }));
  }, [allProductionStatusesData]);

  const workflow = getSetting<ProductionWorkflowConfig>(SETTING_KEYS.PRODUCTION_WORKFLOW_DEFAULT);

  const productionWorkflowDisplay = useMemo(() => {
    if (!statusesForWorkflow || statusesForWorkflow.length === 0) return undefined;
    return buildProductionStagesDisplayConfig({
      workflow,
      statuses: statusesForWorkflow,
      workflowKey: SETTING_KEYS.PRODUCTION_WORKFLOW_DEFAULT,
    }).display;
  }, [workflow, statusesForWorkflow]);

  // Letters are the backend projection of the order (all live details passed the
  // stage, or a manual mark); manual ones are shown in another colour.
  const currentProductionStatusCodes = useMemo(
    () => resolveOrderStageCodes(record?.passed_production_status_codes ?? record?.passedProductionStatusCodes),
    [record?.passed_production_status_codes, record?.passedProductionStatusCodes],
  );
  const manualProductionStatusCodes = useMemo(
    () => resolveOrderStageCodes(record?.manual_production_status_codes ?? record?.manualProductionStatusCodes),
    [record?.manual_production_status_codes, record?.manualProductionStatusCodes],
  );
  // Detail and HDF stages change the letters on the backend, so a stage change
  // on the page (live updates included) re-reads the order.
  const detailStageSignature = useMemo(
    () => buildStageMarksSignature(details || [], hdfDetails),
    [details, hdfDetails],
  );
  const stageSignatureRef = useRef(detailStageSignature);
  useEffect(() => {
    if (stageSignatureRef.current === detailStageSignature) return;
    stageSignatureRef.current = detailStageSignature;
    onRefreshOrder?.();
  }, [detailStageSignature, onRefreshOrder]);

  const fallbackBasisProjectName =
    latestDowelingLink?.doweling_order?.doweling_order_name ||
    record?.doweling_order_name ||
    null;
  const basisProjectSummary =
    basisProjects.length > 0 ? basisProjects.join(', ') : fallbackBasisProjectName;
  // Базис-проекты — ссылки на свои карточки (с возвратом в заказ): из деталей — карточка XML-проекта,
  // иначе — карточка присадки, связанной с заказом
  const canOpenBazisProjects = featureFlags.useBackendBazis && can('bazis.view');
  // имя Базис-проекта из деталей без ссылки на XML-проект — это номер присадки («Базис-проекты»): найти её по имени
  const xmlProjectPathByName = useMemo(() => {
    const byName = new Map<string, string | null>();
    for (const detail of details || []) {
      const resolved = resolveOrderBasisProject(detail as never);
      if (!resolved.name || byName.get(resolved.name)) continue;
      byName.set(resolved.name, canOpenBazisProjects && resolved.projectId ? `/bazis/projects/${resolved.projectId}` : null);
    }
    return byName;
  }, [canOpenBazisProjects, details]);
  const dowelingIdByName = useMemo(() => {
    const byName = new Map<string, unknown>();
    for (const link of dowelingLinks || []) {
      const name = String(link?.doweling_order?.doweling_order_name ?? link?.doweling_order_name ?? '').trim();
      const id = link?.doweling_order?.doweling_order_id ?? link?.doweling_order_id;
      if (name && id != null) byName.set(name, id);
    }
    return byName;
  }, [dowelingLinks]);
  const unresolvedBasisNames = basisProjects.filter((name) => !xmlProjectPathByName.get(name) && !dowelingIdByName.has(name));
  const { data: dowelingByNameData } = useList({
    resource: 'doweling_orders_view',
    filters: [{ field: 'doweling_order_name', operator: 'in', value: unresolvedBasisNames }],
    pagination: { pageSize: 20 },
    queryOptions: {
      enabled: unresolvedBasisNames.length > 0 && canQueryHasuraResource('doweling_orders_view', authSession.getUser()),
    },
  });
  const basisProjectLinks = useMemo(() => {
    if (basisProjects.length > 0) {
      const foundByName = new Map<string, unknown>();
      for (const row of (dowelingByNameData?.data ?? []) as any[]) {
        const name = String(row?.doweling_order_name ?? '').trim();
        if (name && !foundByName.has(name)) foundByName.set(name, row?.doweling_order_id);
      }
      return basisProjects.map((name) => ({
        name,
        to: xmlProjectPathByName.get(name)
          ?? getDowelingOrderShowPath(dowelingIdByName.get(name) ?? foundByName.get(name)),
      }));
    }
    if (!fallbackBasisProjectName) return [];
    const dowelingOrderId = latestDowelingLink?.doweling_order?.doweling_order_id ?? latestDowelingLink?.doweling_order_id ?? record?.doweling_order_id;
    return [{ name: fallbackBasisProjectName, to: getDowelingOrderShowPath(dowelingOrderId) }];
  }, [basisProjects, dowelingByNameData, dowelingIdByName, fallbackBasisProjectName, latestDowelingLink, record?.doweling_order_id, xmlProjectPathByName]);
  const basisProjectNodes = basisProjectLinks.map((item, index) => (
    <React.Fragment key={`${item.name}-${index}`}>
      {index > 0 ? ', ' : null}
      {item.to ? (
        <a
          className="order-basis-project-link"
          style={{ color: '#DC2626', fontWeight: 600 }}
          href={item.to}
          title="Открыть карточку Базис-проекта"
          onClick={(event) => { event.preventDefault(); openWithOrigin(item.to as string); }}
        >
          {item.name}
        </a>
      ) : <span className="order-basis-project-link order-basis-project-link--static" style={{ color: '#DC2626', fontWeight: 600 }}>{item.name}</span>}
    </React.Fragment>
  ));
  const totalAmount = Number(record?.total_amount) || 0;
  const finalAmount = Number(record?.final_amount) || totalAmount || 0;
  const paidAmount = Number(record?.paid_amount) || 0;
  const discount = Number(record?.discount) || 0;
  const surcharge = Number(record?.surcharge) || 0;
  const remainingAmount = Math.max(0, finalAmount - paidAmount);
  const compactFinanceItems = [
    `${formatNumber(finalAmount, 2)} ${CURRENCY_SYMBOL}`,
    discount > 0 ? `скид. ${formatNumber(discount, 2)} ${CURRENCY_SYMBOL}` : null,
    surcharge > 0 ? `нац. ${formatNumber(surcharge, 2)} ${CURRENCY_SYMBOL}` : null,
    paidAmount > 0 ? `опл. ${formatNumber(paidAmount, 2)} ${CURRENCY_SYMBOL}` : null,
    remainingAmount > 0 ? `ост. ${formatNumber(remainingAmount, 2)} ${CURRENCY_SYMBOL}` : null,
  ].filter(Boolean);
  const compactMaterialSummary = materialsSummary;

  if (isOperational) {
    const deadlineAt = record?.planned_completion_date ? dayjs(record.planned_completion_date) : null;
    const daysToDeadline = deadlineAt ? deadlineAt.startOf('day').diff(dayjs().startOf('day'), 'day') : null;
    const orderStatusName = record?.order_status_name || 'Не назначен';
    const paymentStatusName = record?.payment_status_name || 'Не назначен';

    return (
      <div
        className={`order-show-operational-summary${compactSticky ? ' order-show-operational-summary--compact' : ''}`}
        aria-label="Сводка заказа"
      >
        <div className="order-show-operational-summary__primary">
          <strong>{record?.order_name || 'Заказ'}</strong>
          <Tag
            color={
              orderStatusName === 'Готов к выдаче'
                ? '#059669'
                : orderStatusName === 'Предварительный'
                  ? '#91caff'
                  : '#4F46E5'
            }
          >
            {withRoundSuffix(record?.order_status_name || 'Не назначен', record?.production_round)}
          </Tag>
          {showFinancials && (
            <Tag
              color={
                paymentStatusName === 'Оплачен'
                  ? '#059669'
                  : paymentStatusName === 'Не оплачен'
                    ? '#DC2626'
                    : '#D97706'
              }
            >
              {record?.payment_status_name || 'Не назначен'}
            </Tag>
          )}
        </div>
        <div className="order-show-operational-summary__metric">
          <strong>{record?.client_name || '—'}</strong>
          <small>{primaryPhone ? `Тел.: ${primaryPhone}` : 'Телефон не указан'}</small>
        </div>
        <div className="order-show-operational-summary__metric">
          <strong>
            {record?.order_date ? dayjs(record.order_date).format('DD.MM') : '—'}
            {' — '}
            {record?.planned_completion_date ? dayjs(record.planned_completion_date).format('DD.MM.YYYY') : '—'}
          </strong>
          <small>
            {daysToDeadline == null
              ? 'Срок не указан'
              : daysToDeadline >= 0
                ? `Срок выдачи через ${daysToDeadline} дн.`
                : `Просрочено на ${Math.abs(daysToDeadline)} дн.`}
          </small>
        </div>
        <div className="order-show-operational-summary__metric">
          <strong>{materialsSummary}</strong>
          <small>{`${totals.parts_count} деталей · ${formatNumber(totals.total_area, 2)} м²`}</small>
        </div>
        {showFinancials && (
          <div className="order-show-operational-summary__money">
            <strong>{formatNumber(finalAmount, 0)} {CURRENCY_SYMBOL}</strong>
            <small>{`Оплачено ${formatNumber(paidAmount, 0)} ${CURRENCY_SYMBOL}`}</small>
          </div>
        )}
      </div>
    );
  }

  if (isWorkbench) {
    // «NewLine»: шапка страницы и плитки показателей из тех же данных, что сводка ниже.
    const orderStatusName = record?.order_status_name || 'Не назначен';
    const paymentStatusName = record?.payment_status_name || 'Не назначен';
    const deadlineAt = record?.planned_completion_date ? dayjs(record.planned_completion_date) : null;
    const deadlineHint = orderDeadlineHint(record ?? {});
    const discountPercent = totalAmount > 0 ? (discount / totalAmount) * 100 : 0;
    const paidShare = finalAmount > 0 ? Math.min(1, paidAmount / finalAmount) : 0;
    // тиын показываем только когда они есть: «160 381 ₸», но «7 818,65 ₸»
    const money = (value: number) => `${formatNumber(value, Math.abs(value * 100 - Math.round(value) * 100) < 0.5 ? 0 : 2)} ${CURRENCY_SYMBOL}`;
    const constructorName = basisProjects.length === 0
      ? (latestDowelingLink?.doweling_order?.design_engineer_id
        ? employeesMap.get(latestDowelingLink.doweling_order.design_engineer_id) || '—'
        : !latestDowelingLink && record?.design_engineer ? record.design_engineer : null)
      : null;
    const statusPills = (
      <>
        <span className="wb-pill wb-pill--lg" data-tone={orderStatusTone(record?.order_status_name)}>
          {orderStatusName}
        </span>
        {showFinancials && (
          <span className="wb-pill wb-pill--lg" data-tone={paymentStatusTone(record?.payment_status_name)}>
            {paymentStatusName}
          </span>
        )}
      </>
    );

    if (compactSticky) {
      const orderLabel = `Заказ ${record?.order_name || ''}`;
      const clientLabel = `${record?.client_name || '—'}${deadlineAt ? ` · срок ${deadlineAt.format('DD.MM')}` : ''}`;
      const factLabel = `${formatNumber(totals.parts_count, 0)} дет. · ${formatNumber(totals.total_area, 2)} м²`;
      const materialsLabel = shortOrderMaterials(materialSummaryItems.map((item) => item.colorName));
      return (
        <OrderShowCompactBar
          className="wb-order-bar"
          contentKey={JSON.stringify([
            orderLabel, orderStatusName, paymentStatusName, clientLabel, factLabel, materialsLabel,
            showFinancials, finalAmount, remainingAmount, currentProductionStatusCodes, productionWorkflowDisplay?.displayOrderCodes,
          ])}
          onTwoRowsChange={onCompactTwoRowsChange}
          main={<>
            <b className="wb-order-bar__title">{orderLabel}</b>
            {statusPills}
            <span className="wb-order-bar__meta" title={clientLabel}>{clientLabel}</span>
            {showFinancials && (
              <span className="wb-order-bar__fact" title="Сумма заказа и оплата">
                <b>{money(finalAmount)}</b>
                {remainingAmount > 0
                  ? <> · <span data-tone="warning">остаток {money(remainingAmount)}</span></>
                  : <> · <span data-tone="ready">оплачен полностью</span></>}
              </span>
            )}
          </>}
          extra={<>
            <span className="wb-order-bar__fact wb-order-bar__materials" title={`Материал заказа: ${materialsSummary}`}>
              <b>{materialsLabel || '—'}</b>
            </span>
            <span className="wb-order-bar__fact" title="Состав заказа">{factLabel}</span>
            {currentProductionStatusCodes.length > 0 && (
              <span className="wb-order-bar__production">
                <ProductionStagesDisplay
                  passedCodes={currentProductionStatusCodes}
                  manualCodes={manualProductionStatusCodes}
                  displayOrderCodes={productionWorkflowDisplay?.displayOrderCodes}
                  codeToLetter={productionWorkflowDisplay?.codeToLetter}
                  codeToName={productionWorkflowDisplay?.codeToName}
                  fontSize={12}
                  passedColor="#52c41a"
                  showTooltip={true}
                />
              </span>
            )}
          </>}
          actions={compactActions}
          quick={compactQuick}
          quickReserve={compactQuickReserve}
        />
      );
    }

    const clientName = clientLinkTo ? (
      <a
        className="wb-order-head__client wb-order-head__client--link"
        href={clientLinkTo}
        title="Открыть карточку клиента"
        onClick={(event) => { event.preventDefault(); openWithOrigin(clientLinkTo); }}
      >
        {record?.client_name || '—'}
      </a>
    ) : (
      <span className="wb-order-head__client" style={record?.client_id ? { cursor: 'context-menu' } : undefined}>
        {record?.client_name || '—'}
      </span>
    );

    // телефон (мокап 22): главные действия — в нижней панели; на компьютере она скрыта стилями
    const phoneActions = primaryPhone || onAddPayment ? (
      <div className="wb-mactions" aria-label="Действия с заказом">
        {primaryPhone ? (
          <Button className="wb-mactions__btn" href={`tel:${primaryPhone.replace(/[^+\d]/g, '')}`} icon={<PhoneOutlined />}>
            Позвонить
          </Button>
        ) : null}
        {onAddPayment ? (
          <Button className="wb-mactions__btn wb-mactions__btn--primary" type="primary" onClick={onAddPayment} icon={<WalletOutlined />}>
            Добавить платёж
          </Button>
        ) : null}
      </div>
    ) : null;

    return (
      <div className="order-show-header wb-order-head" aria-label="Сводка заказа">
        {phoneActions}
        <div className="wb-order-head__top">
          <div className="wb-order-head__identity">
            <div className="wb-order-head__title">
              {/* телефон (мокап 22): «Назад» вместо хлебных крошек; на компьютере скрыта стилями */}
              <Button
                className="wb-order-head__back"
                type="text"
                aria-label="Назад к заказам"
                icon={<ArrowLeftOutlined />}
                onClick={() => navigate('/orders')}
              />
              <h1 className="wb-order-head__number">Заказ {record?.order_name || ''}</h1>
              {statusPills}
              <span className="wb-order-head__priority" title="Приоритет">
                <StarOutlined
                  aria-hidden
                  style={{ color: record?.priority && record.priority <= 50 ? 'var(--evo-warning)' : undefined }}
                />
                {record?.priority !== undefined ? formatNumber(record.priority, 0) : '—'}
              </span>
            </div>
            <div className="wb-order-head__meta">
              <span className="wb-avatar wb-order-head__avatar" aria-hidden>
                {clientInitials(record?.client_name || '') || '—'}
              </span>
              {record?.client_id ? (
                <Dropdown
                  menu={{ items: clientMenuItems }}
                  trigger={['contextMenu']}
                  open={clientMenuOpen}
                  onOpenChange={setClientMenuOpen}
                >
                  {clientName}
                </Dropdown>
              ) : clientName}
              {primaryPhone && (
                <span className="wb-order-head__meta-item wb-order-head__meta-item--plain">
                  <PhoneOutlined aria-hidden />
                  <a href={`tel:${primaryPhone.replace(/[^+\d]/g, '')}`}>{primaryPhone}</a>
                </span>
              )}
              <span className="wb-order-head__meta-item">
                от {record?.order_date ? dayjs(record.order_date).format('DD.MM.YYYY') : '—'}
              </span>
              {record?.created_by_label ? (
                <span className="wb-order-head__meta-item" title="Создал заказ">{record.created_by_label}</span>
              ) : null}
              {projectLabel ? (
                <span className="wb-order-head__meta-item">
                  {projectLinkTo ? (
                    <a
                      href={projectLinkTo}
                      title="Открыть карточку проекта"
                      onClick={(event) => { event.preventDefault(); openWithOrigin(projectLinkTo); }}
                    >
                      {projectLabel}
                    </a>
                  ) : projectLabel}
                </span>
              ) : null}
              {basisProjectSummary ? (
                <span className="wb-order-head__meta-item" title={basisProjectSummary}>
                  Базис-проект: <strong>{basisProjectNodes}</strong>
                  {basisProjects.length === 0 && dowelingLinks.length > 1 && ` +${dowelingLinks.length - 1}`}
                </span>
              ) : null}
              {basisProjectSummary && constructorName ? (
                <span className="wb-order-head__meta-item">Конструктор: {constructorName}</span>
              ) : null}
            </div>
          </div>
          {actions ? <div className="wb-order-head__actions">{actions}</div> : null}
        </div>

        <div className="wb-order-head__tiles">
          {showFinancials && (
            <div className="wb-order-head__tile">
              <span className="wb-order-head__label">Сумма</span>
              <span className="wb-order-head__value">
                {money(Number(record?.final_amount || record?.total_amount || 0))}
              </span>
              <span className="wb-order-head__sub">
                {discount > 0 && (
                  <span data-tone="danger">
                    скидка {formatNumber(discountPercent, 1)}% · −{money(discount)}
                  </span>
                )}
                {surcharge > 0 && (
                  <span>наценка +{money(surcharge)}</span>
                )}
                {discount <= 0 && surcharge <= 0 && (
                  <span>{formatNumber(totals.total_area, 2)} м² · без скидки</span>
                )}
              </span>
            </div>
          )}
          {showFinancials && (
            <div className="wb-order-head__tile">
              <span className="wb-order-head__label">Оплачено</span>
              <span className="wb-order-head__value">
                <span className="wb-order-head__amount">{money(paidAmount)}</span>
                {' '}
                <span className="wb-order-head__of">из {money(finalAmount)}</span>
              </span>
              <span className="wb-order-head__bar" data-tone={remainingAmount > 0 ? 'warning' : 'ready'} aria-hidden>
                <i style={{ width: `${Math.round(paidShare * 100)}%` }} />
              </span>
              <span className="wb-order-head__sub">
                {remainingAmount > 0
                  ? <span>остаток <b data-tone="warning">{money(remainingAmount)}</b></span>
                  : <span data-tone="ready">оплачен полностью</span>}
                {remainingAmount > 0 && onAddPayment ? (
                  <button type="button" className="wb-link" onClick={onAddPayment}>внести</button>
                ) : null}
              </span>
            </div>
          )}
          <div className="wb-order-head__tile">
            <span className="wb-order-head__label">Срок выполнения</span>
            <span className="wb-order-head__value">
              {deadlineAt ? `${deadlineAt.format('DD.MM')} · ${deadlineAt.format('dd')}` : '—'}
            </span>
            <span className="wb-order-head__sub">
              <span data-tone={deadlineHint?.tone ?? 'neutral'}>{deadlineHint?.text ?? 'срок не указан'}</span>
            </span>
          </div>
          <div className="wb-order-head__tile">
            <span className="wb-order-head__label">Состав</span>
            <span className="wb-order-head__value">
              {formatNumber(totals.parts_count, 0)} дет.
            </span>
            <span className="wb-order-head__sub">
              <span>{formatNumber(totals.positions_count, 0)} поз. · {formatNumber(totals.total_area, 2)} м²</span>
            </span>
          </div>
          <div className="wb-order-head__tile">
            <span className="wb-order-head__label">Материал</span>
            <span className="wb-order-head__value wb-order-head__value--text" title={materialsSummary}>
              {materialSummaryItems.length === 0 ? '—' : materialSummaryItems.map((item, index) => (
                <React.Fragment key={item.key}>
                  {index > 0 && ', '}
                  <span className="wb-order-head__material" style={{ '--wb-material-color': getMaterialColor(item.colorName) } as React.CSSProperties}>{item.label}</span>
                </React.Fragment>
              ))}
            </span>
            <span className="wb-order-head__sub wb-order-head__sub--production">
              {currentProductionStatusCodes.length > 0 ? (
                <ProductionStagesDisplay
                  passedCodes={currentProductionStatusCodes}
                  manualCodes={manualProductionStatusCodes}
                  displayOrderCodes={productionWorkflowDisplay?.displayOrderCodes}
                  codeToLetter={productionWorkflowDisplay?.codeToLetter}
                  codeToName={productionWorkflowDisplay?.codeToName}
                  fontSize={12}
                  passedColor="#52c41a"
                  showTooltip={true}
                />
              ) : null}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (compactSticky) {
    const compactMaterials = shortOrderMaterials(materialSummaryItems.map((item) => item.colorName)) || '—';
    return (
      <OrderShowCompactBar
        className="order-show-header order-show-header--compact-sticky order-show-header__compact-line"
        contentKey={JSON.stringify([
          record?.order_name, record?.priority, record?.order_status_name, record?.production_round, record?.client_name, primaryPhone,
          showFinancials, compactFinanceItems, record?.payment_status_name, record?.order_date, record?.planned_completion_date,
          currentProductionStatusCodes, productionWorkflowDisplay?.displayOrderCodes, basisProjectSummary, compactMaterials, totals,
        ])}
        onTwoRowsChange={onCompactTwoRowsChange}
        main={<>
          <span className="order-show-header__compact-primary">
            <Text strong className="order-show-header__compact-text">{record?.order_name || 'Заказ'}</Text>
            <span
              className="order-show-header__compact-priority"
              title={`Приоритет ${record?.priority !== undefined ? formatNumber(record.priority, 0) : '—'}`}
              aria-label={`Приоритет ${record?.priority !== undefined ? formatNumber(record.priority, 0) : '—'}`}
            >
              <StarOutlined aria-hidden style={{ color: record?.priority && record.priority <= 50 ? '#D97706' : 'var(--app-text-muted)' }} />
              {record?.priority !== undefined ? formatNumber(record.priority, 0) : '—'}
            </span>
            <Tag color={record?.order_status_name === 'Готов к выдаче' ? '#059669' : record?.order_status_name === 'Предварительный' ? '#91caff' : '#4F46E5'}>
              {withRoundSuffix(record?.order_status_name || 'Не назначен', record?.production_round)}
            </Tag>
          </span>
          <span className="order-show-header__compact-item order-show-header__compact-client" title={record?.client_name || ''}>
            <Text strong className="order-show-header__compact-text">{record?.client_name || '—'}</Text>
            {primaryPhone ? <a href={`tel:${primaryPhone.replace(/[^+\d]/g, '')}`}>{primaryPhone}</a> : null}
          </span>
          <span className="order-show-header__compact-item order-show-header__compact-dates">
            {record?.order_date ? dayjs(record.order_date).format('DD.MM.YYYY') : '—'}
            {' → '}
            {record?.planned_completion_date ? dayjs(record.planned_completion_date).format('DD.MM.YYYY') : '—'}
            {currentProductionStatusCodes.length > 0 ? (
              <ProductionStagesDisplay
                passedCodes={currentProductionStatusCodes}
                manualCodes={manualProductionStatusCodes}
                displayOrderCodes={productionWorkflowDisplay?.displayOrderCodes}
                codeToLetter={productionWorkflowDisplay?.codeToLetter}
                codeToName={productionWorkflowDisplay?.codeToName}
                fontSize={11}
                passedColor="#52c41a"
                showTooltip
              />
            ) : null}
          </span>
        </>}
        extra={<>
          <span className="order-show-header__compact-item order-show-header__compact-material" title={`Материал заказа: ${compactMaterialSummary}`}>
            <Text strong className="order-show-header__compact-text">{compactMaterials}</Text>
          </span>
          {showFinancials && (
            <span className="order-show-header__compact-item order-show-header__compact-money">
              <span className="order-show-header__compact-text">{compactFinanceItems.join(' / ')}</span>
              <Tag color={record?.payment_status_name === 'Оплачен' ? '#059669' : '#D97706'}>
                {record?.payment_status_name || 'Не назначен'}
              </Tag>
            </span>
          )}
          <span className="order-show-header__compact-item order-show-header__compact-metrics">
            поз. <Text strong>{formatNumber(totals.positions_count, 0)}</Text>
            {' · '}
            дет. <Text strong>{formatNumber(totals.parts_count, 0)}</Text>
            {' · '}
            <Text strong>{formatNumber(totals.total_area, 2)} м²</Text>
          </span>
          {basisProjectSummary ? (
            <span className="order-show-header__compact-item order-show-header__compact-doweling" title={basisProjectSummary}>
              Базис-проект: <Text strong className="order-show-header__compact-text">{basisProjectNodes}</Text>
            </span>
          ) : null}
        </>}
        actions={compactActions}
      />
    );
  }

  return (
    <div
      className="order-show-header"
      style={{
        marginBottom: 24,
        border: '1px solid #1890ff',
        borderRadius: 6,
        background: 'var(--app-surface)',
        overflow: 'hidden',
      }}
    >
      {/* Row 1: Order name, priority, status | Client | Discounted amount, discount %, payment status */}
      <div
        className="order-show-header__row"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '6px 16px',
          gap: 16,
          whiteSpace: 'nowrap',
        }}
      >
        {/* Column 1: Order name + Priority + Order status */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 12 }}>
          <Text strong style={{ fontSize: 15, color: 'var(--app-text)' }}>
            {record?.order_name || 'Заказ'}
          </Text>
          <Space size={8}>
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <StarOutlined
                style={{
                  fontSize: 14,
                  marginRight: 4,
                  color: record?.priority && record.priority <= 50 ? '#D97706' : 'var(--app-text-muted)'
                }}
              />
              <Text style={{ fontSize: 13, color: 'var(--app-text)' }}>
                {record?.priority !== undefined ? formatNumber(record.priority, 0) : '—'}
              </Text>
            </span>
            <Tag
              color={
                record?.order_status_name === 'Готов к выдаче'
                  ? '#059669'
                  : record?.order_status_name === 'Предварительный'
                  ? '#91caff'
                  : '#4F46E5'
              }
              style={{ fontSize: '0.64em', padding: '2px 8px', margin: 0, fontWeight: 500, letterSpacing: '0.8px' }}
            >
              {record?.order_status_name?.toUpperCase() || 'НЕ НАЗНАЧЕН'}
            </Tag>
          </Space>
        </div>

        {/* Column 2: Client + Phone */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
          {record?.client_id ? (
            <Dropdown
              menu={{ items: clientMenuItems }}
              trigger={['contextMenu']}
              open={clientMenuOpen}
              onOpenChange={setClientMenuOpen}
            >
              <Text
                strong
                title={clientLinkTo ? 'Открыть карточку клиента' : undefined}
                onClick={clientLinkTo ? () => openWithOrigin(clientLinkTo) : undefined}
                style={{
                  fontSize: 16,
                  color: clientLinkTo ? 'var(--ant-color-link, #1677ff)' : 'var(--app-text)',
                  cursor: clientLinkTo ? 'pointer' : 'context-menu',
                }}
              >
                {record?.client_name || '—'}
              </Text>
            </Dropdown>
          ) : (
            <Text strong style={{ fontSize: 16, color: 'var(--app-text)' }}>
              {record?.client_name || '—'}
            </Text>
          )}
          {primaryPhone && (
            <>
              <span style={{ margin: '0 16px', color: 'var(--app-border)' }}>|</span>
              <Text style={{ fontSize: 12.8, fontStyle: 'italic', color: 'var(--app-text)' }}>
                <span style={{ fontVariant: 'small-caps' }}>Тел.:</span>{' '}
                <a href={`tel:${primaryPhone.replace(/[^+\d]/g, '')}`}>{primaryPhone}</a>
              </Text>
            </>
          )}
        </div>

        {/* Column 3: Final amount + Payment status */}
        {showFinancials && <div style={{ flex: 1, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12 }}>
          <Text strong style={{ fontSize: 15, color: '#4F46E5' }}>
            {formatNumber(record?.final_amount || record?.total_amount || 0, 2)} {CURRENCY_SYMBOL}
          </Text>
          <Tag
            color={
              record?.payment_status_name === 'Оплачен' ? '#059669'
              : record?.payment_status_name === 'Частично оплачен' ? '#D97706'
              : '#D97706'
            }
            style={{ fontSize: '0.64em', padding: '2px 8px', margin: 0, fontWeight: 500, letterSpacing: '0.8px' }}
          >
            {record?.payment_status_name?.toUpperCase() || 'НЕ НАЗНАЧЕН'}
          </Tag>
        </div>}
      </div>

      <RowSeparator />

      {/* Row 2: Dates | Production Stages | Notes | Total amount */}
      <div
        className="order-show-header__row"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '6px 16px',
          gap: 16,
        }}
      >
        {/* Column 1: Dates + Production Stages */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 12 }}>
          <Text style={{ fontSize: 13, color: 'var(--app-text)' }}>
            {record?.order_date ? dayjs(record.order_date).format('DD.MM.YYYY') : '—'}
            {' → '}
            {record?.planned_completion_date ? dayjs(record.planned_completion_date).format('DD.MM.YYYY') : '—'}
          </Text>
          {/* Production stages display */}
          {currentProductionStatusCodes.length > 0 && (
            <>
              <span style={{ color: 'var(--app-border)' }}>|</span>
              <ProductionStagesDisplay
                passedCodes={currentProductionStatusCodes}
                manualCodes={manualProductionStatusCodes}
                displayOrderCodes={productionWorkflowDisplay?.displayOrderCodes}
                codeToLetter={productionWorkflowDisplay?.codeToLetter}
                codeToName={productionWorkflowDisplay?.codeToName}
                fontSize={13}
                passedColor="#52c41a"
                showTooltip={true}
              />
            </>
          )}
        </div>

        {/* Column 2: Notes (with ellipsis) */}
        <div style={{ flex: 1 }}>
          <Text
            style={{
              fontSize: 13,
              color: 'var(--app-text-muted)',
              display: 'block',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={record?.notes || ''}
          >
            {record?.notes || '—'}
          </Text>
        </div>

        {/* Column 3: Discount/Surcharge | Paid | Remaining - двухстрочный стиль */}
        {showFinancials && <div style={{ flex: 1, display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
          {(() => {
            const discount = Number(record?.discount) || 0;
            const surcharge = Number(record?.surcharge) || 0;
            const paidAmount = Number(record?.paid_amount) || 0;
            const totalAmount = Number(record?.total_amount) || 0;
            const finalAmount = Number(record?.final_amount) || totalAmount || 0;
            const remainingAmount = Math.max(0, finalAmount - paidAmount);

            const items: React.ReactNode[] = [];

            // Скидка (если > 0)
            if (discount > 0) {
              const discountPercent = totalAmount > 0 ? (discount / totalAmount) * 100 : 0;
              items.push(
                <span key="discount" style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.1 }}>
                  <Text style={{ fontSize: 9.9, fontStyle: 'italic', color: 'var(--app-text)', fontWeight: 400, letterSpacing: '0.5px', fontVariant: 'small-caps' }}>
                    Скидка {formatNumber(discountPercent, 1)}%:
                  </Text>
                  <Text style={{ fontSize: 12, fontStyle: 'italic', color: '#cf1322', fontWeight: 600 }}>
                    -{formatNumber(discount, 2)} {CURRENCY_SYMBOL}
                  </Text>
                </span>
              );
            }

            // Наценка (если > 0) - показываем как двойную голубую линию-индикатор
            if (surcharge > 0) {
              items.push(
                <span
                  key="surcharge"
                  title={`Наценка: +${formatNumber(surcharge, 2)} ${CURRENCY_SYMBOL}`}
                  style={{
                    display: 'inline-flex',
                    flexDirection: 'column',
                    justifyContent: 'flex-end',
                    alignItems: 'center',
                    width: 40,
                    height: 28,
                    paddingBottom: 2,
                  }}
                >
                  <div style={{ width: '100%', height: 2, background: '#1890ff', marginBottom: 3 }} />
                  <div style={{ width: '100%', height: 2, background: '#1890ff' }} />
                </span>
              );
            }

            // Оплачено (если > 0)
            if (paidAmount > 0) {
              items.push(
                <span key="paid" style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.1 }}>
                  <Text style={{ fontSize: 9.9, fontStyle: 'italic', color: 'var(--app-text)', letterSpacing: '0.5px', fontVariant: 'small-caps' }}>
                    Оплачено:
                  </Text>
                  <Text strong style={{ fontSize: 12, fontStyle: 'italic', color: '#52c41a' }}>
                    {formatNumber(paidAmount, 2)} {CURRENCY_SYMBOL}
                  </Text>
                </span>
              );
            }

            // Осталось оплатить (если > 0)
            if (remainingAmount > 0) {
              items.push(
                <span key="remaining" style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.1 }}>
                  <Text style={{ fontSize: 9.9, fontStyle: 'italic', color: 'var(--app-text)', letterSpacing: '0.5px', fontVariant: 'small-caps' }}>
                    Остаток оплаты:
                  </Text>
                  <Text strong style={{ fontSize: 12, fontStyle: 'italic', color: '#D97706' }}>
                    {formatNumber(remainingAmount, 2)} {CURRENCY_SYMBOL}
                  </Text>
                </span>
              );
            }

            // Добавляем разделители между элементами
            return items.map((item, index) => (
              <React.Fragment key={index}>
                {index > 0 && <span style={{ color: 'var(--app-border)', margin: '0 4px' }}>|</span>}
                {item}
              </React.Fragment>
            ));
          })()}
        </div>}
      </div>

      <RowSeparator />

      {/* Row 3: ID + Materials + Production metrics */}
      <div
        className="order-show-header__row"
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: '6px 16px',
          gap: 16,
          background: 'var(--app-surface-muted)',
        }}
      >
        {basisProjectSummary ? (
          <>
            <Text style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>
              Базис-проект: <Text strong style={{ color: '#DC2626' }}>
                {basisProjectNodes}
              </Text>
              {basisProjects.length === 0 && latestDowelingLink?.doweling_order?.design_engineer_id && (
                <span style={{ marginLeft: 8, fontSize: 11.8, fontStyle: 'italic', letterSpacing: '0.3px', color: 'var(--app-text-muted)' }}>
                  Конструктор: <Text style={{ fontSize: 11.8, fontStyle: 'italic', letterSpacing: '0.3px', color: 'var(--app-text)' }}>
                    {employeesMap.get(latestDowelingLink.doweling_order.design_engineer_id) || '—'}
                  </Text>
                </span>
              )}
              {basisProjects.length === 0 && !latestDowelingLink && record?.design_engineer && (
                <span style={{ marginLeft: 8, fontSize: 11.8, fontStyle: 'italic', letterSpacing: '0.3px', color: 'var(--app-text-muted)' }}>
                  Конструктор: <Text style={{ fontSize: 11.8, fontStyle: 'italic', letterSpacing: '0.3px', color: 'var(--app-text)' }}>{record.design_engineer}</Text>
                </span>
              )}
              {basisProjects.length === 0 && dowelingLinks.length > 1 && (
                <span style={{ marginLeft: 4, color: 'var(--app-text-muted)' }}>
                  +{dowelingLinks.length - 1}
                </span>
              )}
            </Text>
            <div style={{ width: 1, height: 12, background: 'var(--app-border)' }} />
          </>
        ) : null}

        {/* Materials */}
        <div style={{ flex: 1 }}>
          <Text style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>Материал: </Text>
          {materialSummaryItems.length === 0 ? (
            <Text style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>—</Text>
          ) : (
            materialSummaryItems.map((item, index) => {
              const color = getMaterialColor(item.colorName);

              return (
                <React.Fragment key={item.key}>
                  {index > 0 && <Text style={{ fontSize: 12, color: 'var(--app-text-muted)' }}>, </Text>}
                  <Text strong style={{ fontSize: 12, color }}>
                    {item.label}
                  </Text>
                </React.Fragment>
              );
            })
          )}
        </div>

        {/* Separator */}
        <div style={{ width: 1, height: 12, background: 'var(--app-border)' }} />

        {/* Production metrics */}
        <Space size={16}>
          <Text style={{ fontSize: 12, color: 'var(--app-text)' }}>
            Позиций: <Text strong>{formatNumber(totals.positions_count, 0)}</Text>
          </Text>
          <Text style={{ fontSize: 12, color: 'var(--app-text)' }}>
            Деталей: <Text strong>{formatNumber(totals.parts_count, 0)}</Text>
          </Text>
          <Text style={{ fontSize: 12, color: 'var(--app-text)' }}>
            Площадь: <Text strong>{formatNumber(totals.total_area, 2)} м²</Text>
          </Text>
        </Space>
      </div>
    </div>
  );
};
