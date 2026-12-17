import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Popconfirm, Space, Tag, Typography, message } from 'antd';
import { Table } from '../../../ui/tooltipDelay';
import type { ColumnsType } from 'antd/es/table';
import { dbReaderApi, newDbReaderActionKey, type DbReaderAgent } from '../../../api/dbReaderApi';
import { formatDateTime } from '../../../utils/dateFormat';

const REVOKE_REASON: Record<NonNullable<DbReaderAgent['revokedReason']>, string> = {
  manual: 'отозван вручную',
  restore: 'отозван при восстановлении базы',
  system: 'отозван системой',
};

const errorText = (caught: unknown): string =>
  caught instanceof Error && caught.message ? caught.message : 'Не удалось выполнить действие';

export const agentState = (agent: DbReaderAgent): { color: string; text: string } => {
  if (agent.revokedAt) return { color: 'default', text: agent.revokedReason ? REVOKE_REASON[agent.revokedReason] : 'отозван' };
  if (!agent.active) return { color: 'orange', text: 'ключ старого поколения — не действует' };
  return { color: 'green', text: 'действует' };
};

/**
 * «Агенты чтения БД»: внешние программы, читающие базу ERP (без секретов) через копию только для чтения.
 * Ключ показывается один раз при выдаче; хранится только его отпечаток. Только для права db_reader.manage.
 */
export function DbReaderAgentsConfigTab() {
  const [agents, setAgents] = useState<DbReaderAgent[]>([]);
  const [apiEnabled, setApiEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);
  // one key per user action: a retry after a lost answer is the same command, not a second agent
  const pendingKey = useRef<{ fingerprint: string; key: string } | null>(null);

  // only the answer of the latest load is shown (an earlier, slower one must not hide a just issued agent)
  const loadGeneration = useRef(0);
  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    try {
      const result = await dbReaderApi.agents();
      if (generation !== loadGeneration.current) return;
      setAgents(result.agents);
      setApiEnabled(result.apiEnabled);
      setError(null);
    } catch (caught) {
      if (generation === loadGeneration.current) setError(errorText(caught));
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const issue = async () => {
    const input = { name: name.trim(), note: note.trim() || null };
    if (!input.name) return; // Enter in «Примечание» with an empty name
    const fingerprint = JSON.stringify(input);
    if (!pendingKey.current || pendingKey.current.fingerprint !== fingerprint) {
      pendingKey.current = { fingerprint, key: newDbReaderActionKey() };
    }
    setIssuing(true);
    try {
      const result = await dbReaderApi.issue(input, pendingKey.current.key);
      pendingKey.current = null;
      if (result.key) {
        setIssued({ name: result.agent.name, key: result.key });
      } else {
        void message.warning('Ключ уже был выдан, но ответ не дошёл. Отзовите этого агента и выдайте ключ заново.');
      }
      setName('');
      setNote('');
      await load();
    } catch (caught) {
      void message.error(errorText(caught));
    } finally {
      setIssuing(false);
    }
  };

  const revoke = async (agent: DbReaderAgent) => {
    try {
      await dbReaderApi.revoke(agent.agentId);
      void message.success(`Ключ агента «${agent.name}» отозван`);
      await load();
    } catch (caught) {
      void message.error(errorText(caught));
    }
  };

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.key);
      void message.success('Ключ скопирован');
    } catch {
      void message.error('Не удалось скопировать — выделите ключ и скопируйте вручную');
    }
  };

  const columns: ColumnsType<DbReaderAgent> = [
    { title: 'Агент', dataIndex: 'name', render: (value: string, agent) => (
      <Space direction="vertical" size={0}>
        <Typography.Text strong>{value}</Typography.Text>
        {agent.note ? <Typography.Text type="secondary">{agent.note}</Typography.Text> : null}
      </Space>
    ) },
    { title: 'Состояние', key: 'state', render: (_: unknown, agent) => {
      const state = agentState(agent);
      return <Tag color={state.color}>{state.text}</Tag>;
    } },
    { title: 'Выдан', key: 'created', render: (_: unknown, agent) => (
      <>{formatDateTime(agent.createdAt)}{agent.createdBy ? ` · ${agent.createdBy}` : ''}</>
    ) },
    { title: 'Последний запрос', dataIndex: 'lastUsedAt', render: (value: string | null) => (value ? formatDateTime(value) : '—') },
    { title: 'Отозван', key: 'revoked', render: (_: unknown, agent) => (
      agent.revokedAt ? <>{formatDateTime(agent.revokedAt)}{agent.revokedBy ? ` · ${agent.revokedBy}` : ''}</> : '—'
    ) },
    { title: '', key: 'actions', width: 120, render: (_: unknown, agent) => (agent.revokedAt ? null : (
      <Popconfirm
        title={`Отозвать ключ агента «${agent.name}»? Его текущие запросы прервутся, для возврата понадобится новый ключ.`}
        okText="Отозвать"
        cancelText="Отмена"
        onConfirm={() => revoke(agent)}
      >
        <Button danger size="small">Отозвать</Button>
      </Popconfirm>
    )) },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
        Внешние программы (ИИ-агенты), которые читают базу ERP через копию только для чтения: отчёты, поиск, аналитика.
        Пароли, токены и другие секреты им недоступны, каждый запрос записывается в журнал. Ключ показывается один раз.
      </Typography.Paragraph>
      {!apiEnabled ? (
        <Alert type="info" showIcon message="Доступ агентов к базе на сервере сейчас выключен: выданные ключи заработают после включения." />
      ) : null}
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Form layout="inline" onFinish={() => { void issue(); }}>
        <Form.Item label="Название агента" required>
          <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder="Например: Аналитик на ноутбуке" style={{ width: 260 }} />
        </Form.Item>
        <Form.Item label="Примечание">
          <Input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} style={{ width: 260 }} />
        </Form.Item>
        <Form.Item>
          <Button type="primary" htmlType="submit" loading={issuing} disabled={!name.trim()}>Выдать ключ</Button>
        </Form.Item>
      </Form>
      <Table rowKey="agentId" size="small" loading={loading} columns={columns} dataSource={agents} pagination={false}
        locale={{ emptyText: 'Агентов нет' }} />
      <Modal
        open={Boolean(issued)}
        onCancel={() => setIssued(null)}
        title={`Ключ агента «${issued?.name ?? ''}»`}
        destroyOnClose
        maskClosable={false}
        footer={[
          <Button key="copy" type="primary" onClick={() => { void copy(); }}>Копировать</Button>,
          <Button key="close" onClick={() => setIssued(null)}>Закрыть</Button>,
        ]}
      >
        <Typography.Paragraph code style={{ fontSize: 16, wordBreak: 'break-all' }}>{issued?.key}</Typography.Paragraph>
        <Typography.Text type="secondary">
          Ключ показывается один раз: сохраните его в настройках агента. Потерянный ключ не восстановить — отзовите агента и выдайте новый.
        </Typography.Text>
      </Modal>
    </Space>
  );
}
