import React from "react";
import { Form, Input, Button, Card, Typography, Alert } from "antd";
import { UserOutlined, LockOutlined, LoginOutlined } from "@ant-design/icons";
import { useLogin } from "@refinedev/core";
import { featureFlags } from "../../config/featureFlags";
import { SSO_LOGOUT_WARNING_KEY } from "../../authProvider";
import { resolvePostLoginTarget } from "./postLoginTarget";
import { corelReturnTarget } from "../corel/launch";
import { useWorkosSso } from "./useWorkosSso";
import { useOptionalUiVariant } from "../../ui-variant/UiVariantProvider";
import { consumeSessionExpiredNotice } from "../../components/AuthSessionExpiryBridge";

const LoginWorkbench = React.lazy(() => import("./LoginWorkbench"));

const { Title, Text } = Typography;

/** One-shot: read and clear the SSO-logout warning left by authProvider. */
function consumeSsoLogoutWarning(): boolean {
  try {
    const raised = sessionStorage.getItem(SSO_LOGOUT_WARNING_KEY) === "1";
    sessionStorage.removeItem(SSO_LOGOUT_WARNING_KEY);
    return raised;
  } catch {
    return false;
  }
}

/**
 * Кастомная страница входа в систему
 * Использует username вместо email для аутентификации
 */
export const LoginPage: React.FC = () => {
  const isWorkbench = useOptionalUiVariant()?.variant === "workbench";
  const postLoginTarget = React.useRef("/");
  const [loginError, setLoginError] = React.useState<string | null>(null);
  const { mutate: login, isLoading } = useLogin<{
    username: string;
    password: string;
  }>({
    // Override Refine's SPA redirect. The selected shell is immutable for one
    // document, so successful login must start a new document before any
    // authenticated route can paint.
    mutationOptions: {
      onSuccess: (result) => {
        if (result.success) {
          window.location.assign(corelReturnTarget(postLoginTarget.current));
          return;
        }
        setLoginError(result.error?.message ?? "Не удалось войти в систему");
      },
      onError: (error) => {
        setLoginError(error.message || "Не удалось войти в систему");
      },
    },
  });
  const [ssoLogoutWarning] = React.useState(consumeSsoLogoutWarning);
  const [sessionExpired] = React.useState(() => consumeSessionExpiredNotice());
  const invitationLinked =
    new URLSearchParams(window.location.search).get("sso") === "invitation-linked";

  const onFinish = (values: { username: string; password: string }) => {
    postLoginTarget.current = resolvePostLoginTarget(
      window.location.search,
      window.location.origin,
    );
    setLoginError(null);
    login(values);
  };

  if (isWorkbench) {
    return (
      <React.Suspense fallback={null}>
        <LoginWorkbench
          onFinish={onFinish}
          isLoading={isLoading}
          loginError={loginError}
          ssoLogoutWarning={ssoLogoutWarning}
          sessionExpired={sessionExpired}
          invitationLinked={invitationLinked}
        />
      </React.Suspense>
    );
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "100vh",
        background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
      }}
    >
      <Card
        style={{
          width: 400,
          boxShadow: "0 20px 60px rgba(0, 0, 0, 0.3)",
          borderRadius: 8,
        }}
      >
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <Title level={2} style={{ margin: 0, fontSize: 28, fontWeight: 600 }}>
            ERP Zhihaz
          </Title>
          <Text type="secondary" style={{ fontSize: 14 }}>
            Система управления производством
          </Text>
        </div>

        {sessionExpired && !loginError && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message="Сессия истекла"
            description="Войдите снова — открытые вкладки сохранятся."
          />
        )}
        {ssoLogoutWarning && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="Сессия SSO-провайдера может быть ещё активна"
            description="Не удалось завершить сессию провайдера входа. На общем компьютере завершите её вручную (выход из аккаунта провайдера)."
          />
        )}
        {invitationLinked && (
          <Alert
            type="success"
            showIcon
            style={{ marginBottom: 16 }}
            message="SSO-вход привязан"
            description="Теперь можно войти через SSO выбранной внешней учётной записью."
          />
        )}
        {loginError && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message={loginError}
          />
        )}

        <Form
          name="login"
          onFinish={onFinish}
          layout="vertical"
          requiredMark={false}
          size="large"
        >
          <Form.Item
            name="username"
            rules={[
              {
                required: true,
                message: "Пожалуйста, введите имя пользователя",
              },
            ]}
          >
            <Input
              id="username"
              prefix={<UserOutlined style={{ color: "#bfbfbf" }} />}
              placeholder="Имя пользователя"
              autoComplete="username"
            />
          </Form.Item>

          <Form.Item
            name="password"
            rules={[
              {
                required: true,
                message: "Пожалуйста, введите пароль",
              },
            ]}
          >
            <Input.Password
              id="password"
              prefix={<LockOutlined style={{ color: "#bfbfbf" }} />}
              placeholder="Пароль"
              autoComplete="current-password"
            />
          </Form.Item>

          <Form.Item>
            <Button
              type="primary"
              htmlType="submit"
              block
              loading={isLoading}
              style={{ height: 40 }}
            >
              Войти
            </Button>
          </Form.Item>
        </Form>

        {featureFlags.workosAuth && <WorkosSsoButton />}
      </Card>
    </div>
  );
};

/** Вход через hosted SSO (WorkOS AuthKit); виден только за флагом workosAuth. */
const WorkosSsoButton: React.FC = () => {
  const { redirecting, error, startSso } = useWorkosSso();

  return (
    <div style={{ marginTop: 8 }}>
      <Button
        block
        icon={<LoginOutlined />}
        loading={redirecting}
        onClick={startSso}
        style={{ height: 40 }}
      >
        Войти через SSO
      </Button>
      {error && (
        <Text type="danger" style={{ display: "block", marginTop: 8, textAlign: "center" }}>
          {error}
        </Text>
      )}
    </div>
  );
};
