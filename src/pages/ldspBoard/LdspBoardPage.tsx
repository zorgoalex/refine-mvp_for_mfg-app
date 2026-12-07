import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Checkbox, DatePicker, Empty, Input, Modal, Space, Spin, Tag, Typography, message } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, HistoryOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { ldspBoardApi, type LdspBoard, type LdspBoardQuery, type LdspCard, type LdspMove, type LdspStage } from '../../api/ldspBoardApi';
import { Tooltip } from '../../ui/tooltipDelay';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import { can } from '../../utils/permissions';
import {
  LDSP_BOARD_DISABLED_TEXT, LDSP_STAGE_TITLES, canDropTo, cardFacts, classifyLdspFailure, ldspMoveAuthor, ldspTargets,
  previousStage,
} from './ldspBoardModel';

const REFRESH_MS = 60_000;
const DEFAULT_DAYS = 60;
const COLUMN_STYLE = { flex: '1 0 250px', minWidth: 250, maxWidth: 380, display: 'flex', flexDirection: 'column' as const, gap: 8 };

const defaultQuery = (): LdspBoardQuery => ({ dateFrom: dayjs().subtract(DEFAULT_DAYS, 'day').format('YYYY-MM-DD') });

/**
 * «ЛДСП-работы»: saw orders by production stage (к распилу → распилено → закромлено → присажено → готово).
 * A card is a whole saw order; it is moved by hand — by dragging or with the arrows on the card.
 */
export function LdspBoardPage() {
  const [query, setQuery] = useState<LdspBoardQuery>(defaultQuery);
  const [search, setSearch] = useState('');
  const [board, setBoard] = useState<LdspBoard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [dragged, setDragged] = useState<LdspCard | null>(null);
  const [overStage, setOverStage] = useState<LdspStage | null>(null);
  const [history, setHistory] = useState<{ card: LdspCard; items: LdspMove[] | null } | null>(null);
  const latest = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const token = ++latest.current;
    if (!quiet) setLoading(true);
    try {
      const answer = await ldspBoardApi.board(query);
      if (token !== latest.current) return;
      setBoard(answer);
      setError(null);
      setDisabled(false);
    } catch (caught) {
      if (token !== latest.current) return;
      const failure = classifyLdspFailure(caught);
      if (failure.kind === 'disabled') setDisabled(true);
      else if (!quiet) setError(failure.message);
    } finally {
      if (token === latest.current) setLoading(false);
    }
  }, [query]);

  // What a move reloads is the board of the filter shown now, not of the one the move was started under.
  const loadRef = useRef(load);
  loadRef.current = load;
  const historyRequest = useRef(0);
  useEffect(() => { void load(); }, [load]);
  // The board is read again once a minute while its tab is on the screen, and when the tab comes back.
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') void load(true); };
    const timer = setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [load]);
  useEffect(() => {
    if ((query.q ?? '') === search.trim()) return undefined;
    const timer = setTimeout(() => setQuery((current) => ({ ...current, q: search.trim() || undefined })), 400);
    return () => clearTimeout(timer);
  }, [search, query.q]);

  const canManage = Boolean(board?.canManage) && can('ldsp_board.manage');

  const move = async (card: LdspCard, stage: LdspStage, confirmComposition = false) => {
    setBusyId(card.orderId);
    try {
      await ldspBoardApi.move(card, stage, confirmComposition);
      await loadRef.current(true);
    } catch (caught) {
      const failure = classifyLdspFailure(caught);
      if (failure.kind === 'disabled') setDisabled(true);
      else void message.error(failure.message);
      if (failure.kind === 'stale') await loadRef.current(true);
    } finally {
      setBusyId(null);
    }
  };

  const openHistory = async (card: LdspCard) => {
    // An answer that comes after the window was closed or another journal was opened is dropped.
    const token = ++historyRequest.current;
    setHistory({ card, items: null });
    try {
      const answer = await ldspBoardApi.moves(card.orderId);
      if (token === historyRequest.current) setHistory({ card, items: answer.items });
    } catch (caught) {
      if (token !== historyRequest.current) return;
      const failure = classifyLdspFailure(caught);
      void message.error(failure.kind === 'disabled' ? LDSP_BOARD_DISABLED_TEXT : failure.message);
      setHistory(null);
    }
  };

  const onDrop = (event: DragEvent, stage: LdspStage) => {
    event.preventDefault();
    setOverStage(null);
    const card = dragged;
    setDragged(null);
    if (card && canManage && canDropTo(card, stage)) void move(card, stage);
  };

  const renderCard = (card: LdspCard) => {
    const targets = ldspTargets(card);
    const back = previousStage(card);
    const busy = busyId === card.orderId;
    return (
      <div
        key={card.orderId} draggable={canManage && !busy} aria-label={`Заказ ${card.folderName}`}
        onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; setDragged(card); }}
        onDragEnd={() => { setDragged(null); setOverStage(null); }}
        style={{
          border: '1px solid var(--ant-color-border, #d9d9d9)', borderRadius: 8, padding: '8px 10px',
          background: 'var(--ant-color-bg-container, #fff)', opacity: busy ? 0.6 : 1, cursor: canManage ? 'grab' : 'default',
          display: 'grid', gap: 4,
        }}>
        <Space size={6} style={{ justifyContent: 'space-between', width: '100%' }}>
          <Link to={`/bazis-saw-orders/show/${card.orderId}`}><Typography.Text strong>{card.folderName}</Typography.Text></Link>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{formatDate(card.orderDate)}</Typography.Text>
        </Space>
        {card.clientName || card.onecNumber ? (
          <Typography.Text style={{ fontSize: 13 }} ellipsis>{[card.clientName, card.onecNumber ? `№ ${card.onecNumber}` : null].filter(Boolean).join(' · ')}</Typography.Text>
        ) : null}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{cardFacts(card)}{card.machine ? ` · ${card.machine}` : ''}</Typography.Text>
        <Space size={4} wrap>
          <Tooltip title={card.needsEdging ? 'В заказе есть кромка' : 'Кромки в заказе нет: этап пропускается'}>
            <Tag color={card.needsEdging ? 'blue' : undefined} style={card.needsEdging ? undefined : { opacity: 0.5 }}>кромка</Tag>
          </Tooltip>
          <Tooltip title={card.needsDrilling ? 'В заказе есть отверстия' : 'Отверстий в заказе нет: этап пропускается'}>
            <Tag color={card.needsDrilling ? 'purple' : undefined} style={card.needsDrilling ? undefined : { opacity: 0.5 }}>присадка</Tag>
          </Tooltip>
          {card.workshopCopy ? <Tag>новый цех</Tag> : null}
          {card.folderRemoved ? <Tag color="red">папка удалена</Tag> : null}
        </Space>
        {card.compositionChanged ? (
          <Alert type="warning" showIcon style={{ padding: '4px 8px' }} message="Состав изменился после отметки"
            action={canManage ? <Button size="small" disabled={busy} onClick={() => { void move(card, card.stage, true); }}>Подтвердить</Button> : undefined} />
        ) : null}
        <Space size={4} style={{ justifyContent: 'space-between', width: '100%' }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {card.stageChangedAt ? `${card.stageChangedBy ?? '—'}, ${formatDateTime(card.stageChangedAt)}` : ''}
          </Typography.Text>
          <Space size={2}>
            <Tooltip title="Журнал переносов"><Button size="small" type="text" icon={<HistoryOutlined />} aria-label="Журнал переносов" onClick={() => { void openHistory(card); }} /></Tooltip>
            {canManage && back ? (
              <Tooltip title={`Назад: ${LDSP_STAGE_TITLES[back]}`}>
                <Button size="small" icon={<ArrowLeftOutlined />} disabled={busy} aria-label={`Назад: ${LDSP_STAGE_TITLES[back]}`} onClick={() => { void move(card, back); }} />
              </Tooltip>
            ) : null}
            {canManage && targets.forward ? (
              <Tooltip title={card.compositionChanged ? 'Сначала подтвердите состав' : `Дальше: ${LDSP_STAGE_TITLES[targets.forward]}`}>
                <Button size="small" type="primary" icon={<ArrowRightOutlined />} disabled={busy || card.compositionChanged}
                  aria-label={`Дальше: ${LDSP_STAGE_TITLES[targets.forward]}`} onClick={() => { void move(card, targets.forward!); }} />
              </Tooltip>
            ) : null}
          </Space>
        </Space>
      </div>
    );
  };

  const range: [Dayjs | null, Dayjs | null] = [query.dateFrom ? dayjs(query.dateFrom) : null, query.dateTo ? dayjs(query.dateTo) : null];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Title level={4} style={{ margin: 0 }}>ЛДСП-работы</Typography.Title>
      {disabled ? <Alert type="info" showIcon message={LDSP_BOARD_DISABLED_TEXT} /> : (
        <>
          <Space wrap>
            <Input.Search allowClear placeholder="Папка заказа, номер…" style={{ width: 280, maxWidth: '100%' }}
              value={search} onChange={(event) => setSearch(event.target.value)}
              onSearch={(value) => setQuery((current) => ({ ...current, q: value.trim() || undefined }))} />
            <DatePicker.RangePicker value={range} format="DD.MM.YYYY" allowEmpty={[true, true]}
              onChange={(value) => setQuery((current) => ({ ...current, dateFrom: value?.[0]?.format('YYYY-MM-DD'), dateTo: value?.[1]?.format('YYYY-MM-DD') }))} />
            <Checkbox checked={Boolean(query.workshopCopy)} onChange={(event) => setQuery((current) => ({ ...current, workshopCopy: event.target.checked || undefined }))}>
              только новый цех
            </Checkbox>
            <Button icon={<ReloadOutlined />} onClick={() => { void load(); }} aria-label="Обновить" />
            {loading ? <Spin size="small" /> : null}
          </Space>
          {error ? <Alert type="error" showIcon message={error} /> : null}
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', overflowX: 'auto', paddingBottom: 8 }}>
            {(board?.columns ?? []).map((column) => {
              const droppable = Boolean(dragged) && canManage && canDropTo(dragged!, column.stage);
              return (
                <section
                  key={column.stage} aria-label={column.title} style={{
                    ...COLUMN_STYLE, padding: 8, borderRadius: 10,
                    background: overStage === column.stage && droppable ? 'var(--ant-color-primary-bg, #e6f4ff)' : 'var(--ant-color-fill-quaternary, #fafafa)',
                    outline: droppable ? '2px dashed var(--ant-color-primary, #1677ff)' : 'none',
                  }}
                  onDragOver={(event) => { if (droppable) { event.preventDefault(); setOverStage(column.stage); } }}
                  onDragLeave={() => setOverStage((current) => (current === column.stage ? null : current))}
                  onDrop={(event) => onDrop(event, column.stage)}>
                  <Space style={{ justifyContent: 'space-between', width: '100%' }}>
                    <Typography.Text strong>{column.title}</Typography.Text>
                    <Tag>{column.total}</Tag>
                  </Space>
                  {column.cards.length ? column.cards.map(renderCard)
                    : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Пусто" style={{ margin: '12px 0' }} />}
                  {column.total > column.cards.length ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      Показаны последние {column.cards.length} из {column.total}. Сузьте период или найдите заказ поиском.
                    </Typography.Text>
                  ) : null}
                </section>
              );
            })}
          </div>
        </>
      )}
      <Modal open={Boolean(history)} onCancel={() => { historyRequest.current += 1; setHistory(null); }} footer={null} destroyOnClose
        title={history ? `Журнал переносов: ${history.card.folderName}` : ''}>
        {history?.items === null ? <Spin /> : history?.items?.length ? (
          <Space direction="vertical" size={4} style={{ width: '100%' }}>
            {history.items.map((item) => (
              <div key={item.moveId}>
                <Typography.Text type="secondary">{formatDateTime(item.movedAt)} · {ldspMoveAuthor(item)}: </Typography.Text>
                {item.kind === 'confirm_composition'
                  ? `состав подтверждён на этапе «${LDSP_STAGE_TITLES[item.toStage]}»`
                  : `${LDSP_STAGE_TITLES[item.fromStage]} → ${LDSP_STAGE_TITLES[item.toStage]}`}
              </div>
            ))}
          </Space>
        ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Карточку ещё не переносили" />}
      </Modal>
    </Space>
  );
}
