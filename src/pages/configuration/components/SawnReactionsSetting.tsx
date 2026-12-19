import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Input, Modal, Space, Tag, Typography, message } from 'antd';
import { ApiError } from '../../../api/apiError';
import { cncSawnSignalsApi } from '../../../api/cncSawnSignalsApi';
import type { CncSawnSignalSettings } from '../../../api/types/cncSawnSignals.types';
import {
  MAX_SAWN_REACTIONS, parseSawnReactionInput, removedSawnReactions, sameSawnReactionSet,
} from '../sawnReactions';

const { Text } = Typography;

function errorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

/** «Реакции „Распилено“ в чате станка»: any reaction of the set means the file was sawn. */
/**
 * `onSettings` passes the snapshots this editor obtains after a user action (its own save, the reload after a 409) to
 * the parent switch. The initial read is not passed on: it may complete after the user already toggled the switch.
 */
export function SawnReactionsSetting({ canManage, canView, onSettings, snapshot }: {
  canManage: boolean; canView: boolean; onSettings?: (settings: CncSawnSignalSettings) => void;
  /** A newer snapshot obtained by the parent (switch command): a newer reaction set replaces the shown one, unsaved
   * edits stay (final review #4). */
  snapshot?: CncSawnSignalSettings | null;
}) {
  const [saved, setSaved] = useState<CncSawnSignalSettings | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async (isCancelled: () => boolean = () => false, share = false) => {
    try {
      const settings = await cncSawnSignalsApi.settings();
      if (isCancelled()) return;
      if (share) onSettings?.(settings);
      setSaved(settings);
      setDraft(settings.reactions ?? ['👍']);
      setLoadError(null);
    } catch {
      if (!isCancelled()) setLoadError('Не удалось прочитать реакции «Распилено».');
    }
  };
  // The settings endpoint needs cut.manage or audit.view: without them the block is not shown at all.
  useEffect(() => {
    if (!canView) return undefined;
    let cancelled = false;
    void load(() => cancelled);
    return () => { cancelled = true; };
  }, [canView]);

  useEffect(() => {
    if (!snapshot || !saved || snapshot.reactionsRevision <= saved.reactionsRevision) return;
    const unsaved = !sameSawnReactionSet(saved.reactions ?? ['👍'], draft);
    setSaved(snapshot);
    if (!unsaved) setDraft(snapshot.reactions ?? ['👍']);
  }, [snapshot]);

  const changed = useMemo(() => saved !== null && !sameSawnReactionSet(saved.reactions ?? ['👍'], draft), [saved, draft]);

  const add = () => {
    const { reactions, invalid } = parseSawnReactionInput(input);
    if (invalid.length > 0) {
      setInputError(`Не эмодзи: ${invalid.join(' ')}. Вставьте обычный эмодзи Telegram (не премиум).`);
      return;
    }
    const next = [...draft];
    for (const reaction of reactions) if (!next.includes(reaction)) next.push(reaction);
    if (next.length > MAX_SAWN_REACTIONS) {
      setInputError(`Не больше ${MAX_SAWN_REACTIONS} реакций.`);
      return;
    }
    setDraft(next);
    setInput('');
    setInputError(null);
  };

  const save = async () => {
    if (!saved) return;
    setSaving(true);
    try {
      const result = await cncSawnSignalsApi.setReactions(draft, saved.reactionsRevision);
      onSettings?.(result);
      setSaved(result);
      setDraft(result.reactions);
      message.success(`Реакции «Распилено» сохранены: ${result.reactions.join(' ')}`);
    } catch (error) {
      if (errorCode(error) === 'CNC_SAWN_REACTIONS_CHANGED') {
        message.warning('Набор реакций изменил другой пользователь — показан текущий. Проверьте и сохраните ещё раз.');
        await load(() => false, true);
      } else {
        message.error('Не удалось сохранить реакции «Распилено».');
      }
    } finally {
      setSaving(false);
    }
  };

  const confirmSave = () => {
    if (!saved || draft.length === 0) return;
    const removed = removedSawnReactions(saved.reactions ?? ['👍'], draft);
    Modal.confirm({
      title: 'Сохранить реакции «Распилено»?',
      content: (
        <Space direction="vertical" size={4}>
          <Text>Новый набор: {draft.join(' ')}</Text>
          <Text type="secondary">
            Реакции, добавленные в набор и уже стоящие под старыми файлами, не переносят их сами — они попадут в
            «Применить накопленные…» в журнале Telegram.
          </Text>
          {removed.length > 0 && (
            <Text type="warning">
              Убираются: {removed.join(' ')}. Отметки только этими реакциями перестанут считаться «Распилено»: их
              сигналы закроются после следующего опроса. Уже перенесённые файлы останутся в «Распилено».
            </Text>
          )}
        </Space>
      ),
      okText: 'Сохранить',
      cancelText: 'Отмена',
      onOk: save,
    });
  };

  if (!canView) return null;
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      <div>
        <Text strong>Реакции «Распилено» в чате станка</Text>
        <br />
        <Text type="secondary">
          Любая из этих реакций под файлом в чате станка означает «распилено». Только обычные эмодзи Telegram,
          доступные в этом чате.
        </Text>
      </div>
      <Space wrap size={[4, 4]} aria-label="Реакции «Распилено»">
        {draft.map((reaction) => (
          <Tag
            key={reaction}
            closable={canManage && draft.length > 1}
            onClose={(event) => { event.preventDefault(); setDraft(draft.filter((value) => value !== reaction)); }}
            style={{ fontSize: 18, lineHeight: '28px', padding: '0 8px' }}
          >
            {reaction}
          </Tag>
        ))}
      </Space>
      {canManage && (
        <Space wrap>
          <Input
            value={input}
            onChange={(event) => { setInput(event.target.value); setInputError(null); }}
            onPressEnter={add}
            placeholder="Вставьте эмодзи"
            aria-label="Добавить реакцию «Распилено»"
            style={{ width: 180 }}
            maxLength={64}
          />
          <Button onClick={add} disabled={input.trim().length === 0}>Добавить</Button>
          <Button type="primary" onClick={confirmSave} disabled={!changed || draft.length === 0} loading={saving}>
            Сохранить реакции
          </Button>
          {changed && <Button onClick={() => { setDraft(saved?.reactions ?? ['👍']); setInputError(null); }}>Отменить</Button>}
        </Space>
      )}
      {inputError && <Alert type="warning" showIcon message={inputError} />}
      {loadError && <Alert type="error" showIcon message={loadError} />}
    </Space>
  );
}
