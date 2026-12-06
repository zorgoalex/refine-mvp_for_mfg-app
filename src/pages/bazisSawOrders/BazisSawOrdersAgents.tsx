import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Input, Modal, Popconfirm, Select, Space, Tag, Typography, message } from 'antd';
import {
  bazisSawOrdersApi, type AgentMode, type SawAgent, type SawPendingCode,
} from '../../api/bazisSawOrdersApi';
import { Table } from '../../ui/tooltipDelay';
import { formatDateTime } from '../../utils/dateFormat';
import { AGENT_STATE_LABELS, MODE_LABELS, agentState, classifyFailure } from './bazisSawOrdersModel';

/** «Рабочие места»: the utility agents of the managers' computers (only for readers with `bazis_saw_orders.agents.manage`). */
/** Why the utility could not send a folder, in the words of the screen. */
const PROBLEM_LABELS: Record<string, string> = {
  ORDER_INVALID: 'папка отклонена', PARSE_FAILED: 'файл не разобран', ROOT_OWNED: 'каталог занят другим рабочим местом',
};

export function BazisSawOrdersAgents({ open, onClose, onRenamed }: { open: boolean; onClose: () => void; onRenamed?: () => void }) {
  const [agents, setAgents] = useState<SawAgent[]>([]);
  const [codes, setCodes] = useState<SawPendingCode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [newWorkshop, setNewWorkshop] = useState(false);
  const [issued, setIssued] = useState<{ code: string; expiresAt: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const answer = await bazisSawOrdersApi.agents();
      setAgents(answer.agents);
      setCodes(answer.pendingCodes);
      setError(null);
    } catch (caught) {
      const failure = classifyFailure(caught);
      setError(failure.kind === 'error' ? failure.message : 'Раздел сейчас выключен');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await load();
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : 'Раздел сейчас выключен');
    }
  };

  const issue = async () => {
    try {
      const result = await bazisSawOrdersApi.issueCode(note.trim() || null, newWorkshop);
      setIssued({ code: result.registrationCode, expiresAt: result.expiresAt });
      setNote('');
      setNewWorkshop(false);
      await load();
    } catch (caught) {
      const failure = classifyFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : 'Раздел сейчас выключен');
    }
  };

  const copy = async () => {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      void message.success('Код скопирован');
    } catch {
      void message.warning('Не удалось скопировать: выделите код и скопируйте вручную');
    }
  };

  return (
    <Modal open={open} onCancel={onClose} footer={null} width={1100} title="Рабочие места утилиты Базис-распила" destroyOnClose>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap>
          <Input placeholder="Заметка к коду (например, имя менеджера)" maxLength={200} style={{ width: 320, maxWidth: '100%' }}
            value={note} onChange={(event) => setNote(event.target.value)} />
          <Checkbox checked={newWorkshop} onChange={(event) => setNewWorkshop(event.target.checked)}>
            рабочее место нового цеха (на нём только копии папок)
          </Checkbox>
          <Button type="primary" onClick={() => { void issue(); }}>Выдать код регистрации</Button>
        </Space>
        {codes.length ? (
          <Typography.Text type="secondary">
            Невостребованных кодов: {codes.length}
            {codes.map((code) => ` · ${code.note ? `«${code.note}»` : 'без заметки'}${code.isNewWorkshop ? ', новый цех' : ''} до ${formatDateTime(code.expiresAt)}`).join('')}
          </Typography.Text>
        ) : null}
        {error ? <Alert type="error" showIcon message={error} /> : null}
        <Typography.Text type="secondary">
          Рабочему месту можно дать своё название (карандаш рядом с именем): оно показывается в списке заказов вместо технического имени компьютера. Пустое название возвращает техническое имя.
        </Typography.Text>
        <Table<SawAgent>
          rowKey="agentId" size="small" loading={loading} dataSource={agents} pagination={false} scroll={{ x: 1000 }}
          columns={[
            {
              title: 'Рабочее место', render: (_: unknown, agent) => {
                const active = agentState(agent) === 'active';
                const shown = agent.displayName?.trim() || agent.machineName;
                return (
                  <div style={{ minWidth: 160 }}>
                    <Typography.Text strong
                      editable={active ? {
                        tooltip: 'Своё название', maxLength: 100, text: agent.displayName ?? '',
                        onChange: (value) => {
                          const next = value.trim() || null;
                          // The list of orders under this window shows the name too: it is read again.
                          if (next !== (agent.displayName ?? null)) void run(() => bazisSawOrdersApi.patchAgent(agent.agentId, { displayName: next }).then(() => onRenamed?.()));
                        },
                      } : false}>
                      {shown}
                    </Typography.Text>
                    {agent.displayName?.trim() ? <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>{agent.machineName}</Typography.Text> : null}
                  </div>
                );
              },
            },
            { title: 'Менеджер', dataIndex: 'managerName', render: (value: string | null) => value ?? '—' },
            {
              title: 'Режим', render: (_: unknown, agent) => {
                const active = agentState(agent) === 'active';
                return (
                  <Select<AgentMode> size="small" style={{ width: 160 }} value={agent.mode} disabled={!active}
                    options={(Object.keys(MODE_LABELS) as AgentMode[]).map((mode) => ({ value: mode, label: MODE_LABELS[mode] }))}
                    onChange={(mode) => { void run(() => bazisSawOrdersApi.patchAgent(agent.agentId, { mode })); }} />
                );
              },
            },
            // Set with the registration code: it decides, before the first folder arrives, whether folders are copies.
            { title: 'Новый цех', render: (_: unknown, agent) => (agent.isNewWorkshop ? <Tag color="blue">новый цех</Tag> : '—') },
            { title: 'Версия', dataIndex: 'agentVersion', render: (value: string | null) => value ?? '—' },
            { title: 'Был на связи', dataIndex: 'lastSeenAt', render: (value: string | null) => (value ? formatDateTime(value) : '—') },
            {
              title: 'Каталоги', render: (_: unknown, agent) => (agent.roots.length
                ? agent.roots.map((root) => <div key={root.rootId} title={root.path} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{root.path}</div>)
                : '—'),
            },
            {
              title: 'Состояние', render: (_: unknown, agent) => {
                const state = agentState(agent);
                return <Tag color={state === 'active' ? 'green' : 'default'}>{AGENT_STATE_LABELS[state]}</Tag>;
              },
            },
            {
              title: 'Не отправлено', render: (_: unknown, agent) => {
                const problems = Array.isArray(agent.problems) ? agent.problems : [];
                if (!problems.length) return typeof agent.queue?.rejected === 'number' && agent.queue.rejected > 0 ? `отклонено: ${agent.queue.rejected}` : '—';
                return problems.map((problem, index) => (
                  <div key={index} title={typeof problem.sinceUtc === 'string' ? `с ${formatDateTime(problem.sinceUtc)}` : undefined}>
                    <Tag color="orange">{typeof problem.code === 'string' ? PROBLEM_LABELS[problem.code] ?? problem.code : 'ошибка'}</Tag>{typeof problem.orderKey === 'string' ? problem.orderKey : ''}
                  </div>
                ));
              },
            },
            {
              title: '', render: (_: unknown, agent) => (agentState(agent) === 'active' ? (
                <Popconfirm title="Отключить это рабочее место? Утилита перестанет отправлять папки." okText="Отключить" cancelText="Отмена"
                  onConfirm={() => run(() => bazisSawOrdersApi.revoke(agent.agentId))}>
                  <Button danger size="small">Отключить</Button>
                </Popconfirm>
              ) : null),
            },
          ]}
        />
      </Space>
      <Modal open={Boolean(issued)} onCancel={() => setIssued(null)} title="Код регистрации" destroyOnClose
        footer={[<Button key="copy" type="primary" onClick={() => { void copy(); }}>Копировать</Button>, <Button key="close" onClick={() => setIssued(null)}>Закрыть</Button>]}>
        <Typography.Paragraph copyable={false} code style={{ fontSize: 18, wordBreak: 'break-all' }}>{issued?.code}</Typography.Paragraph>
        <Typography.Text type="secondary">Код действует 24 часа и показывается один раз</Typography.Text>
      </Modal>
    </Modal>
  );
}
