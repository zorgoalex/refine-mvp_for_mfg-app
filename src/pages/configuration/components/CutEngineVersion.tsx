import { ReloadOutlined } from '@ant-design/icons';
import { isFreecutVersion } from '@shared/freecut-version';
import { Button, Typography, theme } from 'antd';
import { useEffect, useState } from 'react';
import { cutConfigApi } from '../../../api/cutConfigApi';

type VersionState =
  | { status: 'loading' | 'unavailable' }
  | { status: 'ready'; release: string; build?: string };

export function CutEngineVersion() {
  const { token } = theme.useToken();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<VersionState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Bound a stalled connection to ERP independently of the shorter FreeCut timeout.
    const timeout = window.setTimeout(() => {
      controller.abort();
      setState({ status: 'unavailable' });
    }, 6000);
    void cutConfigApi.getEngineVersion(signal).then(({ version }) => {
      if (signal.aborted) return;
      if (!isFreecutVersion(version)) {
        setState({ status: 'unavailable' });
        return;
      }
      const [release, build] = version.split('+');
      setState({ status: 'ready', release, build });
    }).catch(() => {
      if (!signal.aborted) setState({ status: 'unavailable' });
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt]);

  return (
    <section
      className="cut-engine-version"
      data-testid="cut-engine-version"
      aria-label="Движок раскроя"
      style={{ background: token.colorFillQuaternary, borderRadius: token.borderRadiusLG }}
    >
      <div>
        <div className="cut-engine-version__summary" role="status">
          <Typography.Text>Движок раскроя</Typography.Text>
          {state.status === 'ready' && (
            <>
              <Typography.Text strong>FreeCut {state.release}</Typography.Text>
              <Typography.Text type="secondary">
                {state.build ? `Сборка ${state.build}` : 'Сборка не указана'}
              </Typography.Text>
            </>
          )}
          {state.status === 'loading' && <Typography.Text type="secondary">Проверяем версию…</Typography.Text>}
          {state.status === 'unavailable' && <Typography.Text type="warning">Версию узнать не удалось</Typography.Text>}
        </div>
        <Typography.Text type="secondary" className="cut-engine-version__hint">
          Версия для новых расчётов. Сохранённые карты автоматически не пересчитываются.
        </Typography.Text>
      </div>
      <Button
        icon={<ReloadOutlined />}
        loading={state.status === 'loading'}
        onClick={() => {
          setState({ status: 'loading' });
          setAttempt((value) => value + 1);
        }}
      >
        {state.status === 'unavailable' ? 'Повторить' : 'Проверить версию'}
      </Button>
    </section>
  );
}
