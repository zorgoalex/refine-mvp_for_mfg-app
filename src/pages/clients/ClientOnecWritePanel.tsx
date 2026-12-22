import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, List, Popconfirm, Select, Space, Tag, Typography, message } from 'antd';
import { isApiError } from '../../api/apiError';
import { onecWriteApi, type OnecWriteCounterpartyState, type OnecWriteIntent } from '../../api/onecWriteApi';
import { partyContactsApi, type ClientCounterparty } from '../../api/partyContactsApi';
import { counterpartyName, onecWriteErrorMessage, onecWriteStateText, newWriteKey, MATCHED_BY_TEXT } from './clientOnecWriteModel';

interface Props {
  clientId: number;
  /** The counterparty the card shows now: a change made by the card (link, unlink) makes the panel look again. */
  linkedRefKey1c: string | null;
  /** The client got a link (created in 1C or chosen): the card reloads its link. */
  onLinked: () => void;
  /** «Связать» with a counterparty found in 1C — the ordinary link command of the card. */
  onLink: (refKey1c: string) => void;
  /** clients.onec_data.view: may search counterparties for «Разрешить». */
  canSearch: boolean;
  busy: boolean;
}

const POLL_MS = 5000;

/**
 * «Создать в 1С» of a client without a counterparty (plan 1c-agent 2026-12-21, slice C3): what will be sent, whether
 * 1C already has a similar counterparty (then only «Связать»), the state of the write, «Повторить» and «Разрешить».
 * Only names and numbers are shown — no ids of 1C or of commands.
 */
export const ClientOnecWritePanel: React.FC<Props> = ({ clientId, linkedRefKey1c, onLinked, onLink, canSearch, busy }) => {
  const [state, setState] = useState<OnecWriteCounterpartyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [found, setFound] = useState<ClientCounterparty[]>([]);
  const [choice, setChoice] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  // Whether the client was linked when the panel last looked: the card is told only about a change seen here (unlinked →
  // linked), never on the first look at an already linked client — and the callback is read from a ref, so a new identity
  // of it from a re-render never starts another load.
  const wasLinkedRef = useRef<boolean | null>(null);
  const onLinkedRef = useRef(onLinked);
  onLinkedRef.current = onLinked;

  const load = useCallback(async () => {
    try {
      const next = await onecWriteApi.counterpartyState(clientId);
      setState(next);
      setError(null);
      // What the backend shows now settles any click whose answer was lost: the next click is a new action with a new key.
      keyRef.current = null;
      if (wasLinkedRef.current === false && next.linked) onLinkedRef.current();
      wasLinkedRef.current = next.linked;
    } catch (failure) {
      setError(onecWriteErrorMessage(failure));
    }
  }, [clientId]);

  useEffect(() => { wasLinkedRef.current = null; setFound([]); setChoice(null); void load(); }, [load]);
  // The card changed the link itself: look again without telling the card back (it already knows).
  const cardRefRef = useRef(linkedRefKey1c);
  useEffect(() => {
    if (cardRefRef.current === linkedRefKey1c) return;
    cardRefRef.current = linkedRefKey1c;
    wasLinkedRef.current = linkedRefKey1c !== null;
    void load();
  }, [linkedRefKey1c, load]);
  const searchEpoch = useRef(0);
  // Polled while any attempt is with the agent — also when an older attempt already moved the write to a person.
  const inFlight = state?.intent?.attemptStatus === 'queued';
  useEffect(() => {
    if (!inFlight) return undefined;
    const timer = window.setInterval(() => { void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [inFlight, load]);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setSending(true);
    try {
      const answer = await action();
      // A repeat of a click whose answer was lost returns the write it made, not a new one.
      const replayed = (answer as { created?: boolean } | undefined)?.created === false;
      message.success(replayed ? 'Эта запись уже была отправлена — показано её состояние' : done);
    } catch (failure) {
      if (isApiError(failure, 'ONEC_WRITE_CANDIDATES_FOUND')) message.warning('В 1С уже есть похожий контрагент — свяжите клиента с ним');
      else message.error(onecWriteErrorMessage(failure));
    } finally {
      setSending(false);
      await load();
    }
  };

  const create = () => {
    const hash = state?.preview?.payloadHash;
    if (!hash) return;
    keyRef.current = keyRef.current ?? newWriteKey();
    void run(() => onecWriteApi.createCounterparty(clientId, hash, keyRef.current!), 'Отправлено в 1С');
  };

  const search = async (text: string) => {
    const epoch = ++searchEpoch.current; // only the latest search may fill the list
    if (!text.trim()) { setFound([]); return; }
    try {
      const items = (await partyContactsApi.clientCounterpartyCandidates(clientId, text)).items;
      if (epoch === searchEpoch.current) setFound(items);
    } catch {
      if (epoch === searchEpoch.current) setFound([]);
    }
  };

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!state) return null;
  // A linked client shows the block only when its write still needs a person (e.g. two attempts created two objects).
  if (state.linked && !(state.intent && (state.intent.state === 'needs_reconciliation' || state.intent.state === 'outcome_unknown'))) return null;
  const intent: OnecWriteIntent | null = state.intent;
  const preview = state.preview;
  const disabled = busy || sending;

  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <Typography.Text strong>Создание в 1С</Typography.Text>
      {intent ? (
        <Space direction="vertical" size={4} style={{ width: '100%' }}>
          <Space wrap size={8}>
            <Tag color={intent.state === 'succeeded' ? 'green' : intent.state === 'failed_final' ? 'default' : intent.state === 'in_flight' ? 'blue' : 'orange'}>
              {onecWriteStateText(intent)}
            </Tag>
            {intent.attemptNo > 1 ? <Typography.Text type="secondary">попытка {intent.attemptNo}</Typography.Text> : null}
          </Space>
          {intent.state === 'failed_final' && intent.resultCode === 'COUNTERPARTY_EXISTS' ? (
            <Typography.Text type="secondary">1С нашла похожего контрагента. Найдите его ниже и свяжите клиента с ним.</Typography.Text>
          ) : null}
          {intent.canCancel ? (
            <Popconfirm title="Отменить запись? В 1С ничего не создавалось." okText="Отменить запись" cancelText="Нет"
              onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'cancel' }), 'Запись отменена'); }}>
              <Button size="small" disabled={disabled}>Отменить запись</Button>
            </Popconfirm>
          ) : null}
          {intent.canRetry ? (
            <Popconfirm title="Отправить в 1С ещё раз те же данные?" okText="Повторить" cancelText="Отмена"
              onConfirm={() => { void run(() => onecWriteApi.retry(intent.intentId, intent.attemptNo), 'Отправлено повторно'); }}>
              <Button size="small" disabled={disabled}>Повторить</Button>
            </Popconfirm>
          ) : null}
          {intent.canResolve && (intent.state === 'needs_reconciliation' || intent.state === 'outcome_unknown') ? (
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              <Typography.Text type="secondary">Проверьте в 1С, создан ли контрагент этого клиента. Если создан — выберите его и свяжите; если нет — отметьте это.</Typography.Text>
              {canSearch ? null : (
                <Typography.Text type="secondary">Выбрать контрагента 1С может сотрудник с правом «Клиенты: данные контрагента 1С».</Typography.Text>
              )}
              <Space wrap>
                {canSearch ? (
                  <Select showSearch allowClear filterOption={false} style={{ minWidth: 360 }} value={choice} disabled={disabled}
                    placeholder="Найти контрагента 1С: название, код или телефон"
                    options={found.map((item) => ({ value: item.refKey1c, label: `${counterpartyName(item.name, item.refKey1c)}${item.code ? ` (${item.code})` : ''}` }))}
                    onSearch={(text) => { void search(text); }} onChange={(value) => setChoice(value ?? null)} />
                ) : null}
                {canSearch ? (
                  <Popconfirm title="Связать клиента с этим контрагентом 1С?" okText="Связать" cancelText="Отмена" disabled={!choice || disabled}
                    onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'link', refKey1c: choice! }).then((answer) => { onLinkedRef.current(); return answer; }), 'Клиент связан'); }}>
                    <Button size="small" type="primary" disabled={!choice || disabled}>Связать</Button>
                  </Popconfirm>
                ) : null}
                {state.linked && linkedRefKey1c ? (
                  <Popconfirm title="Оставить клиенту текущего контрагента 1С?" okText="Оставить" cancelText="Отмена" disabled={disabled}
                    onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'link', refKey1c: linkedRefKey1c }), 'Оставлен текущий контрагент'); }}>
                    <Button size="small" disabled={disabled}>Оставить текущего</Button>
                  </Popconfirm>
                ) : null}
                {state.linked ? null : (
                  <Popconfirm title="В 1С контрагента этого клиента нет?" okText="Нет в 1С" cancelText="Отмена"
                    onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'absent' }), 'Отмечено: в 1С нет'); }}>
                    <Button size="small" disabled={disabled}>В 1С нет</Button>
                  </Popconfirm>
                )}
              </Space>
            </Space>
          ) : null}
        </Space>
      ) : null}
      {preview ? (
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            Будет создан контрагент «{preview.payload.name}» ({preview.payload.kind === 'legal' ? 'юрлицо' : 'физлицо'})
            {preview.payload.phones?.length ? `, телефоны: ${preview.payload.phones.join(', ')}` : ', без телефона'}.
          </Typography.Text>
          {preview.stale ? <Alert type="warning" showIcon message="Данные контрагентов 1С устарели — проверить дубли нельзя. Дождитесь очередной выгрузки 1С." /> : null}
          {preview.issues.map((issue) => <Alert key={issue.code} type="warning" showIcon message={issue.message} />)}
          {preview.duplicateFound && preview.candidates.length === 0 ? (
            <Alert type="warning" showIcon message="В 1С уже есть похожий контрагент — создать нового нельзя. Связать клиента с ним может сотрудник с правом «Клиенты: данные контрагента 1С»." />
          ) : null}
          {preview.candidates.length > 0 ? (
            <List size="small" bordered
              header={<Typography.Text type="warning">В 1С уже есть похожий контрагент — создать нового нельзя, свяжите клиента с ним</Typography.Text>}
              dataSource={preview.candidates} rowKey={(item) => item.refKey1c}
              renderItem={(item) => (
                <List.Item actions={[item.linkedClientName ? (
                  <Typography.Text key="taken" type="secondary">у клиента «{item.linkedClientName}»</Typography.Text>
                ) : (
                  <Popconfirm key="link" title="Сопоставить клиента с этим контрагентом 1С?" okText="Сопоставить" cancelText="Отмена" disabled={disabled}
                    onConfirm={() => onLink(item.refKey1c)}>
                    <Button size="small" type="primary" disabled={disabled}>Связать</Button>
                  </Popconfirm>
                )]}>
                  <List.Item.Meta title={<Space size={8} wrap><span>{counterpartyName(item.name, item.refKey1c)}</span>{item.code ? <Typography.Text type="secondary">{item.code}</Typography.Text> : null}
                    <Tag color="blue">{item.matchedBy.map((reason) => MATCHED_BY_TEXT[reason] ?? reason).join(', ')}</Tag></Space>} />
                </List.Item>
              )} />
          ) : null}
          <Popconfirm title="Создать этого контрагента в 1С?" okText="Создать" cancelText="Отмена" disabled={!preview.ready || disabled} onConfirm={create}>
            <Button type="primary" disabled={!preview.ready || disabled} loading={sending}>Создать в 1С</Button>
          </Popconfirm>
        </Space>
      ) : null}
    </Space>
  );
};

/** What the person saw: a decision is refused once the write has newer evidence. */
function expected(intent: OnecWriteIntent) {
  return {
    expectedState: intent.state as 'needs_reconciliation' | 'outcome_unknown' | 'in_flight',
    expectedAttemptNo: intent.attemptNo,
    expectedEvidenceSeq: intent.evidenceSeq,
  };
}
