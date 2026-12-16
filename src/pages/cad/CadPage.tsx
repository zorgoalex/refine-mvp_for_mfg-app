import React from 'react';
import { Alert, Spin } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { cadApi } from '../../api/cadApi';
import { can } from '../../utils/permissions';
import { CadLegacyPage } from './CadLegacyPage';
import { CadEditorPage } from './CadEditorPage';
import './cadCompact.css';
import './cadDesktop.css';

export function CadPage() {
  const allowed = can('cad.view') && can('orders.view');
  const capabilities = useQuery(['cad-capabilities'], cadApi.capabilities, { enabled: allowed, retry: false });
  if (!allowed) return <Alert type="warning" message="Нет доступа к CAD" />;
  if (capabilities.isLoading) return <Spin />;
  const status = (capabilities.error as {status?:number}|null)?.status;
  // A transient background refresh must not unmount the document or lose a pending save.
  if (capabilities.isError && (!capabilities.data || status === 401 || status === 403)) return <Alert type="error" message="CAD API недоступен" />;
  if (capabilities.data?.enabled && capabilities.data.editorEnabled) return capabilities.data.independentInstances
    ? <CadEditorPage sheetsEnabled={capabilities.data.sheetsEnabled} /> : <Alert type="info" message="Редактор экземпляров ожидает обновления API CAD" description="Сохранённые варианты не изменены. Обновите ERP и CAD-сервис перед использованием нового редактора." />;
  return <CadLegacyPage />;
}
