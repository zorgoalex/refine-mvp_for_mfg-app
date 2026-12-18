# ERP DB reader — MCP-сервер для Claude Desktop и Codex

Один файл `erp-db-reader-mcp.mjs`, без зависимостей. Работает на Windows, macOS и Linux. Даёт агенту инструменты
чтения базы ERP:

| Инструмент | Что делает |
|---|---|
| `db_me` | проверка подключения, лимиты |
| `db_tables` | список таблиц (с поиском по имени таблицы/колонки) |
| `db_columns` | колонки нужных таблиц |
| `db_rows` | простая выборка из одной таблицы без SQL |
| `db_query` | один SELECT с параметрами `$1, $2…` |

Только чтение; пароли, токены и прочие секреты недоступны; каждый запрос пишется в журнал ERP.

## Что нужно

1. **Node.js 18 или новее** — https://nodejs.org (LTS). Проверка: `node --version`.
2. **Компьютер в сети Tailscale** ERP (шлюз из интернета не виден).
3. **Ключ агента** — «Конфигурация → Доступ → Агенты чтения БД → Выдать ключ» (показывается один раз).

Положите `erp-db-reader-mcp.mjs` в постоянную папку, например:

- Windows: `C:\Users\<вы>\erp-db-reader-mcp\erp-db-reader-mcp.mjs`
- macOS: `/Users/<вы>/erp-db-reader-mcp/erp-db-reader-mcp.mjs`

Проверка из терминала (должно напечатать `started v1.1.0…` и ждать ввода; выйти — Ctrl+C):

```
node <путь>/erp-db-reader-mcp.mjs
```

## Claude Desktop

Claude → Settings → Developer → **Edit Config**. Откроется `claude_desktop_config.json`
(Windows: `%APPDATA%\Claude\claude_desktop_config.json`, macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`).
Добавьте (если в файле уже есть `mcpServers` — только блок `erp-db-reader` внутрь него):

Windows:

```json
{
  "mcpServers": {
    "erp-db-reader": {
      "command": "node",
      "args": ["C:\\Users\\<вы>\\erp-db-reader-mcp\\erp-db-reader-mcp.mjs"],
      "env": {
        "ERP_DB_READER_URL": "https://<адрес-шлюза-stage>/api/integration/db-reader/v1",
        "ERP_DB_READER_KEY": "<ключ агента>"
      }
    }
  }
}
```

macOS:

```json
{
  "mcpServers": {
    "erp-db-reader": {
      "command": "node",
      "args": ["/Users/<вы>/erp-db-reader-mcp/erp-db-reader-mcp.mjs"],
      "env": {
        "ERP_DB_READER_URL": "https://<адрес-шлюза-stage>/api/integration/db-reader/v1",
        "ERP_DB_READER_KEY": "<ключ агента>"
      }
    }
  }
}
```

Полностью закройте Claude Desktop (Windows — и из трея; macOS — Cmd+Q) и откройте снова. В чате: «проверь
подключение к базе ERP» — агент вызовет `db_me`.

Если сервер не стартует: вместо `"node"` укажите полный путь — Windows `"C:\\Program Files\\nodejs\\node.exe"`,
macOS `"/usr/local/bin/node"` или `"/opt/homebrew/bin/node"` (узнать: `where node` / `which node`).
Логи: Settings → Developer → erp-db-reader.

## Codex (CLI и приложение)

Файл настроек: Windows `%USERPROFILE%\.codex\config.toml`, macOS `~/.codex/config.toml`. Добавьте:

Windows:

```toml
[mcp_servers.erp-db-reader]
command = "node"
args = ['C:\Users\<вы>\erp-db-reader-mcp\erp-db-reader-mcp.mjs']
env = { ERP_DB_READER_URL = "https://<адрес-шлюза-stage>/api/integration/db-reader/v1", ERP_DB_READER_KEY = "<ключ агента>" }
```

macOS:

```toml
[mcp_servers.erp-db-reader]
command = "node"
args = ["/Users/<вы>/erp-db-reader-mcp/erp-db-reader-mcp.mjs"]
env = { ERP_DB_READER_URL = "https://<адрес-шлюза-stage>/api/integration/db-reader/v1", ERP_DB_READER_KEY = "<ключ агента>" }
```

(В TOML путь Windows — в одинарных кавычках, тогда `\` писать как есть.) Перезапустите Codex; в сессии команда
`/mcp` покажет `erp-db-reader` и его инструменты.

## Адрес стенда

`ERP_DB_READER_URL` обязателен: сервер отправляет ключ только на явно указанный адрес. В примерах выше — stage
(`https://<адрес-шлюза-stage>/api/integration/db-reader/v1`; сам адрес выдаёт владелец ERP вместе с ключом,
в репозитории его нет); для прода — адрес прод-шлюза из гайда выкатки,
ключ прода — с экрана «Агенты чтения БД» прода. Ключ stage на проде не работает и наоборот.

## Безопасность

- Ключ хранится только в файле настроек вашего клиента — не вставляйте его в чат.
- Потеряли/засветили ключ — отзовите его на экране «Агенты чтения БД» и выдайте новый.
- Сервер выполняет запросы по одному (ограничение шлюза — 2 одновременных на агента) и один раз сам повторяет
  запрос после ответа «занято» (429/503).
