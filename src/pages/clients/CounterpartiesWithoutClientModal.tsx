import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Popconfirm, Progress, Radio, Space, Tag, Typography } from 'antd';
import { Table } from '../../ui/tooltipDelay';
import {
  CLIENT_CREATE_MAX, partyContactsApi, type CreationCandidate, type CreationClient, type CreationGroup, type CreationList,
} from '../../api/partyContactsApi';
import { formatDate } from '../../utils/dateFormat';
import { clientsCount, counterpartyDetails } from './clientCounterpartyModel';
import {
  CLIENT_NAME_MAX, GROUP_LABELS, canCreateInBulk, creationLoadProblem, creationOutcome, creationReasons, draftName, isBlocked, isClientName, linkOutcome, nameOf, requestRefusal, rowWarnings, runCreation,
  type CreationOutcome,
} from './counterpartiesWithoutClientModel';

interface Props {
  open: boolean;
  onClose: () => void;
  /** A client was created or linked: the list behind the window is stale. */
  onChanged: () => void;
}

const SHOWN_CLIENTS = 5;

/** 1C counterparties of the saw orders without an ERP client: link to a client that looks like it, or create a new one. */
export const CounterpartiesWithoutClientModal: React.FC<Props> = ({ open, onClose, onChanged }) => {
  const [data, setData] = useState<CreationList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ unavailable: boolean; text: string } | null>(null);
  const [view, setView] = useState<CreationGroup>('match');
  const [selected, setSelected] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<CreationOutcome | null>(null);
  const [draft, setDraft] = useState<{ row: CreationCandidate; name: string } | null>(null);
  /** Rows whose every client is shown. */
  const [expanded, setExpanded] = useState<string[]>([]);
  const loadRef = useRef(0);

  /** Only the answer of the latest read is used, and until it comes nothing can be sent. */
  const load = useCallback(async () => {
    const epoch = ++loadRef.current;
    setLoading(true);
    setData(null);
    setSelected([]);
    try {
      const result = await partyContactsApi.counterpartiesWithoutClient();
      if (epoch !== loadRef.current) return;
      setData(result);
      setError(null);
    } catch (failure) {
      if (epoch === loadRef.current) setError(creationLoadProblem(failure));
    } finally {
      if (epoch === loadRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) { loadRef.current += 1; return; }
    setOutcome(null);
    setDraft(null);
    setExpanded([]);
    void load();
  }, [open, load]);

  const rows = useMemo(() => data?.candidates ?? [], [data]);
  const shown = useMemo(() => rows.filter((row) => row.group === view), [rows, view]);
  const chosen = useMemo(() => rows.filter((row) => selected.includes(row.refKey1c)), [rows, selected]);
  const auto = useMemo(() => rows.filter((row) => row.autoEligible).length, [rows]);
  const busy = progress !== null;

  /** One command at a time; whatever the answer was, the list is read again. */
  const execute = async (total: number, command: () => Promise<CreationOutcome>) => {
    if (busy) return;
    setProgress({ done: 0, total });
    setOutcome(null);
    try {
      setOutcome(await command());
    } finally {
      setProgress(null);
    }
    onChanged();
    await load();
  };

  const create = (items: Array<{ row: CreationCandidate; name: string | null }>) => execute(items.length, async () => {
    const run = await runCreation(
      items.map(({ row, name }) => ({ refKey1c: row.refKey1c, decisionVersion: row.decisionVersion, clientName: name })),
      (part) => partyContactsApi.createClientsFromCounterparties(part), CLIENT_CREATE_MAX, (done) => setProgress({ done, total: items.length }));
    return creationOutcome(run, new Map(items.map(({ row, name }) => [row.refKey1c, name ?? nameOf(row)])));
  });

  const link = (row: CreationCandidate, client: CreationClient) => execute(1, async () => {
    try {
      const result = await partyContactsApi.linkCounterpartyToClient({ refKey1c: row.refKey1c, clientId: client.clientId, decisionVersion: row.decisionVersion });
      return linkOutcome(result, nameOf(row), client.clientName);
    } catch (failure) {
      return linkOutcome(null, nameOf(row), client.clientName, requestRefusal(failure));
    }
  });

  const submitDraft = () => {
    if (!draft) return;
    const { row, name } = draft;
    setDraft(null);
    void create([{ row, name: draftName(name) }]);
  };

  return (
    <Modal
      open={open}
      title="Контрагенты 1С без клиента"
      width={1100}
      onCancel={() => { if (!busy) onClose(); }}
      maskClosable={!busy}
      footer={[
        <Button key="reload" onClick={() => { void load(); }} disabled={busy || loading}>Обновить список</Button>,
        <Button key="close" onClick={onClose} disabled={busy}>Закрыть</Button>,
        view === 'new' ? (
          <Popconfirm
            key="create"
            title={`Создать ${clientsCount(chosen.length)}? Они появятся и в Bitrix24.`}
            okText="Создать"
            cancelText="Отмена"
            disabled={busy || loading || chosen.length === 0}
            onConfirm={() => { void create(chosen.map((row) => ({ row, name: null }))); }}
          >
            <Button type="primary" disabled={busy || loading || chosen.length === 0} loading={busy}>Создать выбранных ({chosen.length})</Button>
          </Popconfirm>
        ) : null,
      ]}
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        {error ? <Alert type={error.unavailable ? 'info' : 'error'} showIcon message={error.text} /> : null}
        {data && !data.available ? <Alert type="warning" showIcon message="Контрагенты 1С ещё не загружены." /> : null}
        {data?.available && !data.complete ? (
          <Alert
            type="warning" showIcon
            message="Данные 1С загружены не полностью или устарели: совпадение могло не найтись. Создавать сразу несколько клиентов сейчас нельзя, по одному — можно, если вы уверены, что клиента ещё нет."
          />
        ) : null}
        <Typography.Text type="secondary">
          Контрагенты из заказов Базис-распила, для которых в ERP нет клиента. Если это уже известный клиент — привяжите, если нет — создайте нового.
          Телефоны из 1С в телефоны клиента и в Bitrix24 не записываются.
          {auto > 0 ? ` Подходят для автоматического создания: ${auto}.` : ''}
        </Typography.Text>
        {busy ? <Progress percent={Math.round((progress.done / Math.max(progress.total, 1)) * 100)} format={() => `${progress.done} из ${progress.total}`} /> : null}
        {outcome ? (
          <Alert
            type={outcome.type}
            showIcon
            message={outcome.headline}
            description={outcome.lines.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 18, maxHeight: 220, overflowY: 'auto' }}>{outcome.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
            ) : undefined}
          />
        ) : null}
        <Radio.Group
          optionType="button"
          options={(['match', 'similar', 'new'] as const).map((group) => ({ value: group, label: `${GROUP_LABELS[group]} (${rows.filter((row) => row.group === group).length})` }))}
          value={view}
          onChange={(event) => setView(event.target.value as CreationGroup)}
          disabled={busy}
        />
        <Table<CreationCandidate>
          key={view}
          size="small"
          loading={loading}
          rowKey="refKey1c"
          dataSource={shown}
          pagination={{ pageSize: 15, showSizeChanger: false }}
          rowSelection={view === 'new' ? {
            selectedRowKeys: selected,
            getCheckboxProps: (row) => ({ disabled: busy || !canCreateInBulk(row, data?.complete === true) }),
            onChange: (keys) => setSelected(keys.map(String)),
          } : undefined}
          columns={[
            {
              title: 'Контрагент 1С', dataIndex: 'name',
              render: (_: unknown, row) => (
                <Space direction="vertical" size={0}>
                  <span>{nameOf(row)} {row.autoEligible ? <Tag color="blue">подходит автомату</Tag> : null}</span>
                  {counterpartyDetails(row) ? <Typography.Text type="secondary">{counterpartyDetails(row)}</Typography.Text> : null}
                  {rowWarnings(row).map((text) => <Typography.Text key={text} type="warning">{text}</Typography.Text>)}
                </Space>
              ),
            },
            {
              title: 'Заказов распила', dataIndex: 'sawOrders', width: 150,
              render: (count: number, row) => <>{count}{row.lastOrderDate ? <Typography.Text type="secondary"> · {formatDate(row.lastOrderDate)}</Typography.Text> : null}</>,
            },
            ...(view === 'new' ? [] : [{
              title: 'Клиенты ERP', dataIndex: 'clients',
              render: (_: unknown, row: CreationCandidate) => (
                <Space direction="vertical" size={4}>
                  {(expanded.includes(row.refKey1c) ? row.clients : row.clients.slice(0, SHOWN_CLIENTS)).map((client) => (
                    <Space key={client.clientId} size={8} wrap>
                      <a href={`/clients/edit/${client.clientId}`} target="_blank" rel="noreferrer">{client.clientName}</a>
                      <Typography.Text type="secondary">{creationReasons(client.reasons)}{client.isActive ? '' : ', неактивен'}</Typography.Text>
                      {client.linked ? <Typography.Text type="secondary">уже привязан к другому контрагенту</Typography.Text> : (
                        <Popconfirm
                          title={`Привязать «${nameOf(row)}» к клиенту «${client.clientName}»?`} okText="Привязать" cancelText="Отмена"
                          disabled={busy || isBlocked(row)} onConfirm={() => { void link(row, client); }}
                        >
                          <Button size="small" disabled={busy || isBlocked(row)}>Привязать</Button>
                        </Popconfirm>
                      )}
                    </Space>
                  ))}
                  {row.clients.length > SHOWN_CLIENTS && !expanded.includes(row.refKey1c) ? (
                    <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setExpanded((current) => [...current, row.refKey1c])}>
                      Показать ещё {row.clients.length - SHOWN_CLIENTS}
                    </Button>
                  ) : null}
                </Space>
              ),
            }]),
            {
              title: '', key: 'create', width: 150,
              render: (_: unknown, row) => (
                <Button size="small" disabled={busy || isBlocked(row)} onClick={() => setDraft({ row, name: draftName(row.name) })}>Создать нового</Button>
              ),
            },
          ]}
        />
      </Space>
      <Modal
        open={draft !== null}
        title="Новый клиент"
        okText="Создать"
        cancelText="Отмена"
        okButtonProps={{ disabled: !isClientName(draftName(draft?.name ?? null)) }}
        onOk={submitDraft}
        onCancel={() => setDraft(null)}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {draft && draft.row.clients.length > 0 ? (
            <Alert type="warning" showIcon message="В ERP есть похожий клиент. Создавайте нового, только если это другой человек или компания." />
          ) : null}
          {draft?.row.numberInName ? (
            <Alert type="warning" showIcon message="В названии из 1С есть длинный номер, возможно телефон. Уберите его: имя клиента уйдёт в Bitrix24." />
          ) : null}
          <Input
            aria-label="Имя клиента" maxLength={CLIENT_NAME_MAX} showCount value={draft?.name ?? ''}
            onChange={(event) => { const name = event.target.value; setDraft((current) => (current ? { ...current, name } : current)); }}
          />
          {(draft?.name.trim().length ?? 0) > CLIENT_NAME_MAX ? <Typography.Text type="danger">Имя длиннее {CLIENT_NAME_MAX} символов — сократите его.</Typography.Text> : null}
          <Typography.Text type="secondary">Клиент появится и в Bitrix24.</Typography.Text>
        </Space>
      </Modal>
    </Modal>
  );
};
