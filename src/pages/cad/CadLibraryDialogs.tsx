import React, { useState } from 'react';
import { Alert, Button, InputNumber, Modal, Select, Space, message } from 'antd';
import { useQuery } from '@tanstack/react-query';
import type { CadSourceSnapshot } from '@shared/cad-workspace';
import { CAD_MAX_GROUPS, createGroups, validateComposition } from '@shared/cad-workspace';
import { sheetDrawing } from '@shared/cad-sheet-drawings';
import { cadApi } from '../../api/cadApi';
import { ordersApi } from '../../api/ordersApi';
import { useCadRecipeCatalog } from './useCadRecipeCatalog';
import type { CadDraft } from './cadAutosave';
import { placedBounds } from './cadCanvasGeometry';

export function CadMappingDialog({ open, active, onClose, onMapped }: { onMapped?:()=>void; open: boolean; active: boolean; onClose: () => void }) {
  const catalog = useCadRecipeCatalog(open, active, open);
  const mappings = useQuery(['cad-mappings'], cadApi.mappings, { enabled: open && active });
  const [busy, setBusy] = useState(false);
  return <Modal className="cad-compact" open={open} title="Соответствия фрезеровок ERP → CAD" footer={null} onCancel={onClose} width={760}>
    <p>Выберите полную одобренную версию. Сохранённые отрисовки не изменятся. Сами рецепты и профили настраиваются в CAD-сервисе.</p>
    <Space><span className="cad-hint">Список обновляется автоматически</span><Button loading={catalog.isFetching || mappings.isFetching} onClick={() => { void catalog.refetch(); void mappings.refetch(); }}>Обновить</Button></Space>
    {(catalog.isError || mappings.isError) && <Alert type="warning" message="Не удалось обновить данные. Показан последний доступный список." />}
    {catalog.data && !catalog.data.recipes.some(r => r.manager_ready) && <Alert type="info" message="Нет полных одобренных версий" description="Заполните обязательные параметры и одобрите версию в CAD-сервисе." />}
    {catalog.data && <details>
      <summary>Допуск версий · {catalog.data.recipes.filter(r => r.manager_ready).length} из {catalog.data.recipes.length}</summary>
      <p>Для общего назначения нужны полные параметры и допуск текущей версии с её инструментами. Для отдельных деталей задайте версию и параметры в рабочем варианте заказа.</p>
      <div className="cad-import-list">{catalog.data.recipes.map(r => <div className="cad-import-row" key={r.code+'@'+r.version}>
        <b>{r.display_name} · {r.version}</b>
        <span>{r.manager_ready ? 'Доступна' : r.configuration_errors.length ? 'Проверить настройки · '+r.configuration_errors.map(e=>e.message || e.code).join(', ') : 'Требуется допуск'}</span>
      </div>)}</div>
    </details>}
    <p>Под названием указан предварительный эскиз CAD. Справа — общее назначение{mappings.data && ` (задано ${mappings.data.filter(m=>m.recipe).length} из ${mappings.data.length})`}.</p>
    {mappings.data?.map(m => <label className="cad-import-row" key={m.milling_type_id}><span>{m.milling_type_name}<br/><small>{sheetDrawing({milling:m.milling_type_name, recipe:m.recipe}).label}</small></span><Select popupClassName="cad-compact" aria-label={`Рецепт CAD: ${m.milling_type_name}`} style={{ width: 350 }} disabled={busy} value={m.recipe ? `${m.recipe.code}@${m.recipe.version}` : undefined} placeholder="Не сопоставлено" options={catalog.data?.recipes.filter(r => r.manager_ready).map(r => ({ value: `${r.code}@${r.version}`, label: `${r.display_name} · версия ${r.version}` }))} onChange={async value => {
      const r = catalog.data?.recipes.find(r => `${r.code}@${r.version}` === value); if (!r) return;
      setBusy(true); try { await cadApi.map(m.milling_type_id, { code: r.code, version: r.version, parameters: {} }, m.revision ?? 0); onMapped?.(); await mappings.refetch(); } catch { message.error('Не удалось сохранить соответствие. Обновите список и повторите.'); } finally { setBusy(false); }
    }} /></label>)}
  </Modal>;
}

export function CadImportDialog({ open, draft, onChange, onClose }: { open: boolean; draft: CadDraft; onChange: (d: CadDraft) => void; onClose: () => void }) {
  const [search, setSearch] = useState(''), [orderId, setOrderId] = useState<number | null>(null);
  const [source, setSource] = useState<CadSourceSnapshot | null>(null), [qty, setQty] = useState<Record<number, number>>({}), [busy, setBusy] = useState(false);
  const orders = useQuery(['cad-import-orders', search], () => ordersApi.list({ search, page: 1, pageSize: 50 }), { enabled: open });
  const add = () => {
    if (!source) return;
    const total = draft.groups.reduce((n, g) => n + g.quantity, 0) + Object.values(qty).reduce((n, value) => n + Math.max(0, value), 0);
    if (total > CAD_MAX_GROUPS) { message.error(`В варианте допустимо до ${CAD_MAX_GROUPS} экземпляров. Уменьшите добавляемое количество.`); return; }
    const bottom = Math.max(0, ...draft.groups.map(g => {
      const part = draft.sources.find(s => s.id === g.sourceSnapshotId)?.parts.find(p => p.detailId === g.detailId);
      return part ? placedBounds(g, part).maxY : g.yMm;
    })) + 50;
    const groups = createGroups([source], () => crypto.randomUUID()).filter(g => (qty[g.detailId] ?? 0) > 0).map(g => ({ ...g, quantity: qty[g.detailId], yMm: g.yMm + bottom }));
    if (!groups.length) { message.warning('Укажите количество хотя бы одной позиции'); return; }
    const next = { sources: draft.sources.some(s => s.id === source.id) ? draft.sources : [...draft.sources, source], groups: [...draft.groups, ...groups] };
    const issues = validateComposition(next.groups, next.sources); if (issues.length) { message.error(issues[0].message); return; }
    try { onChange(next); setSource(null); onClose(); }
    catch (error) { message.error(error instanceof Error ? error.message : 'Не удалось добавить детали'); }
  };
  return <Modal className="cad-compact" open={open} title="Добавить детали другого заказа" onCancel={onClose} onOk={add} okText="Добавить в вариант" okButtonProps={{ disabled: !source }} width={700}>
    <p>Количество в исходных заказах не изменится.</p><Space wrap><Select popupClassName="cad-compact" aria-label="Заказ для добавления" showSearch filterOption={false} onSearch={setSearch} value={orderId} style={{ width: 300 }} options={orders.data?.data.map(o => ({ value: o.orderId, label: o.orderName }))} onChange={id => { setOrderId(id); setSource(null); }} />
      <Button disabled={!orderId} loading={busy} onClick={async () => { if (!orderId) return; setBusy(true); try {
        const s = draft.sources.find(s => s.orderId === orderId) ?? await cadApi.source(orderId); setSource(s);
        setQty(Object.fromEntries(s.parts.map(p => [p.detailId, Math.max(0, p.quantity - draft.groups.filter(g => g.orderId === s.orderId && g.detailId === p.detailId).reduce((n, g) => n + g.quantity, 0))])));
      } catch { message.error('Не удалось получить состав заказа'); } finally { setBusy(false); } }}>Получить состав</Button></Space>
    <div className="cad-import-list">{source?.parts.map(p => <label className="cad-import-row" key={p.detailId}><span>Позиция {p.detailNumber} · {p.widthMm} × {p.heightMm} мм · всего {p.quantity}</span><InputNumber aria-label={`Добавить количество позиции ${p.detailNumber}`} min={0} max={p.quantity} precision={0} value={qty[p.detailId] ?? 0} onChange={v => setQty(q => ({ ...q, [p.detailId]: v ?? 0 }))} /></label>)}</div>
  </Modal>;
}
