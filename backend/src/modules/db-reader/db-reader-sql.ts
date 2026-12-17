// The SQL an external agent may send (plan v4.1 §§6.3, 14.3, 17.13). Defence in depth: the real boundary is the
// replica role (column grants of the reviewed registry, no write privilege, a read-only standby); this check keeps
// the agent inside plain SELECTs over tables, built-in operators and an explicit list of built-in functions, so that
// nothing can execute other code, touch sessions or locks, or read the system catalogue beyond self-description.
import { createHash } from 'node:crypto';
import { loadModule, parse, parseSync } from 'libpg-query';

export const SQL_MAX_LENGTH = 16 * 1024;
export const SQL_MAX_PARAMS = 50;
export const SQL_MAX_PARAM_LENGTH = 1024;
export const SQL_NORMALIZED_MAX_LENGTH = 4096;

export type SqlRejectReason =
  | 'too_long' | 'too_many_params' | 'param_invalid' | 'syntax' | 'not_one_statement' | 'not_select'
  | 'into' | 'locking' | 'function_not_allowed' | 'relation_not_allowed' | 'operator_not_allowed'
  | 'construct_not_allowed';

export class DbReaderSqlRejectedError extends Error {
  constructor(readonly reason: SqlRejectReason, readonly detail: string | null = null) {
    super(`SQL rejected: ${reason}`);
  }
}

/** Russian messages for the agent (no SQL text or values echoed back). */
export const SQL_REJECT_MESSAGES: Record<SqlRejectReason, string> = {
  too_long: 'Запрос длиннее 16 КБ',
  too_many_params: 'Параметров больше 50',
  param_invalid: 'Параметр должен быть строкой до 1 КБ, числом, логическим значением или null; целые больше 2^53 — строкой',
  syntax: 'Синтаксическая ошибка SQL',
  not_one_statement: 'Допускается ровно один оператор',
  not_select: 'Допускается только SELECT',
  into: 'SELECT … INTO не допускается',
  locking: 'FOR UPDATE / FOR SHARE не допускаются',
  function_not_allowed: 'Функция не входит в список разрешённых',
  relation_not_allowed: 'Таблица или представление недоступны',
  operator_not_allowed: 'Оператор с явной схемой не из pg_catalog не допускается',
  construct_not_allowed: 'Конструкция SQL не допускается',
};

/**
 * Built-in functions an agent may call — by name, resolved in pg_catalog (an explicit schema must be pg_catalog).
 * Everything else is refused, so a new or user-defined function never becomes callable by itself. Names that
 * extensions in public overload (citext: replace, regexp_*, split_part, strpos, translate, min/max) resolve to
 * those extensions' plain wrappers only for their own types.
 */
export const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set([
  // strings
  'lower', 'upper', 'initcap', 'length', 'char_length', 'character_length', 'octet_length', 'bit_length',
  'btrim', 'ltrim', 'rtrim', 'substr', 'substring', 'position', 'strpos', 'replace', 'translate', 'split_part',
  'concat', 'concat_ws', 'left', 'right', 'lpad', 'rpad', 'reverse', 'repeat', 'overlay', 'starts_with',
  'regexp_replace', 'regexp_match', 'regexp_matches', 'regexp_like', 'regexp_count', 'regexp_instr',
  'regexp_substr', 'regexp_split_to_array', 'regexp_split_to_table', 'similar_to_escape', 'format', 'md5',
  'to_hex', 'chr', 'ascii', 'quote_literal', 'quote_ident', 'string_to_array', 'array_to_string', 'normalize',
  // numbers
  'abs', 'ceil', 'ceiling', 'floor', 'round', 'trunc', 'mod', 'div', 'power', 'pow', 'sqrt', 'cbrt', 'exp', 'ln',
  'log', 'log10', 'sign', 'width_bucket', 'greatest', 'least', 'to_number', 'num_nonnulls', 'num_nulls', 'gcd',
  'lcm', 'scale', 'trim_scale',
  // dates and times
  'now', 'clock_timestamp', 'statement_timestamp', 'transaction_timestamp', 'date_trunc', 'date_part', 'extract',
  'date_bin', 'age', 'to_char', 'to_date', 'to_timestamp', 'make_date', 'make_time', 'make_timestamp',
  'make_timestamptz', 'make_interval', 'justify_days', 'justify_hours', 'justify_interval', 'isfinite', 'timezone',
  'overlaps',
  // json / jsonb
  'to_json', 'to_jsonb', 'row_to_json', 'array_to_json', 'json_build_object', 'jsonb_build_object',
  'json_build_array', 'jsonb_build_array', 'json_object', 'jsonb_object', 'json_agg', 'jsonb_agg',
  'json_object_agg', 'jsonb_object_agg', 'json_array_elements', 'jsonb_array_elements', 'json_array_elements_text',
  'jsonb_array_elements_text', 'json_each', 'jsonb_each', 'json_each_text', 'jsonb_each_text',
  'json_extract_path', 'jsonb_extract_path', 'json_extract_path_text', 'jsonb_extract_path_text',
  'json_typeof', 'jsonb_typeof', 'json_array_length', 'jsonb_array_length', 'json_object_keys',
  'jsonb_object_keys', 'jsonb_pretty', 'jsonb_strip_nulls', 'json_strip_nulls', 'jsonb_set', 'jsonb_insert',
  // arrays
  'array_agg', 'array_length', 'array_position', 'array_positions', 'array_remove', 'array_replace', 'array_cat',
  'array_append', 'array_prepend', 'array_lower', 'array_upper', 'array_ndims', 'array_dims', 'cardinality',
  'unnest', 'generate_series', 'generate_subscripts',
  // aggregates and windows
  'count', 'sum', 'avg', 'min', 'max', 'bool_and', 'bool_or', 'every', 'string_agg', 'stddev', 'stddev_pop',
  'stddev_samp', 'variance', 'var_pop', 'var_samp', 'corr', 'covar_pop', 'covar_samp', 'percentile_cont',
  'percentile_disc', 'mode', 'row_number', 'rank', 'dense_rank', 'percent_rank', 'cume_dist', 'ntile', 'lag',
  'lead', 'first_value', 'last_value', 'nth_value',
  // conditionals and self-description
  'coalesce', 'nullif', 'obj_description', 'col_description', 'format_type',
]);

/** Catalogue relations allowed for self-description (no sessions, locks, statistics or function sources). */
const ALLOWED_INFORMATION_SCHEMA = new Set(['columns', 'tables', 'key_column_usage', 'table_constraints']);
const ALLOWED_PG_CATALOG = new Set([
  'pg_class', 'pg_attribute', 'pg_namespace', 'pg_constraint', 'pg_description', 'pg_index', 'pg_type',
]);

/** Expression and statement nodes that may run foreign code, generate XML or are not part of a plain query. */
const FORBIDDEN_NODES = new Set(['XmlExpr', 'XmlSerialize', 'RangeTableSample', 'RangeTableFunc', 'CurrentOfExpr']);

let loaded: Promise<void> | null = null;
const ensureParser = () => (loaded ??= loadModule());

export interface ValidatedSql {
  /** The text that will run: the one statement as written, without a trailing `;` or text after it. */
  sql: string;
  /** Literals replaced by $n, comments removed, whitespace collapsed; ≤ 4 KB; null if it cannot be built. */
  normalized: string | null;
  /** SHA-256 (hex) of `normalized` — groups queries in the journal; null when `normalized` is null. */
  fingerprint: string | null;
}

/** Checks the parameters an agent sent: strings ≤ 1 KB, numbers, booleans, null. */
export function validateParams(params: unknown): unknown[] {
  if (params === undefined || params === null) return [];
  if (!Array.isArray(params)) throw new DbReaderSqlRejectedError('param_invalid');
  if (params.length > SQL_MAX_PARAMS) throw new DbReaderSqlRejectedError('too_many_params');
  for (const value of params) {
    const ok = value === null
      || typeof value === 'boolean'
      // an integer beyond 2^53 was already rounded by JSON parsing: exact big integers travel as strings
      || (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
      || (typeof value === 'string' && Buffer.byteLength(value) <= SQL_MAX_PARAM_LENGTH);
    if (!ok) throw new DbReaderSqlRejectedError('param_invalid');
  }
  return params;
}

/** Parses with the PostgreSQL 16 parser and checks the whole tree. Fails closed: anything unexpected is refused. */
export async function validateAgentSql(sql: string): Promise<ValidatedSql> {
  if (typeof sql !== 'string' || sql.trim().length === 0) throw new DbReaderSqlRejectedError('syntax');
  if (Buffer.byteLength(sql) > SQL_MAX_LENGTH) throw new DbReaderSqlRejectedError('too_long');
  await ensureParser();
  let tree: { stmts?: Array<{ stmt?: Record<string, unknown> }> };
  try {
    tree = await parse(sql);
  } catch {
    throw new DbReaderSqlRejectedError('syntax');
  }
  const stmts = tree.stmts ?? [];
  if (stmts.length !== 1 || !stmts[0].stmt) throw new DbReaderSqlRejectedError('not_one_statement');
  const root = stmts[0].stmt;
  if (Object.keys(root).length !== 1 || !('SelectStmt' in root)) throw new DbReaderSqlRejectedError('not_select');
  const found: Found = { constants: [], params: [] };
  walk(root, found);
  const normalized = verifiedNormalized(sql, found);
  // The statement itself, without a trailing semicolon or anything after it (locations are UTF-8 byte offsets).
  const bytes = Buffer.from(sql, 'utf8');
  const meta = stmts[0] as { stmt_location?: number; stmt_len?: number };
  const from = meta.stmt_location ?? 0;
  const statement = (meta.stmt_len ? bytes.subarray(from, from + meta.stmt_len) : bytes.subarray(from)).toString('utf8');
  return {
    sql: statement,
    normalized,
    fingerprint: normalized === null ? null : createHash('sha256').update(normalized).digest('hex'),
  };
}

interface Found {
  /** UTF-8 byte offsets of literal constants. */
  constants: number[];
  /** Numbers of the agent's own parameters ($n) — from the tree, never from the text. */
  params: number[];
}

function walk(node: unknown, found: Found): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, found);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    // set-operation branches (larg/rarg) are bare SelectStmt bodies: their clauses are checked by key
    if (key === 'intoClause' && value) throw new DbReaderSqlRejectedError('into');
    if (key === 'lockingClause' && Array.isArray(value) && value.length > 0) throw new DbReaderSqlRejectedError('locking');
    if (/^[A-Z]/.test(key)) checkNode(key, value as Record<string, unknown>, found);
    walk(value, found);
  }
}

const names = (list: unknown): string[] =>
  (Array.isArray(list) ? list : []).map((item) => (item as { String?: { sval?: string } })?.String?.sval ?? '');

function checkNode(type: string, node: Record<string, unknown>, found: Found): void {
  if (type.endsWith('Stmt') && type !== 'SelectStmt') throw new DbReaderSqlRejectedError('not_select', type);
  if (FORBIDDEN_NODES.has(type)) throw new DbReaderSqlRejectedError('construct_not_allowed', type);
  switch (type) {
    case 'SelectStmt':
      if (node.intoClause) throw new DbReaderSqlRejectedError('into');
      if (Array.isArray(node.lockingClause) && node.lockingClause.length > 0) throw new DbReaderSqlRejectedError('locking');
      return;
    case 'FuncCall': {
      const parts = names(node.funcname).map((part) => part.toLowerCase());
      const name = parts[parts.length - 1];
      const schema = parts.length > 1 ? parts[parts.length - 2] : null;
      if (parts.length > 2 || (schema !== null && schema !== 'pg_catalog') || !ALLOWED_FUNCTIONS.has(name)) {
        throw new DbReaderSqlRejectedError('function_not_allowed', parts.join('.'));
      }
      return;
    }
    case 'A_Expr':
    case 'SortBy':
    case 'SubLink': {
      // OPERATOR(schema.op) in an expression, ORDER BY … USING, x op ANY (…): only built-in schemas
      const parts = names(type === 'A_Expr' ? node.name : type === 'SortBy' ? node.useOp : node.operName);
      if (parts.length > 1 && parts[0].toLowerCase() !== 'pg_catalog') throw new DbReaderSqlRejectedError('operator_not_allowed');
      return;
    }
    case 'RangeVar': {
      const schema = typeof node.schemaname === 'string' ? node.schemaname.toLowerCase() : null;
      const relname = String(node.relname ?? '').toLowerCase();
      if (typeof node.catalogname === 'string') throw new DbReaderSqlRejectedError('relation_not_allowed');
      if (schema === null || schema === 'public') {
        // pg_catalog is searched first: an unqualified pg_* name is a catalogue relation
        if (relname.startsWith('pg_') && !ALLOWED_PG_CATALOG.has(relname)) throw new DbReaderSqlRejectedError('relation_not_allowed');
        return;
      }
      if (schema === 'information_schema' && ALLOWED_INFORMATION_SCHEMA.has(relname)) return;
      if (schema === 'pg_catalog' && ALLOWED_PG_CATALOG.has(relname)) return;
      throw new DbReaderSqlRejectedError('relation_not_allowed');
    }
    case 'A_Indirection': {
      // (expr).name may call any one-argument function by attribute notation (no FuncCall node): field selection
      // by name is refused; array subscripts (A_Indices) and .* stay allowed
      const items = Array.isArray(node.indirection) ? node.indirection : [];
      if (items.some((item) => item && typeof item === 'object' && 'String' in (item as object))) {
        throw new DbReaderSqlRejectedError('construct_not_allowed', 'A_Indirection');
      }
      return;
    }
    case 'A_Const':
      // every literal value, booleans included (NULL is not a value)
      if (typeof node.location === 'number' && !node.isnull) found.constants.push(node.location);
      return;
    case 'ParamRef':
      if (typeof node.number === 'number') found.params.push(node.number);
      return;
    case 'ColumnRef': {
      // name.name.name may be read as a function call by attribute notation on some paths: at most alias.column
      // (or schema.table.* / alias.*) — qualify tables by an alias instead
      const fields = Array.isArray(node.fields) ? node.fields : [];
      const last = fields[fields.length - 1] as Record<string, unknown> | undefined;
      if (fields.length > 3 || (fields.length === 3 && !(last && 'A_Star' in last))) {
        throw new DbReaderSqlRejectedError('construct_not_allowed', 'ColumnRef');
      }
      return;
    }
    default:
  }
}

/**
 * The journal text, with a last line of defence: the same replacement made with empty string literals ('' — valid
 * wherever a typed literal like date '…' needs a string) must parse into a tree whose every constant is that empty
 * string; any other constant means a value the span logic missed → NULL. Then cut to 4 KB of UTF-8 on a character
 * boundary.
 */
function verifiedNormalized(sql: string, found: Found): string | null {
  const normalized = normalizeSql(sql, found.constants, found.params);
  const probe = normalizeSql(sql, found.constants, found.params, true);
  if (normalized === null || probe === null) return null;
  try {
    const tree = parseSync(probe) as { stmts?: Array<{ stmt?: unknown }> };
    if (!onlyEmptyConstants(tree.stmts ?? [])) return null;
  } catch {
    return null;
  }
  const bytes = Buffer.from(normalized, 'utf8');
  if (bytes.length <= SQL_NORMALIZED_MAX_LENGTH) return normalized;
  const marker = '…';
  let cut = SQL_NORMALIZED_MAX_LENGTH - Buffer.byteLength(marker);
  while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut -= 1; // not inside a multi-byte character
  return `${bytes.subarray(0, cut).toString('utf8')}${marker}`;
}

function onlyEmptyConstants(node: unknown): boolean {
  if (Array.isArray(node)) return node.every(onlyEmptyConstants);
  if (!node || typeof node !== 'object') return true;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'A_Const') {
      const constant = value as Record<string, unknown>;
      if (constant.isnull) continue;
      const sval = (constant.sval as { sval?: string } | undefined)?.sval;
      if (!('sval' in constant) || (sval ?? '') !== '') return false;
      continue;
    }
    if (!onlyEmptyConstants(value)) return false;
  }
  return true;
}

/** The extent of a literal token starting at `start`, or -1 if it is not one the normalizer understands. */
function literalEnd(sql: string, start: number): number {
  let i = start;
  const prefix = /^(U&|[eEbBxXnN])(?=')/.exec(sql.slice(i, i + 3));
  const escapes = prefix ? /^[eE]$/.test(prefix[1]) : false;
  if (prefix) i += prefix[1].length;
  if (sql[i] === "'") {
    i += 1;
    while (i < sql.length) {
      if (escapes && sql[i] === '\\') { i += 2; continue; }
      if (sql[i] === "'") {
        if (sql[i + 1] === "'") { i += 2; continue; }
        return i + 1;
      }
      i += 1;
    }
    return -1;
  }
  const dollar = /^\$([A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i));
  if (dollar) {
    const close = sql.indexOf(dollar[0], i + dollar[0].length);
    return close === -1 ? -1 : close + dollar[0].length;
  }
  const number = /^(0[xXoObB][0-9a-fA-F_]+|[0-9][0-9_]*(\.[0-9_]*)?([eE][+-]?[0-9_]+)?|\.[0-9][0-9_]*([eE][+-]?[0-9_]+)?)/.exec(sql.slice(i));
  if (number) return i + number[0].length;
  // true/false, and a bare word the parser reports as a constant (the field of EXTRACT(year FROM …))
  const word = /^[A-Za-z_][A-Za-z_0-9]*/.exec(sql.slice(i));
  return word ? i + word[0].length : -1;
}

/**
 * Literals -> $n (numbered after the highest parameter), comments removed, whitespace collapsed, at most 4 KB. The
 * parser's locations are UTF-8 byte offsets: spans are found on a one-char-per-byte view (quotes, digits and `$` are
 * single bytes in UTF-8 and never occur inside a multi-byte character) and cut from the bytes.
 */
export function normalizeSql(sql: string, constantLocations: number[], paramNumbers: number[] = [], probe = false): string | null {
  const bytes = Buffer.from(sql, 'utf8');
  const view = bytes.toString('latin1');
  let next = (paramNumbers.length ? Math.max(...paramNumbers) : 0) + 1;
  const spans = [...new Set(constantLocations)].sort((x, y) => x - y).map((start) => ({ start, end: literalEnd(view, start) }));
  if (spans.some((span) => span.end === -1)) return null;
  const parts: Buffer[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    // probe: an empty string literal in place of each value (parseable where a typed literal needs a string)
    parts.push(bytes.subarray(at, span.start), Buffer.from(probe ? "''" : `$${next}`));
    next += 1;
    at = span.end;
  }
  parts.push(bytes.subarray(at));
  const out = Buffer.concat(parts).toString('utf8');
  // comments (quoted identifiers kept as they are; literals are already gone)
  let clean = '';
  for (let i = 0; i < out.length; i += 1) {
    if (out[i] === '"') {
      const close = out.indexOf('"', i + 1);
      if (close === -1) return null;
      clean += out.slice(i, close + 1);
      i = close;
    } else if (out.startsWith('--', i)) {
      // the PostgreSQL lexer ends a line comment at CR or LF
      let end = i + 2;
      while (end < out.length && out[end] !== '\n' && out[end] !== '\r') end += 1;
      i = end;
      clean += ' ';
    } else if (out.startsWith('/*', i)) {
      // PostgreSQL block comments nest
      let depth = 1;
      let j = i + 2;
      while (j < out.length && depth > 0) {
        if (out.startsWith('/*', j)) { depth += 1; j += 2; } else if (out.startsWith('*/', j)) { depth -= 1; j += 2; } else { j += 1; }
      }
      if (depth > 0) return null;
      i = j - 1;
      clean += ' ';
    } else {
      clean += out[i];
    }
  }
  // Fail closed: a quote left outside quoted identifiers means a literal part was not replaced (e.g. the
  // continuation of a string split over lines, which the parser reports as one constant) — write nothing.
  if (!probe && (clean.includes("'") || /\$[A-Za-z_0-9]*\$/.test(clean))) return null;
  return clean.replace(/\s+/g, ' ').trim();
}
