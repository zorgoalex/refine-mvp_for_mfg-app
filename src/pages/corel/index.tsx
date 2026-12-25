import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { clearLaunch, currentLaunch, launchExpired } from './launch';
import { Alert, Button, Card, Checkbox, Input, Space, Spin, Typography } from 'antd';
import { backendApiPath } from '../../api/apiRoutes';
import { authSession } from '../../api/authSession';
import { ApiError, httpClient } from '../../api/httpClient';
import { can } from '../../utils/permissions';

export function CorelConnection() {
  const user = useSyncExternalStore(authSession.subscribe, authSession.getUser, authSession.getUser);
  useEffect(() => { if (user) clearLaunch(); }, [user]);
  if (!user) return <Spin />;
  if (typeof window !== 'undefined' && window.self !== window.top) {
    return <Alert type="warning" message="Откройте подключение из своего окна CorelDRAW." />;
  }
  if (!can('orders.view', user) || !can('orders.export', user)) {
    return <Alert type="warning" message="Для подключения CorelDRAW нужны права просмотра и экспорта заказов." />;
  }
  return <Confirmation key={authSession.getSessionGeneration()} username={user.username} expect={String(user.id)} />;
}

function Confirmation({ username, expect }: { username: string; expect: string }) {
  const [request] = useState(() => currentLaunch() ?? (launchExpired() ? 'expired' as const : undefined));
  if (request === 'expired') return <ExpiredLaunch />;
  if (request) return <ShiftConfirmation request={request} username={username} expect={expect} />;
  return <ManualConfirmation username={username} expect={expect} />;
}

// A stalled response cannot tell us whether ERP committed the decision.
// Bound both the transport and the UI, even if the transport ignores abort.
function useDecision() {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  return async (body: { code: string; expect: string; shift?: boolean; cancel?: boolean }, until: number) => {
    const remaining = until - Date.now();
    if (remaining <= 0) throw new Error('Decision expired');
    const controller = new AbortController();
    active.current = controller;
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('Decision interrupted')), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const response = await Promise.race([
        httpClient.post<{ approved: boolean }>(backendApiPath('/auth/corel/approve'), body,
          { skipAuthRefresh: true, signal: controller.signal }),
        aborted,
      ]);
      if (Date.now() >= until || response?.approved !== !body.cancel) throw new Error('Unknown decision');
    } finally {
      clearTimeout(timer);
      if (active.current === controller) active.current = null;
    }
  };
}

function ExpiredLaunch() {
  return <Alert type="warning" message="Запрос устарел. Повторите подключение в CorelDRAW." />;
}

function retryTime(header?: string) {
  const now = Date.now();
  if (header && /^\d+$/.test(header)) return now + Number(header) * 1000;
  const date = header ? Date.parse(header) : NaN;
  return Number.isFinite(date) ? Math.max(now, date) : now + 60000;
}

function UnknownResult() {
  return <Alert type="error" message="Результат подключения неизвестен"
    description="Доступ мог быть выдан. Закройте форму макроса через «Выйти» или завершите CorelDRAW и выйдите из ERP в браузере." />;
}

function ShiftConfirmation({ request, username, expect }: {
  request: { code: string; until: number }; username: string; expect: string;
}) {
  const send = useDecision();
  const [status, setStatus] = useState<'ready' | 'busy' | 'approved' | 'cancelled' | 'expired' | 'denied' | 'failed' | 'retryCancel' | 'retryingCancel'>('ready');
  const submitted = useRef(false);
  const [retryAt, setRetryAt] = useState(0);
  useEffect(() => {
    if (!retryAt || retryAt >= request.until) return;
    const timer = setTimeout(() => setRetryAt(0), Math.max(0, retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [retryAt, request]);
  const generation = useRef(authSession.getSessionGeneration());
  useLayoutEffect(clearLaunch, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!submitted.current) setStatus(previous => previous === 'ready' ? 'expired' : 'failed');
    }, Math.max(0, request.until - Date.now()));
    return () => clearTimeout(timer);
  }, [request]);

  async function decide(cancel: boolean) {
    if (submitted.current || retryAt > Date.now() || (status !== 'ready' && !(cancel && status === 'retryCancel'))) return;
    if (Date.now() >= request.until || generation.current !== authSession.getSessionGeneration() ||
        String(authSession.getUser()?.id) !== expect) {
      setStatus(status === 'ready' ? 'expired' : 'failed');
      return;
    }
    submitted.current = true;
    setStatus(status === 'retryCancel' ? 'retryingCancel' : 'busy');
    try {
      const body = { code: request.code, expect, ...(cancel ? { cancel: true } : { shift: true }) };
      await send(body, request.until);
      setStatus(cancel ? 'cancelled' : 'approved');
    } catch (e) {
      if (!cancel && e instanceof ApiError && e.status === 403) {
        setStatus('denied');
        return;
      }
      const limited = e instanceof ApiError && e.status === 429;
      const transient = !(e instanceof ApiError) || e.status >= 500 || e.status === 0 || limited;
      if (cancel && transient && Date.now() < request.until) {
        submitted.current = false;
        if (limited) setRetryAt(retryTime(e.retryAfter));
        setStatus('retryCancel');
      } else setStatus('failed');
    }
  }

  return (
    <Card title="Подключение CorelDRAW" style={{ maxWidth: 480, margin: '32px auto' }}>
      {(status === 'ready' || status === 'busy') && (
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text>Вы вошли как <strong>{username}</strong>. Разрешить CorelDRAW читать ваши заказы
            на время смены, до 24 часов?</Typography.Text>
          <Alert type="warning" showIcon message="Сверьте код со своим окном CorelDRAW"
            description="Если код отличается или ссылку прислал другой человек, нажмите «Отмена»." />
          <div style={{ fontSize: 28, textAlign: 'center', fontFamily: 'monospace', letterSpacing: 2 }}>
            {request.code.slice(0, 5)} {request.code.slice(5)}
          </div>
          <Space>
            <Button type="primary" disabled={status === 'busy'} onClick={() => decide(false)}>Подключить</Button>
            <Button disabled={status === 'busy'} onClick={() => decide(true)}>Отмена</Button>
          </Space>
          <Typography.Text type="secondary">Перед передачей компьютера выйдите из макроса и ERP.</Typography.Text>
        </Space>
      )}
      {status === 'approved' && <Alert type="success" showIcon message="Доступ подтверждён"
        description="Вернитесь в CorelDRAW. Если заказы не появились и время запроса истекло, повторите подключение. Перед передачей компьютера выйдите из макроса и ERP." />}
      {status === 'cancelled' && <Alert type="info" message="Подключение отменено" />}
      {(status === 'retryCancel' || status === 'retryingCancel') && <Alert type="warning" message="Не удалось подтвердить отмену"
        description="Доступ мог быть выдан. Перед передачей компьютера выйдите из макроса и ERP."
        action={<Button loading={status === 'retryingCancel'} disabled={status === 'retryingCancel' || retryAt > 0}
          onClick={() => decide(true)}>{retryAt ? 'Подождите перед повтором' : 'Повторить отмену'}</Button>} />}
      {status === 'expired' && <ExpiredLaunch />}
      {status === 'denied' && <Alert type="error" showIcon message="ERP отклонила подключение CorelDRAW"
        description="Попросите администратора проверить ваш доступ к CorelDRAW и права на просмотр и экспорт заказов." />}
      {status === 'failed' && <UnknownResult />}
    </Card>
  );
}

function ManualConfirmation({ username, expect }: { username: string; expect: string }) {
  const send = useDecision();
  const submitted = useRef(false);
  const [unknown, setUnknown] = useState(false);
  const [code, setCode] = useState('');
  const [shift, setShift] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const valid = /^[0-9A-F]{10}$/.test(code);

  async function approve() {
    if (!valid || submitted.current || String(authSession.getUser()?.id) !== expect) return;
    submitted.current = true;
    setBusy(true);
    setError('');
    try {
      await send({ code, expect, ...(shift && { shift }) }, Date.now() + 120000);
      setDone(true);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 401) setError('Обновите страницу, войдите в ERP и запросите новый код.');
      else if (status === 403) setError('Проверьте доступ сотрудника к CorelDRAW и права на заказы.');
      else if (status === 409) setError('Код недействителен. Запросите новый код в CorelDRAW.');
      else if (status === 422) setError(shift
        ? 'Сервер отклонил запрос. Проверьте сотрудника и попробуйте подключение на 30 минут.'
        : 'Сервер отклонил запрос. Проверьте сотрудника и код.');
      else if (status === 429) setError('Слишком много попыток. Повторите через минуту.');
      else {
        setUnknown(true);
        return;
      }
      submitted.current = false;
    } finally {
      setBusy(false);
      setCode('');
    }
  }

  return (
    <Card title="Подключение CorelDRAW" style={{ maxWidth: 520, margin: '32px auto' }}>
      {unknown ? <UnknownResult /> : done ? <Alert type="success" showIcon message="Доступ подтверждён"
        description={<>Вернитесь в CorelDRAW и нажмите OK. Доступ до {shift ? '24 часов' : '30 минут'}.
          Между заказами оставляйте форму открытой или нажимайте «Свернуть», если кнопка есть.
          Перед передачей компьютера выйдите из макроса и ERP.</>} /> :
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text>Вы вошли как <strong>{username}</strong>. CorelDRAW получит
            доступ к составу заказов, которые вы можете просматривать и экспортировать.</Typography.Text>
          <Alert type="warning" showIcon message="Введите код только из своего окна CorelDRAW."
            description="Если код прислал другой человек, закройте страницу. Подтверждение даст ему доступ к заказам." />
          <label htmlFor="corel-code">Вставьте код из CorelDRAW (10 символов)</label>
          <Input id="corel-code" autoComplete="off" disabled={busy} value={code}
            onChange={event => setCode(event.target.value.trim().toUpperCase())} maxLength={10} />
          <Checkbox checked={shift} disabled={busy} onChange={event => setShift(event.target.checked)}>
            На смену (до 24 часов)
          </Checkbox>
          <Typography.Text type="secondary">Закрытие формы или выход из ERP завершит доступ.
            На общем компьютере перед передачей смены нажмите «Выйти» в макросе и выйдите из ERP.</Typography.Text>
          {error && <Alert type="error" message={error} />}
          <Button type="primary" loading={busy} disabled={!valid} onClick={approve}>
            {shift ? 'Разрешить на смену' : 'Разрешить на 30 минут'}
          </Button>
        </Space>}
    </Card>
  );
}
