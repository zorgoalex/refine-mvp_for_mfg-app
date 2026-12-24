# ERP

Внутренняя ERP для управления заказами, производством, оплатами, материалами,
импортом, раскроем и интеграциями. Frontend построен на React, Vite, Refine и
Ant Design; command API — на NestJS; read/report/reference слой — Hasura.

## Рабочие ветки

- Stage-интеграция и stage-deploy: `feat/backend-erp-stage1`.
- Рабочая и deploy-ветка production: `main`.
- `feat/backend-erp-prevprod` выведена из эксплуатации и не используется для
  production deploy.
- Канонический тестовый контур: frontend `https://app-test.example.com`,
  backend `https://backend-test.example.com`.

## Документация

- [CAD: редактор фрезеровок](docs/feature-guides.md#cad-редактор-фрезеровок)

### Общие руководства

- [Обзор проекта, возможности, стек и структура](docs/project-overview.md)
- [Конфигурация, feature flags, авторизация и аудит](docs/configuration-and-auth.md)
- [Функциональные разделы ERP](docs/feature-guides.md)
- [Установка, разработка и тестирование](docs/development-and-testing.md)
- [Деплой и эксплуатация](docs/deployment-and-operations.md)
- [Полный VPS runbook](ops/README.md)

## Специализированные документы

- [МДФ: граница команд, закреплённые правила и хранилище движка](docs/mdf-engine-foundation.md)
- [Контракт JSON snapshot заказов](docs/order-json-snapshot-v1.md)
- [Frontend runtime config](docs/frontend-runtime-config-readiness.md)
- [Runtime config canary](docs/runtime-config-canary-readiness.md)
- [UI variant: архитектура и rollout](docs/ui-redesign/ui-variant-architecture.md)
- [Users cutover](docs/users-cutover-readiness.md)
- [Order export cutover](docs/order-export-cutover-readiness.md)
- [VLM cutover](docs/vlm-cutover-readiness.md)
- [Deadline status-transition rules](docs/deadline-status-transition-rules-runbook.md)
- [Канал уведомлений Telegram: настройка бота и эксплуатация](../spec_erp/plans/telegram-notification-channel.md)
- [WhatsApp-рассылки: несколько рассылок, расписание, переключение и откат](backend/docs/whatsapp-broadcasts.md)
- [Прежняя ежедневная рассылка заказов WhatsApp (до рассылок)](backend/docs/whatsapp-daily-digest.md)
