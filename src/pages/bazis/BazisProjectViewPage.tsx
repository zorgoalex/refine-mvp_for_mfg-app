import { humanNameError } from '@shared/human-name';
import { useInvalidate } from '@refinedev/core';
import { appQueryClient } from '../../query/appQueryClient';
import { isOrderPrimaryQuery } from '../../query/orderPrimaryFetchPolicy';
import { syncBazisProjectNameInDrafts } from '../../stores/orderFormStore';
import { getWorkspaceStateNamespace } from '../../workspace/workspaceStateNamespace';
import { Tooltip } from '../../ui/tooltipDelay';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftOutlined, CheckOutlined, CloseOutlined, DownloadOutlined, EditOutlined, HistoryOutlined, PlusOutlined, } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Input, Row, Select, Space, Spin, Tabs, Typography, message } from 'antd';
import { useSelect } from '../../ui/refineSelect';
import type { BazisProjectCard } from '../../api/types/bazisApi.types';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { bazisApi } from '../../api/bazisApi';
import { BackToOriginButton } from '../../components/BackToOriginButton';
import { ProductPanelsView } from './ProductPanelsView';
import { featureFlags } from '../../config/featureFlags';
import { useTabStore } from '../../stores/tabStore';
import { can } from '../../utils/permissions';
import { ExportTemplateSelect } from '../../components/ExportTemplateSelect';
import { EstimateTab } from './EstimateTab';
import { HardwareTab } from './HardwareTab';
import { MaterialsSummaryTab } from './MaterialsSummaryTab';
import { NodeCard } from './NodeCard';
import { OperationsTab } from './OperationsTab';
import { PanelsTab } from './PanelsTab';
import { resolveBazisProductDisplay } from './panelGrouping';
import { NodeSearch } from './NodeSearch';
import { RevisionOrdersTab } from './RevisionOrdersTab';
import { buildSubtreeSummaries, useRevisionData } from './useRevisionData';
import { ViewerTree, type ViewerTreeHandle } from './ViewerTree';
import { saveBazisCutFile, type BazisCutSaveHandle } from '../bazis-cut/bazisCutSaveFile';
import { useOptionalUiVariant } from '../../ui-variant/UiVariantProvider';
import {
  OperationalPageHeader,
  useOperationalUi,
} from '../../ui-operational/OperationalPrimitives';

const { Title, Text } = Typography;

export const BazisProjectViewPage: React.FC = () => {
  const invalidate = useInvalidate();
  const isOperational = useOperationalUi();
  const isWorkbench = useOptionalUiVariant()?.variant === 'workbench';
  const { bazisProjectId: bazisProjectIdParam } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [projectCard, setProjectCard] = useState<BazisProjectCard | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameErrorText, setRenameErrorText] = useState<string | null>(null);
  const [designEngineerSaving, setDesignEngineerSaving] = useState(false);
  const setTabTitle = useTabStore((state) => state.setTabTitle);

  useEffect(() => {
    if (projectCard?.name) {
      // Префикс отличает карточку XML-проекта от заказа/проекта с тем же именем.
      setTabTitle(`/bazis/projects/${projectCard.bazisProjectId}`, `БП ${projectCard.name.trim()}`);
    }
  }, [projectCard, setTabTitle]);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
  const [treeHeight] = useState(() => Math.max(400, window.innerHeight - 360));
  const viewerTreeRef = useRef<ViewerTreeHandle>(null);
  // NewLine открывает карточку на «Изделиях» (мокап 17), прочие варианты — на «Панелях», как раньше
  const [activeTab, setActiveTab] = useState(() => (isWorkbench ? 'products' : 'panels'));
  const [selectedPanelId, setSelectedPanelId] = useState<number | null>(null);
  const [selectedPanelNodeIds, setSelectedPanelNodeIds] = useState<number[]>([]);
  const [exportingCutXls, setExportingCutXls] = useState(false);
  const [exportTemplateId, setExportTemplateId] = useState<number>();
  const canManage = can('bazis.manage');
  const canExportBazisXls = canManage;
  const canViewBazisCut = can('cut.view');
  const { selectProps: employeeSelectProps } = useSelect({
    resource: 'employees',
    optionLabel: 'full_name',
    optionValue: 'employee_id',
    filters: [{ field: 'is_active', operator: 'eq', value: true }],
    queryOptions: { enabled: canManage },
  });
  // Счётчик внешних переходов «к панели»: PanelsTab по нему форсирует
  // авто-раскрытие группы даже при повторном переходе на ту же панель
  const [panelFocusToken, setPanelFocusToken] = useState(0);
  const [pendingTreeNodeId, setPendingTreeNodeId] = useState<number | null>(null);

  const bazisProjectId = Number(bazisProjectIdParam);
  const revisionParam = searchParams.get('revision');

  useEffect(() => {
    if (!can('bazis.view')) {
      return;
    }

    if (!Number.isFinite(bazisProjectId) || bazisProjectId <= 0) {
      return;
    }

    let cancelled = false;

    const loadProjectCard = async () => {
      setLoading(true);
      setErrorText(null);
      setProjectCard(null);
      try {
        const response = await bazisApi.getProject(bazisProjectId);
        if (!cancelled) {
          setProjectCard(response);
        }
      } catch (error) {
        if (!cancelled) {
          setErrorText(error instanceof Error ? error.message : 'Не удалось загрузить XML-проект');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadProjectCard();

    return () => {
      cancelled = true;
    };
  }, [bazisProjectId]);

  const selectedRevision = useMemo(() => {
    if (!projectCard || projectCard.revisions.length === 0) {
      return null;
    }

    if (revisionParam != null) {
      const revisionId = Number(revisionParam);
      if (Number.isFinite(revisionId)) {
        const matchedRevision = projectCard.revisions.find((revision) => revision.bazisRevisionId === revisionId);
        if (matchedRevision) {
          return matchedRevision;
        }
      }
    }

    return projectCard.revisions[0];
  }, [projectCard, revisionParam]);

  const selectedRevisionId = selectedRevision?.bazisRevisionId ?? null;

  useEffect(() => {
    if (!selectedRevision) {
      return;
    }

    const nextRevisionValue = String(selectedRevision.bazisRevisionId);
    if (revisionParam === nextRevisionValue) {
      return;
    }

    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set('revision', nextRevisionValue);
    setSearchParams(nextSearchParams, { replace: true });
  }, [revisionParam, searchParams, selectedRevision, setSearchParams]);

  useEffect(() => {
    setSelectedNodeId(null);
    setSelectedPanelId(null);
    setSelectedPanelNodeIds([]);
    setPendingTreeNodeId(null);
    setActiveTab(isWorkbench ? 'products' : 'panels');
  }, [selectedRevisionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const revisionData = useRevisionData(selectedRevisionId ?? 0);
  const rootProductCount = useMemo(
    () => revisionData.nodes.filter(
      (node) => node.parentNodeId === null && node.nodeKind === 'product',
    ).length,
    [revisionData.nodes],
  );
  const projectSummaryProductName = resolveBazisProductDisplay({
    rootProductCount,
    productName: selectedRevision?.productName,
  }).projectSummaryProductName;

  // «Показать в дереве» из любых вкладок: переключаем вкладку и, когда
  // ViewerTree смонтирован (ref может появиться на следующих кадрах),
  // раскрываем путь к узлу.
  useEffect(() => {
    if (activeTab !== 'tree' || pendingTreeNodeId == null) {
      return;
    }

    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      const handle = viewerTreeRef.current;
      if (handle) {
        window.clearInterval(timer);
        const path = revisionData
          .ancestorsOf(pendingTreeNodeId)
          .map((ancestor) => ancestor.bazisNodeId)
          .reverse(); // root-first для revealNode
        void handle.revealNode(path, pendingTreeNodeId);
        setPendingTreeNodeId(null);
      } else if (attempts > 30) {
        window.clearInterval(timer);
        setPendingTreeNodeId(null);
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [activeTab, pendingTreeNodeId, revisionData]);

  const subtreeSummaries = useMemo(
    () => buildSubtreeSummaries(revisionData.nodes, revisionData.estimate),
    [revisionData.estimate, revisionData.nodes],
  );

  // Бейджи-счётчики: со 2-го уровня (корень-изделие без них)
  const getNodeSummary = (nodeId: number) => {
    const node = revisionData.byId.get(nodeId);
    if (!node || node.parentNodeId == null) {
      return null;
    }
    return subtreeSummaries.get(nodeId) ?? null;
  };

  const goToTree = (nodeId: number) => {
    setPendingTreeNodeId(nodeId);
    setActiveTab('tree');
  };

  const goToPanel = (panelNodeId: number) => {
    setSelectedPanelId(panelNodeId);
    setPanelFocusToken((token) => token + 1);
    setActiveTab('panels');
  };

  const startRename = () => {
    if (!projectCard) return;
    setRenameDraft(projectCard.name);
    setRenameErrorText(null);
    setRenaming(true);
  };

  const cancelRename = () => {
    if (renameSaving) return;
    setRenameErrorText(null);
    setRenaming(false);
  };

  const saveProjectName = async () => {
    if (!projectCard || renameSaving) return;
    const name = renameDraft.trim();
    const nameError = humanNameError(renameDraft, Number.MAX_SAFE_INTEGER);
    if (nameError) {
      setRenameErrorText(nameError);
      return;
    }
    if (name === projectCard.name) {
      setRenaming(false);
      setRenameErrorText(null);
      return;
    }

    setRenameSaving(true);
    setRenameErrorText(null);
    const renameNamespace = getWorkspaceStateNamespace();
    try {
      const renamed = await bazisApi.renameProject(projectCard.bazisProjectId, name);
      if (renameNamespace !== getWorkspaceStateNamespace()) return;
      syncBazisProjectNameInDrafts(renamed.bazisProjectId, renamed.name, renameNamespace);
      void Promise.all([
        invalidate({ resource: 'orders', invalidates: ['detail', 'list'] }),
        invalidate({ resource: 'orders_view', invalidates: ['detail', 'list'] }),
        appQueryClient.invalidateQueries({ predicate: isOrderPrimaryQuery }),
      ]).catch(error => console.error('Could not refresh order project labels', error));
      setProjectCard((current) => current ? { ...current, name: renamed.name } : current);
      setRenaming(false);
      message.success('Название XML-проекта обновлено');
    } catch (error) {
      setRenameErrorText(error instanceof Error ? error.message : 'Не удалось изменить название');
    } finally {
      setRenameSaving(false);
    }
  };

  const saveDesignEngineer = async (designEngineerId: number | undefined) => {
    if (!projectCard || designEngineerSaving) return;
    const nextId = designEngineerId ?? null;
    if (projectCard.designEngineerId === nextId && projectCard.designEngineerSource === 'manual') return;

    setDesignEngineerSaving(true);
    try {
      const updated = await bazisApi.setProjectDesignEngineer(projectCard.bazisProjectId, nextId);
      setProjectCard((current) => current ? { ...current, ...updated } : current);
      // The card of the XML project may have got its first design engineer by this.
      void invalidate({ resource: 'doweling_orders', invalidates: ['resourceAll'] });
      void invalidate({ resource: 'doweling_orders_view', invalidates: ['resourceAll'] });
      message.success(nextId == null ? 'Конструктор очищен' : 'Конструктор обновлён');
    } catch (error) {
      message.error(error instanceof Error ? error.message : 'Не удалось изменить конструктора');
    } finally {
      setDesignEngineerSaving(false);
    }
  };

  const exportProjectSnapshot = () => {
    if (!projectCard) return;

    const blob = new Blob([JSON.stringify(projectCard, null, 2)], { type: 'application/json' });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = `bazis-project-${projectCard.bazisProjectId}.json`;
    anchor.click();
    URL.revokeObjectURL(href);
  };

  const exportSelectedPanelsXls = async (nodeIds: number[]) => {
    if (!selectedRevision || !projectCard || nodeIds.length === 0 || exportingCutXls) return;
    const picker = (window as PickerWindow).showSaveFilePicker;
    try {
      await saveBazisCutFile({
        suggestedName: directCutExportFileName(projectCard.name, selectedRevision.bazisRevisionId),
        picker: picker ? (options) => picker.call(window, options) : undefined,
        fetchFile: () => bazisApi.exportCutXls(selectedRevision.bazisRevisionId, nodeIds, exportTemplateId),
        fallbackDownload: downloadBlob,
        onGenerationStart: () => setExportingCutXls(true),
      });
      message.success('XLS для Базис-раскроя сформирован');
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        message.error(error instanceof Error ? error.message : 'Не удалось экспортировать XLS');
      }
    } finally {
      setExportingCutXls(false);
    }
  };

  if (!can('bazis.view')) {
    return <Alert type="error" message="Недостаточно прав" showIcon />;
  }

  if (!Number.isFinite(bazisProjectId) || bazisProjectId <= 0) {
    return <Alert type="error" message="Некорректный идентификатор XML-проекта" showIcon />;
  }

  if (loading) {
    return <Spin />;
  }

  if (errorText) {
    return <Alert type="warning" message={errorText} showIcon />;
  }

  if (!projectCard) {
    return <Spin />;
  }


  const handleRevisionChange = (nextRevisionId: number) => {
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set('revision', String(nextRevisionId));
    setSearchParams(nextSearchParams, { replace: true });
    setSelectedNodeId(null);
  };

  const revisionOptions = projectCard.revisions.map((revision) => ({
    value: revision.bazisRevisionId,
    label: buildRevisionLabel(revision),
  }));

  const projectNameControl = renaming ? (
    <Space.Compact>
      <Input
        autoFocus
        aria-label="Название XML-проекта"
        value={renameDraft}
        style={{ width: 'min(420px, 48vw)', height: 40 }}
        onChange={(event) => setRenameDraft(event.target.value)}
        onPressEnter={() => void saveProjectName()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') cancelRename();
        }}
      />
      <Tooltip title="Сохранить">
        <Button
          aria-label="Сохранить название"
          icon={<CheckOutlined />}
          type="primary"
          loading={renameSaving}
          disabled={!renameDraft.trim()}
          style={{ minWidth: 40, height: 40 }}
          onClick={() => void saveProjectName()}
        />
      </Tooltip>
      <Tooltip title="Отмена">
        <Button
          aria-label="Отменить редактирование"
          icon={<CloseOutlined />}
          disabled={renameSaving}
          style={{ minWidth: 40, height: 40 }}
          onClick={cancelRename}
        />
      </Tooltip>
    </Space.Compact>
  ) : (
    <Space align="center" size={4}>
      {isWorkbench ? <h1 className="wb-bz-proj__name">{projectCard.name}</h1> : (
        <Title level={3} style={{ margin: 0 }}>
          {projectCard.name}
        </Title>
      )}
      {canManage ? (
        <Tooltip title="Изменить название">
          <Button
            aria-label="Изменить название XML-проекта"
            type="text"
            icon={<EditOutlined />}
            style={{ width: 40, height: 40 }}
            onClick={startRename}
          />
        </Tooltip>
      ) : null}
    </Space>
  );
  const erpProjectLink = (
    <Link to={`/projects/show/${projectCard.projectId}`}>
      {projectCard.projectName?.trim()
        ? `ERP-проект: ${projectCard.projectName.trim()} · #${projectCard.projectId}`
        : `ERP-проект #${projectCard.projectId}`}
    </Link>
  );
  const projectTitle = (
    <Space direction="vertical" size={4}>
      <Space align="center" size={12}>
        {!isOperational ? (
          <Link to="/bazis">
            <Button size="small" icon={<ArrowLeftOutlined />}>К списку</Button>
          </Link>
        ) : null}
        {projectNameControl}
      </Space>
      {renameErrorText ? <Text type="danger">{renameErrorText}</Text> : null}
      <Space size={12} wrap>
        {erpProjectLink}
        {projectCard.bazisOrderNo?.trim() ? (
          <Text type="secondary">{`Заказ Базис: ${projectCard.bazisOrderNo.trim()}`}</Text>
        ) : null}
      </Space>
    </Space>
  );
  const designEngineerControl = canManage ? (
    <Space direction="vertical" size={2} style={{ width: 'min(420px, 100%)' }}>
      <Select<number>
        {...employeeSelectProps}
        aria-label="Конструктор XML-проекта"
        allowClear
        showSearch
        optionFilterProp="label"
        placeholder="Выберите сотрудника"
        value={projectCard.designEngineerId ?? undefined}
        loading={Boolean(employeeSelectProps.loading) || designEngineerSaving}
        disabled={designEngineerSaving}
        style={{ width: '100%', minHeight: isWorkbench ? undefined : 40 }}
        onChange={(value) => void saveDesignEngineer(value)}
      />
      <DesignEngineerHint project={projectCard} />
    </Space>
  ) : (
    <Space direction="vertical" size={2}>
      <Text>{projectCard.designEngineerName?.trim() || projectCard.designEngineerXmlName?.trim() || 'Не указан'}</Text>
      <DesignEngineerHint project={projectCard} />
    </Space>
  );
  const revisionSelect = selectedRevision ? (
    <Select<number>
      aria-label="Ревизия XML-проекта"
      style={{ width: '100%', minWidth: 0 }}
      value={selectedRevision.bazisRevisionId}
      options={revisionOptions}
      onChange={handleRevisionChange}
    />
  ) : null;
  const workbenchHeader = isWorkbench ? (
    <header className="wb-bz-proj__head">
      <nav className="wb-bz-proj__crumbs" aria-label="Навигация">
        <Link to="/bazis">XML-проекты</Link>
        <span aria-hidden="true">›</span>
        <span aria-current="page">{projectCard.name}</span>
      </nav>
      <div className="wb-bz-proj__row">
        <div className="wb-bz-proj__titles">
          <div className="wb-bz-proj__title">
            {projectNameControl}
            {projectCard.linkedOrders.map((order) => (
              <Link key={order.orderId} className="wb-pill wb-bz-proj__order" data-tone="ready" to={`/orders/show/${order.orderId}`}>
                {`Связан с заказом ${order.orderName?.trim() || `#${order.orderId}`}`}
                {order.orderDeleted ? ' (в корзине)' : ''}
              </Link>
            ))}
          </div>
          {renameErrorText ? <Text type="danger">{renameErrorText}</Text> : null}
          <p className="wb-bz-proj__sub">
            {erpProjectLink}
            {projectCard.bazisOrderNo?.trim() ? <span>{`Заказ Базис: ${projectCard.bazisOrderNo.trim()}`}</span> : null}
            {projectSummaryProductName ? <span>{projectSummaryProductName}</span> : null}
            {selectedRevision?.summary.panels != null ? <span>{`панелей: ${selectedRevision.summary.panels}`}</span> : null}
            {selectedRevision ? <span>{`импорт ${formatRevisionDate(selectedRevision.importedAt)}`}</span> : null}
          </p>
        </div>
        <div className="wb-bz-proj__actions">
          <div className="wb-bz-proj__field wb-bz-proj__field--revision">
            <span className="wb-bz-proj__label">Ревизия</span>
            {revisionSelect}
          </div>
          <div className="wb-bz-proj__field">
            <span className="wb-bz-proj__label">Конструктор</span>
            {designEngineerControl}
          </div>
        </div>
      </div>
    </header>
  ) : null;
  const tabLabel = (label: string, count?: number | null) => isWorkbench ? (
    <span className="wb-bz-proj__tab">
      {label}
      {count != null ? <span className="wb-bz-proj__tab-count">{count}</span> : null}
    </span>
  ) : isOperational ? (
    <span className="bazis-project-tab-label">
      <span>{label}</span>
      {count != null ? <small>{count}</small> : null}
    </span>
  ) : `${label}${count != null ? ` · ${count}` : ''}`;

  return (
    <div className={isWorkbench ? 'bazis-project-workspace wb-bz-proj' : 'bazis-project-workspace'}>
      {/* открыта из заказа — стрелка обратно */}
      <BackToOriginButton style={{ alignSelf: 'flex-start', marginBottom: 4 }} />
      {workbenchHeader}
      {isOperational ? (
        <OperationalPageHeader
          breadcrumbs={(
            <Space split={<span>›</span>} size={6}>
              <Link to="/orders">Заказы</Link>
              <Link to="/bazis">XML-проекты</Link>
              <span>{projectCard.name}</span>
            </Space>
          )}
          title={`XML-проект ${projectCard.name}`}
          description="Ревизия, панели и производственная готовность проекта в одном рабочем пространстве."
          actions={(
            <>
              {projectCard.card ? (
                <Button onClick={() => navigate(`/doweling-orders/show/${projectCard.card!.dowelingOrderId}`)}>
                  Базис-проект {projectCard.card.name}
                </Button>
              ) : null}
              <Button
                icon={<HistoryOutlined />}
                onClick={() => document.querySelector('.bazis-project-modern-card')?.scrollIntoView({ behavior: 'smooth' })}
              >
                Изменения
              </Button>
              {featureFlags.bazisCut ? (
                <Space wrap>
                <ExportTemplateSelect targetScreen="bazis_project_card" sourceType="bazis_project_panel"
                  value={exportTemplateId} disabled={exportingCutXls || !canExportBazisXls}
                  onChange={setExportTemplateId} />
                <Tooltip
                  title={!canExportBazisXls
                    ? 'Доступно менеджеру и выше'
                    : selectedPanelNodeIds.length === 0
                      ? 'Выберите панели в списке'
                      : undefined}
                >
                  <span>
                    <Button
                      icon={<DownloadOutlined />}
                      loading={exportingCutXls}
                      disabled={!canExportBazisXls || selectedPanelNodeIds.length === 0}
                      onClick={() => void exportSelectedPanelsXls(selectedPanelNodeIds)}
                    >
                      Экспорт XLS
                    </Button>
                  </span>
                </Tooltip>
                </Space>
              ) : (
                <Button icon={<DownloadOutlined />} onClick={exportProjectSnapshot}>
                  Экспорт JSON
                </Button>
              )}
              <Button type="primary" icon={<PlusOutlined />} disabled>
                Создать заказ
              </Button>
            </>
          )}
        />
      ) : null}
      <Card
        className="bazis-project-modern-card"
        title={isOperational ? (
          <div className="bazis-project-workspace__revision-title">
            <Text className="bazis-project-workspace__eyebrow">Активная ревизия</Text>
            <Title level={2}>
              {projectCard.bazisOrderNo?.trim()
                ? `${projectCard.bazisOrderNo.trim()} · ${selectedRevision?.productName?.trim() || projectCard.name}`
                : selectedRevision?.productName?.trim() || projectCard.name}
            </Title>
            <Text type="secondary">
              {selectedRevision
                ? `Базис #${selectedRevision.bazisRevisionId} · обновлено ${formatRevisionDate(selectedRevision.importedAt)}`
                : 'Ревизия не выбрана'}
            </Text>
          </div>
        ) : isWorkbench ? undefined : projectTitle}
        extra={selectedRevision && !isWorkbench ? (
          <Space align="center" className="bazis-project-workspace__revision-select">
            <Text strong>Ревизия</Text>
            {revisionSelect}
          </Space>
        ) : null}
      >
        {isWorkbench ? null : <Descriptions
          size="small"
          column={{ xs: 1, sm: 1, md: 2, lg: 3, xl: 3, xxl: 3 }}
          style={{ marginBottom: 16 }}
        >
          {projectSummaryProductName ? (
            <Descriptions.Item label="Изделие">{projectSummaryProductName}</Descriptions.Item>
          ) : null}
          <Descriptions.Item label="Конструктор">
            {designEngineerControl}
          </Descriptions.Item>
        </Descriptions>}
        {projectCard.revisions.length === 0 || !selectedRevision ? (
          <Empty description="У проекта пока нет ревизий" />
        ) : (
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              ...(isWorkbench ? [{
                key: 'products',
                label: tabLabel('Изделия'),
                children: revisionData.errorText ? (
                  <Alert type="warning" showIcon message={revisionData.errorText} />
                ) : revisionData.loading ? <Spin /> : (
                  <ProductPanelsView key={selectedRevision.bazisRevisionId} nodes={revisionData.nodes} />
                ),
              }] : []),
              {
                key: 'panels',
                label: tabLabel('Панели', selectedRevision.summary.panels),
                children: revisionData.errorText ? (
                  <Alert type="warning" showIcon message={revisionData.errorText} />
                ) : revisionData.loading ? (
                  <Spin />
                ) : (
                  <PanelsTab
                    // remount при смене ревизии: сбрасывает expandedRowKeys —
                    // групповые ключи (материал+размеры) могут совпасть в другой ревизии
                    key={selectedRevision.bazisRevisionId}
                    revisionId={selectedRevision.bazisRevisionId}
                    data={revisionData}
                    bazisOrderNo={projectCard.bazisOrderNo}
                    canManage={canManage}
                    selectedId={selectedPanelId}
                    focusToken={panelFocusToken}
                    onSelect={setSelectedPanelId}
                    onGoToTree={goToTree}
                    onSelectionChange={setSelectedPanelNodeIds}
                    onExportXls={featureFlags.bazisCut ? exportSelectedPanelsXls : undefined}
                    canExportXls={canExportBazisXls}
                    exportingXls={exportingCutXls}
                    canViewBazisCut={featureFlags.bazisCut && canViewBazisCut}
                  />
                ),
              },
              {
                key: 'hardware',
                label: tabLabel('Фурнитура', selectedRevision.summary.hardware),
                children: revisionData.loading ? <Spin /> : (
                  <HardwareTab data={revisionData} onGoToTree={goToTree} onGoToPanel={goToPanel} />
                ),
              },
              {
                key: 'operations',
                label: tabLabel('Операции'),
                children: revisionData.loading ? <Spin /> : (
                  <OperationsTab data={revisionData} onGoToTree={goToTree} onGoToPanel={goToPanel} />
                ),
              },
              {
                key: 'estimate',
                label: tabLabel('Смета'),
                children: revisionData.loading ? <Spin /> : (
                  <EstimateTab data={revisionData} onGoToTree={goToTree} onGoToPanel={goToPanel} />
                ),
              },
              {
                key: 'tree',
                label: tabLabel('Дерево'),
                children: (
                  <Space direction="vertical" size="large" style={{ width: '100%' }}>
                    <Descriptions bordered size="small" column={6}>
                      <Descriptions.Item label="Всего узлов">{selectedRevision.summary.totalNodes ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="Панели">{selectedRevision.summary.panels ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="Фурнитура">{selectedRevision.summary.hardware ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="Сборки">{selectedRevision.summary.assemblies ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="Блоки">{selectedRevision.summary.blocks ?? '—'}</Descriptions.Item>
                      <Descriptions.Item label="Уникальных материалов">{selectedRevision.summary.uniqueMaterials ?? '—'}</Descriptions.Item>
                    </Descriptions>
                    <NodeSearch
                      // key заставляет пересоздать компонент при смене ревизии — гарантированно сбрасывает
                      // внутреннее состояние поиска, не полагаясь только на internal useEffect
                      key={selectedRevision.bazisRevisionId}
                      revisionId={selectedRevision.bazisRevisionId}
                      onPick={(item) => (
                        viewerTreeRef.current?.revealNode(item.pathNodeIds, item.bazisNodeId) ?? Promise.resolve()
                      )}
                    />
                    <Row gutter={[16, 16]}>
                      <Col span={14} xs={24} lg={14}>
                        <ViewerTree
                          ref={viewerTreeRef}
                          revisionId={selectedRevision.bazisRevisionId}
                          height={treeHeight}
                          selectedNodeId={selectedNodeId}
                          onSelectNode={setSelectedNodeId}
                          getNodeSummary={getNodeSummary}
                        />
                      </Col>
                      <Col span={10} xs={24} lg={10}>
                        <NodeCard nodeId={selectedNodeId} />
                      </Col>
                    </Row>
                  </Space>
                ),
              },
              {
                key: 'materials',
                label: tabLabel('Материалы', selectedRevision.summary.uniqueMaterials),
                children: (
                  <MaterialsSummaryTab
                    revisionId={selectedRevision.bazisRevisionId}
                    canManage={canManage}
                  />
                ),
              },
              {
                key: 'orders',
                label: tabLabel('Заказы'),
                children: <RevisionOrdersTab revisionId={selectedRevision.bazisRevisionId} />,
              },
            ]}
          />
        )}
      </Card>
    </div>
  );
};

const DesignEngineerHint: React.FC<{ project: BazisProjectCard }> = ({ project }) => {
  if (project.designEngineerSource === 'manual') {
    return <Text type="secondary">Выбран вручную</Text>;
  }
  if (project.designEngineerSource === 'xml') {
    return <Text type="secondary">Заполнен из XML</Text>;
  }
  if (project.designEngineerXmlName?.trim()) {
    return (
      <Text type="warning">
        {`Из XML: ${project.designEngineerXmlName.trim()} — нет однозначного совпадения в сотрудниках`}
      </Text>
    );
  }
  return null;
};

function directCutExportFileName(projectName: string, revisionId: number): string {
  const safe = projectName.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '').slice(0, 120) || 'проект';
  return `Базис-раскрой-${safe}-${revisionId}.xls`;
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

interface PickerWindow extends Window {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<BazisCutSaveHandle>;
}

function buildRevisionLabel(revision: BazisProjectCard['revisions'][number]): string {
  const parts = [`Ревизия #${revision.revisionNo}`];

  if (revision.productName) {
    parts.push(revision.productName);
  }

  parts.push(formatRevisionDate(revision.importedAt));
  return parts.join(' · ');
}

function formatRevisionDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'short',
  }).format(date);
}
