import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./erp-db-reader-mcp.mjs', import.meta.url));

/** Runs the MCP server with the given env and stdin messages; resolves with the JSON answers by id. */
function runMcp(env: Record<string, string>, messages: unknown[]): Promise<Map<number, any>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', () => {
      const answers = new Map<number, any>();
      for (const line of out.split('\n').filter(Boolean)) { const m = JSON.parse(line); answers.set(m.id, m); }
      resolve(answers);
    });
    child.stdin.end(messages.map((m) => JSON.stringify(m)).join('\n') + '\n');
  });
}

const call = (id: number, name: string, args: unknown = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const text = (answer: any) => answer.result.content[0].text as string;

let server: Server | null = null;
let hits = 0;
function serve(handler: (url: string, res: import('node:http').ServerResponse) => void): Promise<string> {
  hits = 0;
  server = createServer((req, res) => { hits += 1; handler(req.url ?? '', res); });
  return new Promise((resolve) => server!.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1`)));
}
afterEach(() => new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); server = null; }));

describe('erp-db-reader-mcp', () => {
  it('without ERP_DB_READER_URL no request is made and the key goes nowhere', async () => {
    const url = await serve((_u, res) => res.end('{}'));
    const answers = await runMcp({ ERP_DB_READER_KEY: 'k'.repeat(43) }, [call(1, 'db_me')]);
    expect(answers.get(1).result.isError).toBe(true);
    expect(text(answers.get(1))).toMatch(/ERP_DB_READER_URL/);
    expect(hits).toBe(0);
    expect(url).toContain('127.0.0.1');
  });

  it('a query answer is passed through as sent: integers beyond 2^53 stay exact', async () => {
    const body = '{"columns":[{"name":"n","type":"int8"}],"rows":[{"n":9007199254740993}],"rowCount":1,"complete":true,"replicaLagMs":0}';
    const url = await serve((_u, res) => { res.setHeader('Content-Type', 'application/json'); res.end(body); });
    const answers = await runMcp({ ERP_DB_READER_URL: url, ERP_DB_READER_KEY: 'k'.repeat(43) }, [call(1, 'db_query', { sql: 'SELECT 1' })]);
    expect(text(answers.get(1))).toBe(body);
  });

  it('a plain-text 503 is reported and retried once, not a crash', async () => {
    const url = await serve((_u, res) => { res.statusCode = 503; res.setHeader('Retry-After', '1'); res.end('Service Unavailable'); });
    const answers = await runMcp({ ERP_DB_READER_URL: url, ERP_DB_READER_KEY: 'k'.repeat(43) }, [call(1, 'db_me')]);
    expect(answers.get(1).result.isError).toBe(true);
    expect(text(answers.get(1))).toMatch(/HTTP 503 Service Unavailable/);
    expect(hits).toBe(2);
  });

  it('an answer bigger than the limit is an error, never a cut', async () => {
    const big = JSON.stringify({ columns: [{ name: 'p', type: 'text' }], rows: [{ p: 'x'.repeat(1_100_000) }], rowCount: 1, complete: true, replicaLagMs: 0 });
    const url = await serve((_u, res) => { res.setHeader('Content-Type', 'application/json'); res.end(big); });
    const answers = await runMcp({ ERP_DB_READER_URL: url, ERP_DB_READER_KEY: 'k'.repeat(43) }, [call(1, 'db_query', { sql: 'SELECT 1' })]);
    expect(answers.get(1).result.isError).toBe(true);
    expect(text(answers.get(1))).toMatch(/слишком большой/);
  });
});
