#!/usr/bin/env node
// ERP DB reader — local MCP server (stdio) over the agents' read API of the ERP.
//
// One file, no dependencies, Node.js 18+ (built-in fetch). Windows, macOS, Linux.
// The computer must be in the Tailscale network of the ERP: the API is not reachable from the internet.
//
// Environment:
//   ERP_DB_READER_KEY  (required) the agent key from «Конфигурация → Доступ → Агенты чтения БД»
//   ERP_DB_READER_URL  (required) https address of the agents' API of THIS environment (stage or prod): a key is
//                      sent only to the address set explicitly, never to a default
//
// Tools: db_me, db_tables, db_columns, db_rows, db_query. The key never goes into a tool result or a log.

const VERSION = '1.1.0';
const BASE = (process.env.ERP_DB_READER_URL || '').trim().replace(/\/+$/, '');
// https only; plain http is allowed for localhost (tests)
const BASE_OK = /^https:\/\/[^/\s]+\/\S*$/.test(`${BASE}/`) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/\S*)?$/.test(BASE);
const KEY = (process.env.ERP_DB_READER_KEY || '').trim();
const TIMEOUT_MS = 45_000;
const SCHEMA_TTL_MS = 10 * 60_000;
const MAX_TEXT = 1_000_000; // characters of one tool answer; a bigger answer is an error (never cut)

const log = (...args) => process.stderr.write(`[erp-db-reader-mcp] ${args.join(' ')}\n`);

// ---------- the ERP API ----------

// One request at a time (the gateway allows 2 per agent; parallel tool calls of a client queue up here instead of
// getting 429), and one automatic retry of a 429/503 after its Retry-After (at most 10 s).
let queue = Promise.resolve();
function api(method, path, body, options = {}) {
  const run = queue.then(() => apiWithRetry(method, path, body)).then((answer) => (options.raw ? answer.raw : answer.data));
  queue = run.catch(() => undefined);
  return run;
}

async function apiWithRetry(method, path, body) {
  try {
    return await apiOnce(method, path, body);
  } catch (error) {
    if (!(error instanceof RetryableError) || error.waitMs > 10_000) throw error;
    await new Promise((resolve) => setTimeout(resolve, error.waitMs));
    return apiOnce(method, path, body);
  }
}

async function apiOnce(method, path, body) {
  if (!BASE_OK) throw new UserError('Не задан адрес: переменная окружения ERP_DB_READER_URL — https-адрес API агентов того стенда, для которого выдан ключ.');
  if (!KEY) throw new UserError('Не задан ключ: переменная окружения ERP_DB_READER_KEY (ключ из «Конфигурация → Доступ → Агенты чтения БД»).');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  let raw;
  try {
    response = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${KEY}`, ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    // the timer covers the body too: a stalled body must not hold the queue
    raw = await response.text();
  } catch (error) {
    const reason = controller.signal.aborted ? `нет ответа за ${TIMEOUT_MS / 1000} с` : (error?.cause?.code || error?.message || 'ошибка сети');
    throw new UserError(`Шлюз ERP недоступен (${reason}). Компьютер в сети Tailscale? Адрес: ${BASE}`);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  if (!response.ok) {
    const code = data?.code ? `${data.code}: ` : '';
    const message = data?.message || raw.slice(0, 300).trim() || response.statusText;
    const retry = response.headers.get('retry-after');
    const hint = {
      401: ' Ключ неверный или отозван — выдайте новый на экране «Агенты чтения БД».',
      403: ' Доступ закрыт (вход только через Tailscale).',
      429: ` Превышен лимит — повторите через ${retry || 'несколько'} с.`,
      503: ` Временно недоступно — повторите через ${retry || '30'} с.`,
    }[response.status] || '';
    const sqlState = data?.sqlState ? ` (SQLSTATE ${data.sqlState})` : '';
    const errorText = `HTTP ${response.status} ${code}${message}${sqlState}.${hint}`;
    if (response.status === 429 || response.status === 503) {
      throw new RetryableError(errorText, Math.max(1, Number(retry) || 5) * 1000);
    }
    throw new UserError(errorText);
  }
  return { data, raw };
}

class UserError extends Error {}
class RetryableError extends UserError {
  constructor(text, waitMs) { super(text); this.waitMs = waitMs; }
}

let schemaCache = null;
let schemaLoading = null;
async function schemaRows() {
  if (schemaCache && Date.now() - schemaCache.at < SCHEMA_TTL_MS) return schemaCache.rows;
  // parallel calls share one load
  schemaLoading ??= api('GET', '/schema')
    .then((data) => { schemaCache = { at: Date.now(), rows: data.rows || [] }; return schemaCache.rows; })
    .finally(() => { schemaLoading = null; });
  return schemaLoading;
}

// ---------- tools ----------

const json = (value) => JSON.stringify(value);

const TOOLS = [
  {
    name: 'db_me',
    description: 'Проверка подключения к базе ERP: имя агента, лимиты шлюза (строк, байт, секунд, запросов в минуту/сутки).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => json(await api('GET', '/me')),
  },
  {
    name: 'db_tables',
    description: 'Список таблиц базы ERP (PostgreSQL, схема public), доступных для чтения, с числом колонок. '
      + 'Необязательный фильтр по подстроке имени таблицы или колонки.',
    inputSchema: {
      type: 'object',
      properties: { search: { type: 'string', description: 'Подстрока в имени таблицы или колонки, например "order" или "phone"' } },
      additionalProperties: false,
    },
    run: async ({ search }) => {
      const rows = await schemaRows();
      const needle = (search || '').trim().toLowerCase();
      const tables = new Map();
      for (const row of rows) {
        if (needle && !String(row.table).includes(needle) && !String(row.column).includes(needle)) continue;
        const entry = tables.get(row.table) || { columns: 0, matched: [] };
        entry.columns += 1;
        if (needle && String(row.column).includes(needle)) entry.matched.push(row.column);
        tables.set(row.table, entry);
      }
      const lines = [...tables.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([name, e]) => (needle && e.matched.length ? `${name} (${e.matched.join(', ')})` : `${name}${needle ? '' : ` — ${e.columns}`}`));
      return `${lines.length} таблиц${needle ? ` по «${needle}»` : ''}:\n${lines.join('\n')}`;
    },
  },
  {
    name: 'db_columns',
    description: 'Колонки одной или нескольких таблиц базы ERP: имя, тип, допускает ли NULL. Секретные колонки (пароли, токены) не показываются и не читаются.',
    inputSchema: {
      type: 'object',
      properties: { tables: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Имена таблиц, например ["orders", "clients"]' } },
      required: ['tables'],
      additionalProperties: false,
    },
    run: async ({ tables }) => {
      const rows = await schemaRows();
      const out = [];
      for (const name of tables.map((t) => String(t).trim().toLowerCase())) {
        const cols = rows.filter((r) => r.table === name).sort((a, b) => a.position - b.position);
        out.push(cols.length
          ? `${name}:\n${cols.map((c) => `  ${c.column} ${c.type}${c.nullable ? '' : ' NOT NULL'}`).join('\n')}`
          : `${name}: нет такой таблицы или нет доступа (см. db_tables)`);
      }
      return out.join('\n\n');
    },
  },
  {
    name: 'db_rows',
    description: 'Простая выборка из одной таблицы без SQL: колонки, условия, сортировка, лимит. '
      + 'Ответ: columns, rows, complete (false — строк больше, чем limit; бери следующую страницу через offset), replicaLagMs.',
    inputSchema: {
      type: 'object',
      properties: {
        table: { type: 'string' },
        columns: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        where: {
          type: 'array', maxItems: 50,
          items: {
            type: 'object',
            properties: {
              column: { type: 'string' },
              op: { type: 'string', enum: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'like', 'ilike', 'is_null', 'not_null'] },
              value: { description: 'Значение; для in — массив; для is_null/not_null не нужно' },
            },
            required: ['column', 'op'],
          },
        },
        order: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Колонки сортировки, "-колонка" — по убыванию' },
        limit: { type: 'integer', minimum: 1, maximum: 5000, default: 100 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
      required: ['table', 'columns'],
      additionalProperties: false,
    },
    // the answer as the gateway sent it: big integers and exact decimals stay exact (no JSON round trip)
    run: async (args) => (await api('POST', '/rows', args, { raw: true })),
  },
  {
    name: 'db_query',
    description: 'Один SELECT к базе ERP (PostgreSQL 16, только чтение) с параметрами $1, $2…: JOIN, GROUP BY, оконные функции, CTE. '
      + 'Запрещено: изменение данных, служебные функции (pg_sleep и т. п.), секретные колонки. '
      + 'Лимиты: 5000 строк, 16 МБ, 30 с. Значения подставляй только через params, не в текст SQL. '
      + 'Ответ: columns, rows, complete (false — результат обрезан), replicaLagMs.',
    inputSchema: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'Один SELECT; параметры — $1, $2…' },
        params: { type: 'array', maxItems: 50, description: 'Значения параметров по порядку (строки, числа, true/false, null)' },
        limit: { type: 'integer', minimum: 1, maximum: 5000, description: 'Сколько строк вернуть (по умолчанию все до 5000)' },
      },
      required: ['sql'],
      additionalProperties: false,
    },
    run: async ({ sql, params, limit }) => (await api('POST', '/query', { sql, params: params ?? [], ...(limit !== undefined ? { limit } : {}) }, { raw: true })),
  },
];

// ---------- MCP over stdio (JSON-RPC 2.0, one message per line) ----------

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  const { id, method, params } = message;
  const reply = (result) => { if (id !== undefined) send({ jsonrpc: '2.0', id, result }); };
  const fail = (code, text) => { if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code, message: text } }); };
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'erp-db-reader', version: VERSION },
        instructions: 'Чтение базы ERP (заказы, клиенты, платежи, производство, склад, 1С). Сначала db_tables/db_columns, '
          + 'потом db_rows или db_query. Только SELECT; значения — через params. Данные с реплики, задержка в replicaLagMs.',
      });
      return;
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return;
    case 'ping':
      reply({});
      return;
    case 'tools/list':
      reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      return;
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) { fail(-32602, `Неизвестный инструмент: ${params?.name}`); return; }
      try {
        const text = await tool.run(params?.arguments || {});
        if (text.length > MAX_TEXT) {
          // never a cut (invalid) answer: the agent narrows the request instead
          reply({ content: [{ type: 'text', text: `Ответ слишком большой для агента (${text.length} символов, предел ${MAX_TEXT}): уменьшите limit, число колонок или выберите части длинных полей (left(…, N)).` }], isError: true });
          return;
        }
        reply({ content: [{ type: 'text', text }] });
      } catch (error) {
        const text = error instanceof UserError ? error.message : `Внутренняя ошибка: ${error?.message || error}`;
        reply({ content: [{ type: 'text', text }], isError: true });
      }
      return;
    }
    default:
      if (id !== undefined) fail(-32601, `Method not found: ${method}`);
  }
}

let buffer = '';
const pending = new Set();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    const work = handle(message).catch((error) => log('handler failed:', error?.message || error));
    pending.add(work);
    work.finally(() => pending.delete(work));
  }
});
// the client closed stdin: finish the answers still running, then exit
process.stdin.on('end', () => { Promise.allSettled([...pending]).then(() => process.exit(0)); });
log(`started v${VERSION}, API ${BASE_OK ? BASE : '(ERP_DB_READER_URL is not set — no request is made)'}${KEY ? '' : ' — WARNING: ERP_DB_READER_KEY is not set'}`);
