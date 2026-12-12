import React, { useEffect, useState } from 'react';
import { Button, Result, Space, Spin } from 'antd';
import { authApi } from '../../api/authApi';
import { authSession } from '../../api/authSession';
import { getTaskBoardUrl } from '../../config/runtimeConfig';
import { isTaskBoardHandoffActive, taskBoardStartUrl } from '../taskBoard/taskBoardLink';
import {
  parseHandoffParams, runTaskBoardHandoff, runTaskBoardHandoffOnce, type HandoffOutcome,
} from '../taskBoard/taskBoardHandoff';

/** `/task-board/handoff`: issues the one-time code and goes to the board, or explains why not (never auto-redirects on failure). */
export const TaskBoardHandoffPage: React.FC = () => {
  const [outcome, setOutcome] = useState<HandoffOutcome | null>(null);

  useEffect(() => {
    let cancelled = false;
    void runTaskBoardHandoffOnce(window.location.search, () => runTaskBoardHandoff({
      search: window.location.search,
      gateEnabled: isTaskBoardHandoffActive(),
      hasAccessToken: () => Boolean(authSession.getAccessToken()),
      restoreSession: async () => { await authApi.refresh(); },
      currentUserId: () => {
        const id = authSession.getUser()?.id;
        return id == null ? undefined : String(id);
      },
      issue: (input) => authApi.issueHandoffCode(input),
      boardUrl: getTaskBoardUrl(),
    })).then((result) => {
      if (cancelled) return;
      if (result.kind === 'redirect') {
        window.location.replace(result.url);
        return;
      }
      setOutcome(result);
    });
    return () => { cancelled = true; };
  }, []);

  if (!outcome) {
    return <div style={{ padding: 48, textAlign: 'center' }}><Spin tip="Вход на доску задач…" /></div>;
  }

  const boardUrl = getTaskBoardUrl();
  const params = parseHandoffParams(window.location.search);
  const openPlainBoard = <Button key="board" href={boardUrl} rel="noopener noreferrer">Открыть доску без входа</Button>;

  const view = (() => {
    switch (outcome.kind) {
      case 'signed_out':
        return { status: 'warning' as const, title: 'Войдите в ERP',
          subTitle: 'Войдите в ERP и снова нажмите «Доска задач» в меню.',
          extra: [<Button key="login" type="primary" href="/login">Войти в ERP</Button>, openPlainBoard] };
      case 'mismatch':
        return { status: 'warning' as const, title: 'В этом браузере вошёл другой пользователь ERP',
          subTitle: 'Вернитесь в свою вкладку ERP, войдите заново и снова нажмите «Доска задач».',
          extra: [openPlainBoard] };
      case 'disabled':
        return { status: 'info' as const, title: 'Вход на доску из ERP выключен',
          subTitle: 'Откройте доску и войдите на ней.', extra: [openPlainBoard] };
      case 'invalid':
        return { status: 'error' as const, title: 'Неверная ссылка перехода',
          subTitle: 'Нажмите «Доска задач» в меню ERP ещё раз.', extra: [openPlainBoard] };
      case 'failed':
      default:
        return { status: 'error' as const, title: 'Не удалось войти на доску автоматически',
          subTitle: 'Попробуйте ещё раз или откройте доску и войдите на ней.',
          extra: [
            ...(outcome.kind === 'failed' && outcome.retry && params && isTaskBoardHandoffActive()
              ? [<Button key="retry" type="primary" href={taskBoardStartUrl(boardUrl, params.expect)}>Повторить</Button>]
              : []),
            openPlainBoard,
          ] };
    }
  })();

  return (
    <div style={{ padding: 24 }}>
      <Result status={view.status} title={view.title} subTitle={view.subTitle} extra={<Space wrap>{view.extra}</Space>} />
    </div>
  );
};

export default TaskBoardHandoffPage;
