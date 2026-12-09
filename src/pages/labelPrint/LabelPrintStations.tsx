import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Input, InputNumber, Modal, Popconfirm, Space, Tag, Typography, message } from 'antd';
import { labelPrintApi, type LabelPrintAgent, type LabelPrintPendingCode, type LabelPrintStation } from '../../api/labelPrintApi';
import { Table } from '../../ui/tooltipDelay';
import { formatDateTime, formatDateTimeFull } from '../../utils/dateFormat';
import {
  AGENT_REVOKED_LABELS, LABEL_PRINT_DISABLED_TEXT, STATION_CODE_PATTERN, STATION_STATE_COLORS, STATION_STATE_LABELS,
  classifyLabelPrintFailure, clockDriftSeconds, clockDriftText, settingsConfig, settingsDraft, stateReasonText, stationState, type StationSettingsDraft,
} from './labelPrintModel';

/** A clock further off than this is shown: the times of the events come from the machine's computer. */
/** The same threshold the utility warns at on the machine's computer. */
const CLOCK_DRIFT_SHOWN_SECONDS = 30;

/**
 * «Станки»: the machines whose label printer is watched and the state of the utility on each. A reader with
 * `label_print.agents.manage` also adds stations, issues registration codes, pauses or switches off an agent and
 * changes the settings the utility reads.
 */
export function LabelPrintStations({ stations, canManage, onChanged }: {
  stations: LabelPrintStation[]; canManage: boolean; onChanged: () => Promise<void>;
}) {
  const [agents, setAgents] = useState<LabelPrintAgent[]>([]);
  const [codes, setCodes] = useState<LabelPrintPendingCode[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [issued, setIssued] = useState<{ code: string; expiresAt: string; station: string } | null>(null);
  const [editing, setEditing] = useState<LabelPrintStation | null>(null);
  const [draft, setDraft] = useState<StationSettingsDraft | null>(null);

  const loadAgents = useCallback(async () => {
    if (!canManage) return;
    try {
      const answer = await labelPrintApi.agents();
      setAgents(answer.agents);
      setCodes(answer.pendingCodes);
      setError(null);
    } catch (caught) {
      const failure = classifyLabelPrintFailure(caught);
      setError(failure.kind === 'error' ? failure.message : LABEL_PRINT_DISABLED_TEXT);
    }
  }, [canManage]);

  useEffect(() => { void loadAgents(); }, [loadAgents]);

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action();
      await Promise.all([onChanged(), loadAgents()]);
      return true;
    } catch (caught) {
      const failure = classifyLabelPrintFailure(caught);
      void message.error(failure.kind === 'error' ? failure.message : LABEL_PRINT_DISABLED_TEXT);
      return false;
    }
  };

  const addStation = async () => {
    if (await run(() => labelPrintApi.createStation({ code: code.trim(), title: title.trim() }))) {
      setCode('');
      setTitle('');
    }
  };

  const issue = async (station: LabelPrintStation) => {
    await run(async () => {
      const result = await labelPrintApi.issueCode(station.stationId, null);
      setIssued({ code: result.registrationCode, expiresAt: result.expiresAt, station: station.title });
    });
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

  const openSettings = (station: LabelPrintStation) => {
    setEditing(station);
    setDraft(settingsDraft(station));
  };
  const patchDraft = (patch: Partial<StationSettingsDraft>) => setDraft((current) => (current ? { ...current, ...patch } : current));

  const saveSettings = async () => {
    if (!editing || !draft) return;
    // The version the form was opened with goes along: a station someone else changed meanwhile is not overwritten.
    const saved = await run(() => labelPrintApi.updateStation(editing.stationId, {
      version: editing.configVersion, title: draft.title.trim() || editing.title, config: settingsConfig(draft),
    }));
    if (saved) setEditing(null);
  };

  const pendingOf = (stationId: number) => codes.filter((item) => item.stationId === stationId);
  const historyOf = (stationId: number) => agents.filter((agent) => agent.stationId === stationId && agent.revokedAt !== null);
  const codeValid = STATION_CODE_PATTERN.test(code.trim()) && title.trim().length > 0;

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {canManage ? (
        <Space wrap>
          <Input placeholder="Код станка (латиница, например KS828D-01)" maxLength={50} style={{ width: 300, maxWidth: '100%' }}
            value={code} onChange={(event) => setCode(event.target.value)} />
          <Input placeholder="Название (например, Пильный центр KDT)" maxLength={200} style={{ width: 320, maxWidth: '100%' }}
            value={title} onChange={(event) => setTitle(event.target.value)} />
          <Button type="primary" disabled={!codeValid} onClick={() => { void addStation(); }}>Добавить станок</Button>
        </Space>
      ) : null}
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<LabelPrintStation>
        rowKey="stationId" size="small" dataSource={stations} pagination={false} scroll={{ x: 1200 }}
        locale={{ emptyText: canManage ? 'Станков пока нет: добавьте станок и выдайте код регистрации для утилиты' : 'Станков пока нет' }}
        columns={[
          { title: 'Станок', render: (_: unknown, station) => <span><Typography.Text strong>{station.title}</Typography.Text><Typography.Text type="secondary"> · {station.code}</Typography.Text></span> },
          {
            title: 'Состояние', render: (_: unknown, station) => {
              const state = stationState(station);
              return (
                <Space size={4} wrap>
                  <Tag color={STATION_STATE_COLORS[state]}>{STATION_STATE_LABELS[state]}</Tag>
                  {state === 'degraded' && station.stateReason ? <Typography.Text type="secondary">{stateReasonText(station.stateReason)}</Typography.Text> : null}
                </Space>
              );
            },
          },
          { title: 'Последний сигнал', dataIndex: 'lastHeartbeatAt', render: (value: string | null) => (value ? formatDateTimeFull(value) : '—') },
          { title: 'Последнее событие', dataIndex: 'lastEventAt', render: (value: string | null) => (value ? formatDateTimeFull(value) : '—') },
          {
            title: 'Очередь утилиты', render: (_: unknown, station) => (
              <Space size={4} wrap>
                <span>{station.queueLength ?? '—'}</span>
                {(station.quarantined ?? 0) > 0 ? <Tag color="red" title="События, которые ERP отклонила окончательно; они лежат в карантине на компьютере станка">отклонено: {station.quarantined}</Tag> : null}
              </Space>
            ),
          },
          {
            title: 'Компьютер', render: (_: unknown, station) => {
              const drift = clockDriftSeconds(station);
              return (
                <Space size={4} wrap>
                  <span>{station.machineName ?? '—'}{station.agentVersion ? <Typography.Text type="secondary"> · {station.agentVersion}</Typography.Text> : null}</span>
                  {drift !== null && Math.abs(drift) > CLOCK_DRIFT_SHOWN_SECONDS
                    ? <Tag color="orange" title="Время бирок записывается по часам компьютера станка. Включите на нём синхронизацию времени.">часы {drift > 0 ? 'спешат' : 'отстают'} на {clockDriftText(drift)}</Tag> : null}
                </Space>
              );
            },
          },
          ...(canManage ? [{
            title: '', render: (_: unknown, station: LabelPrintStation) => (
              <Space size={4} wrap>
                <Button size="small" onClick={() => openSettings(station)}>Настройки</Button>
                <Popconfirm
                  title={station.agentId ? 'Выдать код для новой установки? После регистрации по нему прежняя установка перестанет работать.' : 'Выдать код регистрации для утилиты этого станка?'}
                  okText="Выдать" cancelText="Отмена" onConfirm={() => issue(station)}>
                  <Button size="small">Код регистрации</Button>
                </Popconfirm>
                {station.agentId ? (
                  <Button size="small" onClick={() => { void run(() => labelPrintApi.setAgentMode(station.agentId!, station.mode === 'disabled' ? 'enabled' : 'disabled')); }}>
                    {station.mode === 'disabled' ? 'Возобновить приём' : 'Приостановить приём'}
                  </Button>
                ) : null}
                {station.agentId ? (
                  <Popconfirm title="Отключить утилиту этого станка? Её ключ перестанет работать, для возврата понадобится новый код регистрации."
                    okText="Отключить" cancelText="Отмена" onConfirm={() => run(() => labelPrintApi.revokeAgent(station.agentId!))}>
                    <Button danger size="small">Отключить</Button>
                  </Popconfirm>
                ) : null}
              </Space>
            ),
          }] : []),
        ]}
        expandable={canManage ? {
          rowExpandable: (station) => pendingOf(station.stationId).length > 0 || historyOf(station.stationId).length > 0,
          expandedRowRender: (station) => (
            <Space direction="vertical" size={4}>
              {pendingOf(station.stationId).map((item) => (
                <Typography.Text key={item.codeId} type="secondary">Код регистрации выдан {formatDateTime(item.createdAt)}, не использован, действует до {formatDateTime(item.expiresAt)}</Typography.Text>
              ))}
              {historyOf(station.stationId).map((agent) => (
                <Typography.Text key={agent.agentId} type="secondary">
                  {agent.machineName}{agent.agentVersion ? ` · ${agent.agentVersion}` : ''}: установлен {formatDateTime(agent.registeredAt)},{' '}
                  {agent.revokedReason ? AGENT_REVOKED_LABELS[agent.revokedReason] : 'отключён'} {formatDateTime(agent.revokedAt)}
                </Typography.Text>
              ))}
            </Space>
          ),
        } : undefined}
      />
      <Modal open={Boolean(issued)} onCancel={() => setIssued(null)} title={`Код регистрации: ${issued?.station ?? ''}`} destroyOnClose
        footer={[<Button key="copy" type="primary" onClick={() => { void copy(); }}>Копировать</Button>, <Button key="close" onClick={() => setIssued(null)}>Закрыть</Button>]}>
        <Typography.Paragraph copyable={false} code style={{ fontSize: 18, wordBreak: 'break-all' }}>{issued?.code}</Typography.Paragraph>
        <Typography.Text type="secondary">Код действует 24 часа и показывается один раз. Его вводят при установке утилиты на компьютере станка</Typography.Text>
      </Modal>
      <Modal open={Boolean(editing && draft)} onCancel={() => setEditing(null)} title={`Настройки станка ${editing?.code ?? ''}`} destroyOnClose
        okText="Сохранить" cancelText="Отмена" onOk={() => { void saveSettings(); }}>
        {draft ? (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <Typography.Text>Название</Typography.Text>
            <Input maxLength={200} value={draft.title} onChange={(event) => patchDraft({ title: event.target.value })} />
            <Typography.Text>Папки заказов на компьютере станка, по одной в строке</Typography.Text>
            <Input.TextArea autoSize={{ minRows: 1, maxRows: 5 }} placeholder="U:\УП\PC.KDT" value={draft.orderFolders}
              onChange={(event) => patchDraft({ orderFolders: event.target.value })} />
            <Checkbox checked={draft.exportEnabled} onChange={(event) => patchDraft({ exportEnabled: event.target.checked })}>
              Записывать итоги дня в файл CSV на компьютере станка
            </Checkbox>
            <Typography.Text>Папка для файла итогов</Typography.Text>
            <Input maxLength={400} disabled={!draft.exportEnabled} value={draft.exportFolder}
              onChange={(event) => patchDraft({ exportFolder: event.target.value })} />
            <Typography.Text>Как часто обновлять файл, минут</Typography.Text>
            <InputNumber min={1} max={1439} precision={0} disabled={!draft.exportEnabled} style={{ width: 160 }} value={draft.exportIntervalMinutes}
              onChange={(value) => patchDraft({ exportIntervalMinutes: typeof value === 'number' ? value : null })} />
            <Checkbox checked={draft.exportDetails} disabled={!draft.exportEnabled} onChange={(event) => patchDraft({ exportDetails: event.target.checked })}>
              С перечнем бирок, а не только с итогами
            </Checkbox>
            <Typography.Text>Закрывать смену после простоя без печати, минут (от 5 до 1440)</Typography.Text>
            <InputNumber min={5} max={1440} precision={0} style={{ width: 160 }} value={draft.shiftIdleMinutes}
              onChange={(value) => patchDraft({ shiftIdleMinutes: typeof value === 'number' ? value : null })} />
            <Typography.Text type="secondary">Пустое поле — утилита оставляет своё значение. Настройки она забирает сама, в течение минуты после сохранения</Typography.Text>
          </Space>
        ) : null}
      </Modal>
    </Space>
  );
}
