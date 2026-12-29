import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Popconfirm, Select, Space, Typography, message } from 'antd';
import { useGetIdentity } from '@refinedev/core';
import { ApiError } from '../../api/apiError';
import { onecWriteApi, type OnecWriteCandidate } from '../../api/onecWriteApi';
import { OnecWritePanel } from '../../components/onecWrite/OnecWritePanel';
import { counterpartyName, linkedNomenclatureText, newWriteKey, onecWriteErrorMessage } from '../../components/onecWrite/onecWriteModel';

interface Props {
  filmId: number | null | undefined;
  refKey1c: string | null | undefined;
  /** An alias of another film: the canonical one carries the link. */
  isAlias: boolean;
  /** The link changed (or may have): `ref` — the link just made here; without it the page reads the link again. */
  onChanged: (ref?: string) => void;
}

/**
 * «Номенклатура 1С» of a film: linked or not, «Связать» with existing nomenclature, «Создать в 1С» (plan 1c-agent C4).
 * Its own commands, not a part of the film form. Names and codes only — the 1C key is never shown here.
 */
export const FilmNomenclatureBlock: React.FC<Props> = ({ filmId, refKey1c, isAlias, onChanged }) => {
  const { data: identity } = useGetIdentity<{ permissions?: string[] }>();
  const can = (permission: string) => (identity?.permissions ?? []).includes(permission);
  const [found, setFound] = useState<OnecWriteCandidate[]>([]);
  const [choice, setChoice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const epochRef = useRef(0);
  /** The key of a link whose answer was lost: the same choice again is the same command. */
  const keyRef = useRef<{ request: string; key: string } | null>(null);
  const linked = refKey1c ? refKey1c.toLowerCase() : null;
  const allowed = Boolean(filmId) && can('references.manage');
  /** What the film is linked to (name and code), read for the link it was asked for. */
  const [linkedItem, setLinkedItem] = useState<{ ref: string; item: { name: string; code: string | null } | null } | null>(null);
  useEffect(() => {
    if (!allowed || !filmId || !linked) return undefined;
    let current = true;
    onecWriteApi.filmLinkedNomenclature(filmId)
      .then(({ item }) => { if (current) setLinkedItem({ ref: linked, item }); })
      .catch(() => { /* the plain «Связана» stays */ });
    return () => { current = false; };
  }, [allowed, filmId, linked]);
  if (!filmId || !allowed) return null;

  const search = async (text: string) => {
    const epoch = ++epochRef.current; // only the latest search may fill the list
    if (text.trim().length < 2) { setFound([]); return; }
    try {
      const { items } = await onecWriteApi.filmNomenclature(text.trim());
      if (epoch === epochRef.current) setFound(items);
    } catch {
      if (epoch === epochRef.current) setFound([]);
    }
  };
  const link = async (ref: string) => {
    setSaving(true);
    let made: string | undefined;
    const request = `${filmId}:${linked ?? ''}:${ref}`;
    if (keyRef.current?.request !== request) keyRef.current = { request, key: newWriteKey() };
    try {
      await onecWriteApi.linkFilm(filmId, { refKey1c: ref, expectedRefKey1c: linked }, keyRef.current.key);
      keyRef.current = null;
      made = ref;
      message.success('Плёнка связана с номенклатурой 1С');
      setChoice(null);
      setFound([]);
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) keyRef.current = null; // refused: nothing was done
      message.error(onecWriteErrorMessage(error, 'film'));
    } finally {
      setSaving(false);
      onChanged(made);
    }
  };

  return (
    <Card size="small" title="Номенклатура 1С" style={{ marginTop: 12 }}>
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Text type={linked ? undefined : 'secondary'}>{linked ? linkedNomenclatureText(linkedItem?.ref === linked ? linkedItem.item : null, linked) : 'Не связана'}</Typography.Text>
        {isAlias ? <Alert type="info" showIcon message="Это дубль другой плёнки — связь с 1С хранится у основной." /> : null}
        {!linked && !isAlias ? (
          <Space wrap>
            <Select showSearch allowClear filterOption={false} style={{ minWidth: 420 }} value={choice} disabled={saving}
              placeholder="Найти номенклатуру 1С: название или код" notFoundContent="Введите название или код"
              options={found.map((item) => ({
                value: item.refKey1c, disabled: Boolean(item.linkedFilmName),
                label: `${counterpartyName(item.name, item.refKey1c)}${item.code ? ` (${item.code})` : ''}${item.linkedFilmName ? ` — у плёнки «${item.linkedFilmName}»` : ''}`,
              }))}
              onSearch={(text) => { void search(text); }} onChange={(value) => setChoice(value ?? null)} />
            <Popconfirm title="Связать плёнку с этой номенклатурой 1С?" okText="Связать" cancelText="Отмена" disabled={!choice || saving}
              onConfirm={() => { if (choice) void link(choice); }}>
              <Button type="primary" disabled={!choice || saving} loading={saving}>Связать</Button>
            </Popconfirm>
          </Space>
        ) : null}
        {!isAlias && can('onec.write.request') ? (
          <OnecWritePanel key={filmId} entityType="film" entityId={filmId} linkedRefKey1c={linked} busy={saving} canSearch
            onLinked={() => onChanged()} onLink={(ref) => { void link(ref); }} />
        ) : null}
      </Space>
    </Card>
  );
};
