import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, List, Popconfirm, Select, Space, Tag, Typography, message } from 'antd';
import { isApiError } from '../../api/apiError';
import { partyContactsApi, type ClientCounterparty, type ClientLink } from '../../api/partyContactsApi';
import {
  CLIENT_COUNTERPARTY_CONFLICT, clientLinkErrorMessage, counterpartyDetails, counterpartyOptions, isCounterpartyApiMissing,
  matchReasons, takenBy,
} from './clientCounterpartyModel';
import { OnecWritePanel } from '../../components/onecWrite/OnecWritePanel';
import { counterpartyName } from '../../components/onecWrite/onecWriteModel';

interface Props {
  clientId: number | null | undefined;
  /** clients.update: may unlink; otherwise read-only. */
  editable: boolean;
  /** clients.update and clients.onec_data.view: may search and choose a counterparty. Defaults to `editable`. */
  canChoose?: boolean;
  /** The link changed: the contacts from 1C of the previous counterparty are gone, the new ones come with the sync. */
  onContactsChanged?: () => void;
  /** A few seconds after a new link: the background sync has likely brought the new contacts (the page reads them when it may). */
  onContactsSettle?: () => void;
  /** The contacts block has unsaved edits: a link change would reload it over them, so it waits. */
  contactsDirty?: boolean;
  /** A link change is in flight: the contacts block takes no edits meanwhile. */
  onBusyChange?: (busy: boolean) => void;
  /** clients.update and onec.write.request: may create the counterparty of the client in 1C. */
  canWriteToOnec?: boolean;
}

/** The contacts of the new counterparty come with a sync in the background after the link: the page reads them again then. */
const SYNC_SETTLE_MS = 3000;

/**
 * «Контрагент 1С» of a client: one counterparty for a client, one client for a counterparty. The link is
 * changed only by the backend command (checked against the loaded 1C data, audited); the form of the client
 * no longer carries the key.
 */
export const ClientCounterpartyCard: React.FC<Props> = ({ clientId, editable, canChoose = editable, onContactsChanged, onContactsSettle, contactsDirty = false, onBusyChange, canWriteToOnec = false }) => {
  const choosing = editable && canChoose;
  const [link, setLink] = useState<ClientLink | null>(null);
  const [suggestions, setSuggestions] = useState<ClientCounterparty[]>([]);
  const [found, setFound] = useState<ClientCounterparty[]>([]);
  const [choice, setChoice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchRef = useRef(0);
  useEffect(() => { onBusyChange?.(saving); }, [saving, onBusyChange]);
  // The «settled» signal of a link change: dropped when the card goes or shows another client.
  const settleRef = useRef<number | null>(null);
  useEffect(() => () => { if (settleRef.current !== null) window.clearTimeout(settleRef.current); settleRef.current = null; }, [clientId]);

  const load = useCallback(async () => {
    if (!clientId) return;
    try {
      setLink(await partyContactsApi.clientCounterparty(clientId));
      setChoice(null);
      setLoadError(null);
    } catch (error) {
      if (isCounterpartyApiMissing(error)) { setUnsupported(true); return; }
      setLoadError(error instanceof Error ? error.message : 'Не удалось загрузить сопоставление');
    }
  }, [clientId]);

  const suggest = useCallback(async () => {
    if (!clientId) return;
    try {
      setSuggestions((await partyContactsApi.clientCounterpartyCandidates(clientId)).items);
    } catch {
      setSuggestions([]);
    }
  }, [clientId]);

  const search = useCallback(async (text: string) => {
    if (!clientId) return;
    const epoch = ++searchRef.current;
    if (!text.trim()) { setFound([]); setSearching(false); return; }
    setSearching(true);
    try {
      const result = await partyContactsApi.clientCounterpartyCandidates(clientId, text);
      if (epoch === searchRef.current) setFound(result.items);
    } catch {
      if (epoch === searchRef.current) setFound([]);
    } finally {
      if (epoch === searchRef.current) setSearching(false);
    }
  }, [clientId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (choosing) void suggest(); }, [choosing, suggest]);

  const change = async (refKey1c: string | null) => {
    if (!clientId || !link || saving || contactsDirty) return;
    setSaving(true);
    try {
      setLink(await partyContactsApi.setClientCounterparty(clientId, { refKey1c, expectedRefKey1c: link.refKey1c }));
      onContactsChanged?.();
      if (refKey1c && onContactsSettle) {
        if (settleRef.current !== null) window.clearTimeout(settleRef.current);
        settleRef.current = window.setTimeout(() => { settleRef.current = null; onContactsSettle(); }, SYNC_SETTLE_MS);
      }
      setChoice(null);
      setFound([]);
      message.success(refKey1c ? 'Клиент сопоставлен с контрагентом 1С' : 'Сопоставление с контрагентом 1С снято');
      if (choosing) void suggest();
    } catch (error) {
      if (isApiError(error, CLIENT_COUNTERPARTY_CONFLICT)) {
        message.warning('Сопоставление уже изменил другой пользователь — показано текущее значение');
        await load();
      } else {
        message.error(clientLinkErrorMessage(error));
      }
      if (choosing) void suggest();
    } finally {
      setSaving(false);
    }
  };

  if (!clientId || unsupported) return null;
  const title = 'Контрагент 1С';
  if (loadError) return <Card title={title} size="small"><Alert type="error" showIcon message={loadError} /></Card>;

  const linked = link?.counterparty ?? null;
  const offered = suggestions.filter((item) => item.refKey1c !== link?.refKey1c);
  const confirmText = link?.refKey1c
    ? 'Заменить контрагента 1С у этого клиента?'
    : 'Сопоставить клиента с этим контрагентом 1С?';

  const current = !link?.refKey1c
    ? <Typography.Text type="secondary">Не сопоставлен</Typography.Text>
    : linked
      ? (
        <Space direction="vertical" size={0}>
          <Space size={8} wrap>
            <Typography.Text strong>{counterpartyName(linked.name, linked.refKey1c)}</Typography.Text>
            <Tag color="green">Сопоставлен</Tag>
            {linked.isBuyer === false ? <Tag>не покупатель в 1С</Tag> : null}
          </Space>
          {counterpartyDetails(linked) ? <Typography.Text type="secondary">{counterpartyDetails(linked)}</Typography.Text> : null}
        </Space>
      )
      : link.available
        ? (
          <Alert
            type="warning"
            showIcon
            message="Сохранённый ключ 1С не найден среди загруженных контрагентов"
            description="Контрагент ещё не пришёл из 1С (новый появится после очередной выгрузки 1С) или удалён либо помечен на удаление в 1С. Если выгрузка уже прошла, а предупреждение осталось, выберите контрагента заново или снимите сопоставление."
          />
        )
        : <Typography.Text type="secondary">Сопоставлен — данные контрагентов 1С ещё не загружены</Typography.Text>;

  return (
    <Card title={title} size="small" loading={!link}>
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <div>{current}</div>
        {link && !link.available ? (
          <Typography.Text type="secondary">Контрагенты 1С ещё не загружены — выбрать не из чего.</Typography.Text>
        ) : null}
        {choosing && link?.available && offered.length > 0 ? (
          <List
            size="small"
            bordered
            header={<Typography.Text type="secondary">Похожие контрагенты 1С</Typography.Text>}
            dataSource={offered}
            rowKey={(item) => item.refKey1c}
            renderItem={(item) => {
              const other = takenBy(item, clientId);
              return (
                <List.Item
                  actions={[other ? (
                    <Typography.Text key="taken" type="secondary">у клиента «{other}»</Typography.Text>
                  ) : (
                    <Popconfirm
                      key="link"
                      title={confirmText}
                      okText={link.refKey1c ? 'Заменить' : 'Сопоставить'}
                      cancelText="Отмена"
                      disabled={saving || contactsDirty}
                      onConfirm={() => { void change(item.refKey1c); }}
                    >
                      <Button size="small" type="primary" disabled={saving || contactsDirty}>{link.refKey1c ? 'Заменить на этого' : 'Сопоставить'}</Button>
                    </Popconfirm>
                  )]}
                >
                  <List.Item.Meta
                    title={<Space size={8} wrap><span>{counterpartyName(item.name, item.refKey1c)}</span>{matchReasons(item.matchedBy) ? <Tag color="blue">{matchReasons(item.matchedBy)}</Tag> : null}</Space>}
                    description={counterpartyDetails(item) || undefined}
                  />
                </List.Item>
              );
            }}
          />
        ) : null}
        {choosing && link?.available ? (
          <Space wrap>
            <Select
              showSearch
              allowClear
              filterOption={false}
              disabled={saving || contactsDirty}
              loading={searching}
              style={{ minWidth: 420 }}
              placeholder="Найти контрагента 1С: название, код, БИН/ИИН или телефон"
              notFoundContent={searching ? 'Поиск…' : 'Введите название, код, БИН/ИИН или телефон'}
              value={choice}
              options={counterpartyOptions(found, clientId)}
              onSearch={(text) => { void search(text); }}
              onChange={(value) => setChoice(value ?? null)}
            />
            <Popconfirm
              title={confirmText}
              okText={link.refKey1c ? 'Заменить' : 'Сопоставить'}
              cancelText="Отмена"
              disabled={!choice || saving || contactsDirty}
              onConfirm={() => { void change(choice); }}
            >
              <Button type="primary" disabled={!choice || saving || contactsDirty} loading={saving}>{link.refKey1c ? 'Заменить' : 'Сопоставить'}</Button>
            </Popconfirm>
          </Space>
        ) : null}
        {editable && canWriteToOnec && link ? (
          <OnecWritePanel key={clientId} entityType="client" entityId={clientId} linkedRefKey1c={link.refKey1c} busy={saving || contactsDirty} canSearch={canChoose}
            onLinked={() => { void load(); if (!contactsDirty) onContactsChanged?.(); }} onLink={(refKey1c) => { void change(refKey1c); }} />
        ) : null}
        {editable && contactsDirty ? (
          <Typography.Text type="warning">Сначала сохраните или отмените правку контактов: смена контрагента меняет контакты из 1С.</Typography.Text>
        ) : null}
        {editable && !canChoose && link?.available ? (
          <Typography.Text type="secondary">Чтобы выбрать контрагента, нужно право «Клиенты: данные контрагента 1С».</Typography.Text>
        ) : null}
        {link?.dataHidden && linked ? (
          <Typography.Text type="secondary">Телефоны и БИН/ИИН контрагента скрыты: нет права «Клиенты: данные контрагента 1С».</Typography.Text>
        ) : null}
        {editable && link?.refKey1c ? (
          <Popconfirm
            title="Снять сопоставление с контрагентом 1С?"
            okText="Снять"
            cancelText="Отмена"
            disabled={saving || contactsDirty}
            onConfirm={() => { void change(null); }}
          >
            <Button danger disabled={saving || contactsDirty}>Снять сопоставление</Button>
          </Popconfirm>
        ) : null}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          У клиента — один контрагент 1С, у контрагента — один клиент. Связь будет использоваться для учёта документов контрагента 1С по клиенту.
        </Typography.Text>
      </Space>
    </Card>
  );
};
