import React, { useState, useSyncExternalStore } from 'react';
import { Alert, Button, Card, Input, Space, Spin, Typography } from 'antd';
import { backendApiPath } from '../../api/apiRoutes';
import { authSession } from '../../api/authSession';
import { ApiError, httpClient } from '../../api/httpClient';
import { can } from '../../utils/permissions';

export function CorelConnection() {
  const user = useSyncExternalStore(authSession.subscribe, authSession.getUser, authSession.getUser);
  if (!user) return <Spin />;
  if (!can('orders.view', user) || !can('orders.export', user)) {
    return <Alert type="warning" message="Для подключения CorelDRAW нужны права просмотра и экспорта заказов." />;
  }
  return <Confirmation key={authSession.getSessionGeneration()} username={user.username} expect={String(user.id)} />;
}

function Confirmation({ username, expect }: { username: string; expect: string }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const valid = /^[0-9A-F]{10}$/.test(code);

  async function approve() {
    if (!valid || busy || String(authSession.getUser()?.id) !== expect) return;
    setBusy(true);
    setError('');
    try {
      await httpClient.post(backendApiPath('/corel/approve'), { code, expect }, { skipAuthRefresh: true });
      setDone(true);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 401) setError('Обновите страницу, войдите в ERP и запросите новый код.');
      else if (status === 403) setError('Проверьте доступ сотрудника к CorelDRAW и права на заказы.');
      else if (status === 409) setError('Код недействителен. Запросите новый код в CorelDRAW.');
      else if (status === 429) setError('Слишком много попыток. Повторите через минуту.');
      else setError('Подключение недоступно. Проверьте права и запросите новый код.');
    } finally {
      setBusy(false);
      setCode('');
    }
  }

  return (
    <Card title="Подключение CorelDRAW" style={{ maxWidth: 520, margin: '32px auto' }}>
      {done ? <Alert type="success" showIcon message="Доступ подтверждён"
        description="Вернитесь в CorelDRAW и нажмите OK. После работы закройте форму заказов." /> :
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Text>Вы вошли как <strong>{username}</strong>. На 30 минут CorelDRAW получит
            доступ к составу заказов, которые вы можете просматривать и экспортировать.</Typography.Text>
          <Alert type="warning" showIcon message="Введите код только из своего окна CorelDRAW."
            description="Если код прислал другой человек, закройте страницу. Подтверждение даст ему доступ к заказам." />
          <label htmlFor="corel-code">Код из 10 символов</label>
          <Input id="corel-code" autoComplete="off" disabled={busy} value={code}
            onChange={event => setCode(event.target.value.trim().toUpperCase())} maxLength={10} />
          {error && <Alert type="error" message={error} />}
          <Button type="primary" loading={busy} disabled={!valid} onClick={approve}>Разрешить доступ</Button>
        </Space>}
    </Card>
  );
}
