import { PopconfirmContent } from "../../components/PopconfirmContent";
import { Table } from '../../ui/tooltipDelay';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Input, Popconfirm, Space, Typography, message } from 'antd';
import type { ColumnsType, TablePaginationConfig } from 'antd/es/table';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Link, useNavigate } from 'react-router-dom';
import { isApiError } from '../../api/apiError';
import { bazisCutApi, type BazisCutSetListItemDto, type BazisCutSourceRefDto } from '../../api/bazisCutApi';
import { OrderDeletedTag, hasDeletedOrderReference, orderDeletedReferenceClassName } from '../../components/OrderDeletedTag';
import { PAGE_SIZE_OPTIONS, usePageSizePreference } from '../../hooks/usePageSizePreference';
import { can } from '../../utils/permissions';
import { BazisCutPickerModal } from './BazisCutPickerModal';
import { formatBazisCutAreaM2 } from './bazisCutDetailPresentation';
import { ListSetSawnCell, canReadCutSetSawn } from './BazisCutSetSawn';

const { Title, Text } = Typography;

export const BazisCutListPage: React.FC = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState<BazisCutSetListItemDto[]>([]);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const { pageSize, setPageSize } = usePageSizePreference('bazis-cut:list', 25);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deletingSetId, setDeletingSetId] = useState<number | null>(null);
  const canManage = can('cut.manage');
  const showSawn = canReadCutSetSawn();

  useEffect(() => { const id = window.setTimeout(() => { setDebounced(search.trim()); setPage(1); }, 300); return () => clearTimeout(id); }, [search]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await bazisCutApi.list({ search: debounced || undefined, page, pageSize });
      setItems(response.items); setTotal(response.total);
    } catch (error) { message.error(error instanceof Error ? error.message : 'Не удалось загрузить наборы'); }
    finally { setLoading(false); }
  }, [debounced, page, pageSize]);
  useEffect(() => { void load(); }, [load]);

  const removeSet = useCallback(async (row: BazisCutSetListItemDto) => {
    setDeletingSetId(row.bazisCutSetId);
    try {
      await bazisCutApi.removeSet(row.bazisCutSetId, { expectedVersion: row.version }, {
        idempotencyKey: commandKey('bazis-cut-set-delete'),
      });
      message.success(`Набор «${row.name}» удалён`);
      if (items.length === 1 && page > 1) setPage(page - 1);
      else await load();
    } catch (error) {
      if (isApiError(error, 'MDF_SET_HAS_PRODUCTION_HISTORY')) {
        message.error('У набора есть история в производственном учёте — его нельзя удалить');
      } else {
        message.error(error instanceof Error ? error.message : 'Не удалось удалить набор');
      }
    } finally {
      setDeletingSetId(null);
    }
  }, [items.length, load, page]);

  const columns = useMemo<ColumnsType<BazisCutSetListItemDto>>(() => [
    { title: 'Название набора', dataIndex: 'name', key: 'name',
      render: (name: string, row) => <Link to={`/bazis-cut/${row.bazisCutSetId}`} onClick={(event) => event.stopPropagation()}>{name}</Link> },
    { title: 'Дата формирования', dataIndex: 'createdAt', key: 'createdAt', width: 190,
      render: (value: string) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))}</span> },
    { title: 'Заказы / Базис-проекты / Базис-заказы', key: 'sources', width: 430,
      render: (_, row) => <Sources row={row} /> },
    { title: 'Количество деталей', dataIndex: 'quantity', key: 'quantity', align: 'right', width: 180,
      render: (value: number, row) => <Space direction="vertical" size={0} align="end"><Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</Text><Text type="secondary">Позиций: {row.positionCount}</Text></Space> },
    ...(showSawn ? [{ title: 'Распилено', key: 'sawn', align: 'right' as const, width: 130,
      render: (_: unknown, row: BazisCutSetListItemDto) => row.positionCount > 0
        ? <ListSetSawnCell setId={row.bazisCutSetId} version={row.version} /> : <Text type="secondary">—</Text> }] : []),
    { title: 'Площадь, м²', dataIndex: 'totalAreaM2', key: 'totalAreaM2', align: 'right', width: 130,
      render: (value: number) => <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatBazisCutAreaM2(value)}</Text> },
    { title: 'Материал', key: 'materialNames', width: 220,
      render: (_, row) => <MaterialNames names={row.materialNames ?? []} /> },
    ...(canManage ? [{ title: 'Действия', key: 'actions', align: 'right' as const, width: 130,
      render: (_: unknown, row: BazisCutSetListItemDto) => {
        const empty = row.positionCount === 0;
        const button = <Button danger icon={<DeleteOutlined />} disabled={!empty}
          loading={deletingSetId === row.bazisCutSetId}
          title={empty ? 'Удалить пустой набор' : 'Удалять можно только наборы без деталей'}>
          Удалить
        </Button>;
        if (!empty) return <span onClick={(event) => event.stopPropagation()}>{button}</span>;
        return <span onClick={(event) => event.stopPropagation()}><Popconfirm title={<PopconfirmContent title="Удалить пустой набор?" description={`«${row.name}» будет удалён безвозвратно.`} />}
          okText="Удалить" cancelText="Отмена" onConfirm={() => void removeSet(row)}>
          {button}
        </Popconfirm></span>;
      } }] : []),
  ], [canManage, deletingSetId, removeSet, showSawn]);

  const pagination: TablePaginationConfig = { current: page, pageSize, total, showSizeChanger: true,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    showTotal: (value) => `Всего наборов: ${value}`,
    onChange: (next, size) => {
      if (size !== pageSize) {
        setPageSize(size);
        setPage(1);
        return;
      }
      setPage(next);
    } };
  return <div className="bazis-cut-list-modern"><Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
      <Title level={3} style={{ margin: 0 }}>Базис-раскрой</Title>
      {canManage && <Button type="primary" icon={<PlusOutlined />} style={{ minHeight: 40 }}
        onClick={() => setPickerOpen(true)}>Подобрать детали</Button>}
    </Space>
    <Card><Input.Search allowClear value={search} onChange={(event) => setSearch(event.target.value)}
      placeholder="Набор, заказ или Базис-проект" style={{ maxWidth: 420 }} /></Card>
    <Table rowKey="bazisCutSetId" columns={columns} dataSource={items} loading={loading} pagination={pagination}
      locale={{ emptyText: search ? 'Ничего не найдено' : 'Наборы ещё не сформированы' }}
      rowClassName={(row) => orderDeletedReferenceClassName(hasDeletedOrderReference(row.orders))}
      onRow={(row) => ({ onClick: () => navigate(`/bazis-cut/${row.bazisCutSetId}`), style: { cursor: 'pointer' } })} />
    <BazisCutPickerModal open={pickerOpen} onCancel={() => setPickerOpen(false)}
      onCreated={async (createdSetId) => {
        setPickerOpen(false);
        await load();
        navigate(`/bazis-cut/${createdSetId}`);
      }} />
  </Space></div>;
};

const MaterialNames: React.FC<{ names: readonly string[] }> = ({ names }) => {
  if (names.length === 0) return <Text type="secondary">—</Text>;
  return <Space direction="vertical" size={0}>
    {names.map((name) => <Text key={name}>{name}</Text>)}
  </Space>;
};

const Sources: React.FC<{ row: BazisCutSetListItemDto }> = ({ row }) => <Space direction="vertical" size={2}>
  <SourceLine title="ERP-заказы" refs={row.orders} href={(id) => `/orders/show/${id}`} />
  <SourceLine title="Базис-проекты" refs={row.bazisProjects} href={(id) => `/bazis/projects/${id}`} />
  <SourceLine title="Базис-заказы" refs={row.bazisOrders} />
</Space>;

const SourceLine: React.FC<{ title: string; refs: BazisCutSourceRefDto[]; href?: (id: number) => string }> = ({ title, refs, href }) => {
  if (refs.length === 0) return null;
  return <div><Text type="secondary">{title}: </Text>{refs.map((ref, index) => <React.Fragment key={ref.id}>
    {index > 0 && ', '}
    <Space size={4} wrap>
      {href ? <Link to={href(ref.id)} onClick={(event) => event.stopPropagation()}>{ref.label}</Link> : ref.label}
      <OrderDeletedTag deleted={ref.deleted} />
    </Space>
  </React.Fragment>)}</div>;
};

function commandKey(prefix: string): string {
  return `${prefix}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`}`;
}
