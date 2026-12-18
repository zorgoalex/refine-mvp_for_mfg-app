import { CadCutters } from '../CadCutters';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Checkbox, Modal } from 'antd';
import { levelLabel } from '@shared/cad-bindings';
import type { BindingTarget, SheetBindingCommand, SheetProject } from '@shared/cad-sheets';
import type { CadVariant } from '@shared/cad-workspace';
import type { CadCatalog } from '@shared/cad-api';
import { cadApi } from '../../../api/cadApi';
import type { DrawingRow } from './orderDrawings';

export default function BindingDialog({
  row,
  project,
  catalog,
  variant,
  close,
  done,
}: {
  row: DrawingRow;
  project: SheetProject;
  catalog?: CadCatalog;
  variant?: CadVariant;
  close: () => void;
  done: (n: number) => void;
}) {
  const order = project.source.orders[0];
  const d = order.details.find((d) => d.id === row.detail.id)!;
  const start = row.start ?? (row.drawing?.ordinal || 1);
  const [level, setLevel] = useState<BindingTarget['level']>(variant || row.drawing?.ordinal ? 'instance' : 'position');
  const [copy, setCopy] = useState(start);
  const [pick, choose] = useState('');
  const [impact, show] = useState<number>();
  const [confirmed, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const pending = useRef(false);
  const attempts = useRef(new Map<string, string>());
  const target: BindingTarget = {
    orderId: order.id,
    detailId: d.id,
    sourceHash: project.bindingHash!,
    level,
    ordinal: level === 'instance' ? copy : 0,
  };
  const shared = level !== 'instance' && level !== 'position';
  const layers =
    d.bindings?.filter(
      (b) =>
        b.recipe &&
        (b.ordinal === 0 || (variant ? b.ordinal >= start && b.ordinal < start + row.quantity : b.ordinal === copy))
    ) ?? [];
  const current = layers.find((b) => b.level === level);
  const recipes = catalog?.recipes.filter((r) => !r.configuration_errors.length) ?? [];
  const recipe = pick !== '' && pick !== 'reset' ? recipes.find((r) => r.snapshot_hash === pick) : undefined;
  useEffect(() => {
    if (!shared) return;
    let cancelled = false;
    void cadApi.bindingImpact(target).then(
      (r) => {
        if (!cancelled) show(r.total);
      },
      () => {
        if (!cancelled) fail('Не удалось проверить область действия. Обновите данные.');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [level]);
  const valid =
    Number.isInteger(copy) &&
    copy >= 1 &&
    copy <= d.n &&
    (!shared || (confirmed && impact !== undefined)) &&
    (variant ? !!row.group?.recipe : !!recipe || (pick === 'reset' && !!current));
  function change() {
    confirm(false);
    show(undefined);
    choose('');
    fail('');
  }
  async function submit() {
    if (!valid || pending.current) return;
    const choice: SheetBindingCommand['choice'] =
      variant && row.group
        ? { kind: 'variant', variantId: variant.id, revision: variant.version, groupId: row.group.id }
        : recipe
        ? { kind: 'catalog', code: recipe.code, version: recipe.version, snapshot: recipe.snapshot_hash }
        : { kind: 'reset' };
    const command = { ...target, choice };
    const body = JSON.stringify(command);
    const key = attempts.current.get(body) ?? crypto.randomUUID();
    attempts.current.set(body, key);
    pending.current = true;
    wait(true);
    fail('');
    try {
      const response = await cadApi.assignBinding(command, key);
      close();
      done(response.count);
    } catch (e) {
      const status = (e as { status?: number }).status;
      fail(
        status === 409
          ? 'Назначения или состав изменились. Обновите данные.'
          : status === 403 || status === 404
          ? 'Доступ к назначению закрыт.'
          : status === 422
          ? 'Проверьте параметры шаблона и экземпляры.'
          : 'Нет подтверждения записи. Повторите попытку с теми же параметрами.'
      );
    } finally {
      pending.current = false;
      wait(false);
    }
  }
  return (
    <Modal
      open
      width={550}
      title="Назначение для раскроя"
      onCancel={() => {
        if (!busy) close();
      }}
      maskClosable={false}
      onOk={() => void submit()}
      okText={pick === 'reset' ? 'Сбросить уровень' : 'Назначить'}
      okButtonProps={{ disabled: !valid }}
      confirmLoading={busy}
      cancelText="Отмена"
    >
      <fieldset disabled={busy} className="cad-bind">
        <strong>
          № {order.name} · поз. {d.pos} · {d.milling} · {d.n} шт.
        </strong>
        <span>
          {d.material} · {d.t} мм · кромка {d.edge || '—'} · {d.w} × {d.h} мм
        </span>
        {layers.map((b) => (
          <div key={b.level + ':' + b.ordinal}>
            {levelLabel[b.level]}
            {b.ordinal ? ' № ' + b.ordinal : ''}
            {variant && b.ordinal ? ' · будет заменено' : ''} · {b.title} · {b.recipe?.version}
          </div>
        ))}
        {variant ? (
          <strong>
            {variant.name} · версия {variant.version} · перенос параметров группы на экземпляры {start}–
            {start + row.quantity - 1}
          </strong>
        ) : (
          <>
            <label>
              Уровень{' '}
              <select
                value={level}
                onChange={(e) => {
                  change();
                  setCopy(start);
                  setLevel(e.target.value as BindingTarget['level']);
                }}
              >
                <option value="position">Позиция целиком</option>
                <option value="instance">Отдельный экземпляр</option>
                {project.bindingAccess?.shared && (
                  <>
                    <option value="size">Правило по материалу, кромке и размеру</option>
                    <option value="material">Правило по материалу и кромке</option>
                    <option value="base">База для всей фрезеровки</option>
                  </>
                )}
              </select>
            </label>
            {level === 'instance' && (
              <label>
                Экземпляр{' '}
                <input
                  type="number"
                  min={1}
                  max={d.n}
                  value={copy || ''}
                  onChange={(e) => {
                    change();
                    setCopy(+e.target.value);
                  }}
                />{' '}
                из {d.n}
              </label>
            )}
            <label>
              Шаблон и версия{' '}
              <select
                value={pick}
                onChange={(e) => {
                  confirm(false);
                  fail('');
                  choose(e.target.value);
                }}
              >
                <option value="">{catalog ? 'Выберите версию со стандартными параметрами' : 'Каталог недоступен'}</option>
                {current && <option value="reset">Сбросить назначение этого уровня</option>}
                {recipes.map((r) => (
                  <option key={r.snapshot_hash} value={r.snapshot_hash}>
                    {r.display_name} · {r.version}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <CadCutters recipe={recipe} expanded />
        {shared && (
          <Checkbox disabled={busy || impact === undefined} checked={confirmed} onChange={(e) => confirm(e.target.checked)}>
            Применить во всех заказах для «{d.milling}»
            {level !== 'base' && ' · ' + d.material + ' · ' + d.t + ' мм · кромка ' + (d.edge || '—')}
            {level === 'size' && ' · ' + d.w + ' × ' + d.h + ' мм'}. Всего подходящих позиций, включая перекрытые более
            высоким уровнем — {impact ?? '…'}. Правило действует и для будущих совпадений.
          </Checkbox>
        )}
        <small>
          Приоритет от высшего к низшему — экземпляр, позиция, архив, размер, материал, база, соответствие ERP. Сброс
          открывает следующий уровень. Назначение не утверждает УП.
        </small>
        {error && <Alert type="error" message={error} />}
      </fieldset>
    </Modal>
  );
}
