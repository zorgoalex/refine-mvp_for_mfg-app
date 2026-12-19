import React from 'react';
import { Alert, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { cadApi } from '../../api/cadApi';
import { useKeepAlive } from '../../components/workspace/KeepAliveContext';
import { can } from '../../utils/permissions';
import { OrderArrival } from './OrderNavigation';
import { CadLegacyPage } from './CadLegacyPage';
import { CadEditorPage } from './CadEditorPage';
import './cadCompact.css';
import './cadDesktop.css';

export function CadPage() {
  const plannerMounted = React.useRef(false);
  const allowed = can('cad.view') && can('orders.view');
  const { isActive } = useKeepAlive();
  // A suspended planner's own observer is disabled. Recheck on tab return even in that state.
  const capabilities = useQuery(['cad-capabilities'], cadApi.capabilities, {
    enabled: allowed && (isActive || !plannerMounted.current),
    retry: false,
  });
  // A failed retry keeps the last successful data but replaces the error (e.g. 403 → 502).
  // Do not reopen a suspended document from that old data.
  const denied = React.useRef(false);
  const status = (capabilities.error as { status?: number } | null)?.status;
  const refused = capabilities.isError && (status === 401 || status === 403);
  const confirmed = capabilities.isSuccess && !capabilities.isFetching;
  React.useLayoutEffect(() => {
    if (refused) denied.current = true;
    else if (confirmed) denied.current = false;
  }, [refused, confirmed]);
  if (!allowed) return <Alert type="warning" message={<><OrderArrival />Нет доступа к CAD</>} />;

  const unavailable = refused || (plannerMounted.current && denied.current && !confirmed) || (capabilities.isError && !capabilities.data);
  const editor = capabilities.data?.enabled && capabilities.data.editorEnabled;
  const ready = editor && capabilities.data?.independentInstances && !unavailable && !capabilities.isLoading;
  // Suspend an existing Evolution planner in place. Its draft and exact pending save belong to this mount.
  if (ready || plannerMounted.current) {
    return <CadEditorPage checkingAccess={capabilities.isFetching} plannerMounted={plannerMounted} sheetsEnabled={!!ready && capabilities.data?.sheetsEnabled} />;
  }
  if (capabilities.isLoading) return <Spin />;
  // A transient background refresh must not unmount the document or lose a pending save.
  if (unavailable) return <Alert type="error" message={<><OrderArrival />CAD API недоступен</>} />;
  if (editor) return <Alert type="info" message="Редактор экземпляров ожидает обновления API CAD" description={<><OrderArrival />Сохранённые варианты не изменены. Обновите ERP и CAD-сервис перед использованием нового редактора.</>} />;
  return <><OrderArrival /><CadLegacyPage /></>;
}
