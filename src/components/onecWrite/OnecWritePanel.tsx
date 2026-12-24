import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, List, Popconfirm, Select, Space, Tag, Typography, message } from 'antd';
import { isApiError } from '../../api/apiError';
import { onecWriteApi, type OnecWriteCandidate, type OnecWriteEntityState, type OnecWriteEntityType, type OnecWriteIntent } from '../../api/onecWriteApi';
import { partyContactsApi } from '../../api/partyContactsApi';
import { counterpartyName, newWriteKey, onecWriteErrorMessage, onecWriteStateText, onecWriteWillCreate, MATCHED_BY_TEXT, ONEC_WRITE_TEXTS, onecWriteExistsText } from './onecWriteModel';

interface Props {
  entityType: OnecWriteEntityType;
  entityId: number;
  /** The 1C object the card shows now: a change made by the card (link, unlink) makes the panel look again. */
  linkedRefKey1c: string | null;
  /** The entity got a link (created in 1C or chosen): the card reloads its link. */
  onLinked: () => void;
  /** «Связать» with an object found in 1C — the ordinary link command of the card. */
  onLink: (refKey1c: string) => void;
  /** May search the 1C objects for «Разрешить» (a client — clients.onec_data.view). */
  canSearch: boolean;
  busy: boolean;
}

const POLL_MS = 5000;

/**
 * «Создать в 1С» of an entity without a 1C object (plans 1c-agent slices C3 — a client, C4 — a film): what will be sent,
 * whether 1C already has it (then only «Связать»), similar objects a person must look through and confirm, the state of
 * the write, «Повторить» and «Разрешить».
 * Only names and numbers are shown — no ids of 1C or of commands.
 */
export const OnecWritePanel: React.FC<Props> = ({ entityType, entityId, linkedRefKey1c, onLinked, onLink, canSearch, busy }) => {
  const [state, setState] = useState<OnecWriteEntityState | null>(null);
  /** The list of similar objects the person confirmed: another list needs another confirmation. */
  const [confirmedSimilar, setConfirmedSimilar] = useState<string | null>(null);
  const texts = ONEC_WRITE_TEXTS[entityType];
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [found, setFound] = useState<OnecWriteCandidate[]>([]);
  const [choice, setChoice] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  // Whether the entity was linked when the panel last looked: the card is told only about a change seen here (unlinked →
  // linked), never on the first look at an already linked client — and the callback is read from a ref, so a new identity
  // of it from a re-render never starts another load.
  const wasLinkedRef = useRef<boolean | null>(null);
  const onLinkedRef = useRef(onLinked);
  onLinkedRef.current = onLinked;

  const load = useCallback(async () => {
    try {
      const next = await onecWriteApi.state(entityType, entityId);
      setState(next);
      setError(null);
      // What the backend shows now settles any click whose answer was lost: the next click is a new action with a new key.
      keyRef.current = null;
      if (wasLinkedRef.current === false && next.linked) onLinkedRef.current();
      wasLinkedRef.current = next.linked;
    } catch (failure) {
      setError(onecWriteErrorMessage(failure, entityType));
    }
  }, [entityType, entityId]);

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
      if (isApiError(failure, 'ONEC_WRITE_CANDIDATES_FOUND')) message.warning(onecWriteErrorMessage(failure, entityType));
      else message.error(onecWriteErrorMessage(failure, entityType));
    } finally {
      setSending(false);
      await load();
    }
  };

  const create = () => {
    const hash = state?.preview?.payloadHash;
    if (!hash) return;
    keyRef.current = keyRef.current ?? newWriteKey();
    const similarHash = state?.preview?.similarHash ?? null;
    const body = { expectedPayloadHash: hash, ...(similarHash !== null && similarHash === confirmedSimilar ? { confirmedSimilarHash: similarHash } : {}) };
    void run(() => onecWriteApi.create(entityType, entityId, body, keyRef.current!), 'Отправлено в 1С');
  };

  const search = async (text: string) => {
    const epoch = ++searchEpoch.current; // only the latest search may fill the list
    if (!text.trim()) { setFound([]); return; }
    try {
      const items: OnecWriteCandidate[] = entityType === 'client'
        ? (await partyContactsApi.clientCounterpartyCandidates(entityId, text)).items
        : (await onecWriteApi.filmNomenclature(text)).items;
      if (epoch === searchEpoch.current) setFound(items);
    } catch {
      if (epoch === searchEpoch.current) setFound([]);
    }
  };

  if (error) return <Alert type="error" showIcon message={error} />;
  // The backend compares the entity with the whole 1C copy: say so instead of an empty place. A linked one has nothing to wait for.
  if (!state) return linkedRefKey1c ? null : <Typography.Text type="secondary">Проверяем данные 1С…</Typography.Text>;
  // A linked entity shows the block only when its write still needs a person (e.g. two attempts created two objects).
  if (state.linked && !(state.intent && (state.intent.state === 'needs_reconciliation' || state.intent.state === 'outcome_unknown'))) return null;
  const intent: OnecWriteIntent | null = state.intent;
  const preview = state.preview;
  const disabled = busy || sending;
  // The object is already in 1C (by the copy or by its own answer): the found list or the notice says what to do, not «будет создана».
  const alreadyThere = Boolean(preview && (preview.duplicateFound || preview.issues.some((issue) => issue.code === 'ONEC_WRITE_EXISTS_PENDING')));
  const similarConfirmed = !preview || preview.similarHash === null || confirmedSimilar === preview.similarHash;
  const objectList = (items: OnecWriteCandidate[], header: React.ReactNode) => (
    <List size="small" bordered header={header} dataSource={items} rowKey={(item) => item.refKey1c}
      renderItem={(item) => {
        const taken = item.linkedClientName ?? item.linkedFilmName ?? null;
        return (
          <List.Item actions={[taken ? (
            <Typography.Text key="taken" type="secondary">{texts.takenBy} «{taken}»</Typography.Text>
          ) : (
            <Popconfirm key="link" title={texts.linkConfirm} okText="Связать" cancelText="Отмена" disabled={disabled} onConfirm={() => onLink(item.refKey1c)}>
              <Button size="small" type="primary" disabled={disabled}>Связать</Button>
            </Popconfirm>
          )]}>
            <List.Item.Meta title={<Space size={8} wrap><span>{counterpartyName(item.name, item.refKey1c)}</span>{item.code ? <Typography.Text type="secondary">{item.code}</Typography.Text> : null}
              {item.matchedBy?.length ? <Tag color="blue">{item.matchedBy.map((reason) => MATCHED_BY_TEXT[reason] ?? reason).join(', ')}</Tag> : null}</Space>} />
          </List.Item>
        );
      }} />
  );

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
          {!alreadyThere && intent.state === 'failed_final' && (intent.resultCode === 'COUNTERPARTY_EXISTS' || intent.resultCode === 'NAME_EXISTS') ? (
            <Typography.Text type="secondary">{texts.refused}</Typography.Text>
          ) : null}
          {intent.existsRefused ? <Alert type="warning" showIcon message={texts.retryRefused} /> : null}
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
              <Typography.Text type="secondary">{texts.check}</Typography.Text>
              {canSearch ? null : (
                <Typography.Text type="secondary">{texts.searchDenied}</Typography.Text>
              )}
              <Space wrap>
                {canSearch ? (
                  <Select showSearch allowClear filterOption={false} style={{ minWidth: 360 }} value={choice} disabled={disabled}
                    placeholder={texts.searchHint}
                    options={found.map((item) => ({ value: item.refKey1c, label: `${counterpartyName(item.name, item.refKey1c)}${item.code ? ` (${item.code})` : ''}` }))}
                    onSearch={(text) => { void search(text); }} onChange={(value) => setChoice(value ?? null)} />
                ) : null}
                {canSearch ? (
                  <Popconfirm title={texts.linkConfirm} okText="Связать" cancelText="Отмена" disabled={!choice || disabled}
                    onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'link', refKey1c: choice!, ...(state.linked ? { replaceLink: true as const } : {}) }).then((answer) => { onLinkedRef.current(); return answer; }), texts.linked); }}>
                    <Button size="small" type="primary" disabled={!choice || disabled}>Связать</Button>
                  </Popconfirm>
                ) : null}
                {state.linked ? (
                  <Popconfirm title={texts.keepConfirm} okText="Оставить" cancelText="Отмена" disabled={disabled}
                    onConfirm={() => { void run(() => onecWriteApi.resolve(intent.intentId, { ...expected(intent), action: 'keep' }).then((answer) => { onLinkedRef.current(); return answer; }), texts.kept); }}>
                    <Button size="small" disabled={disabled}>{texts.keep}</Button>
                  </Popconfirm>
                ) : null}
                {state.linked ? null : (
                  <Popconfirm title={texts.absentConfirm} okText="Нет в 1С" cancelText="Отмена"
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
          {alreadyThere ? null : <Typography.Text type="secondary">{onecWriteWillCreate(preview)}</Typography.Text>}
          {preview.stale ? <Alert type="warning" showIcon message={texts.stale} /> : null}
          {preview.issues.map((issue) => <Alert key={issue.code} type="warning" showIcon message={issue.message} />)}
          {preview.duplicateFound && preview.candidates.length === 0 ? (
            <Alert type="warning" showIcon message={texts.existsHidden} />
          ) : null}
          {preview.candidates.length > 0 ? objectList(preview.candidates, <Typography.Text type="warning">{onecWriteExistsText(entityType, preview.candidates)}</Typography.Text>) : null}
          {preview.similar.length > 0 && !preview.duplicateFound ? (
            <>
              {objectList(preview.similar, <Typography.Text>{texts.similar}</Typography.Text>)}
              <Checkbox checked={similarConfirmed} disabled={disabled} onChange={(event) => setConfirmedSimilar(event.target.checked ? preview.similarHash : null)}>
                {texts.similarConfirm}
              </Checkbox>
            </>
          ) : null}
          <Popconfirm title={texts.createConfirm} okText="Создать" cancelText="Отмена" disabled={!preview.ready || !similarConfirmed || disabled} onConfirm={create}>
            <Button type="primary" disabled={!preview.ready || !similarConfirmed || disabled} loading={sending}>Создать в 1С</Button>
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
