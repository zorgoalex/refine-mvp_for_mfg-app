/**
 * Operator CLI that switches the MDF ledger mode. It ships in the backend image:
 *
 *   node dist/modules/mdf-ledger/cli/mdf-ledger-mode-cli.js \
 *     --to <legacy|shadow|read_only> --expect <mode> --expect-version <n> \
 *     --operator <login> --reason <text> --operation <key>
 *
 * All six options are required. The operator is an ERP user with the superadmin right; the expectation (mode and
 * version read just before, e.g. from `SELECT mode, version FROM mdf_ledger_mode`) guards against a stale request;
 * the operation key makes a repeated run harmless. Output: one JSON line {result: changed|noop|replayed, mode, version}.
 * Exit codes: 0 done, 2 refusal (bad arguments, operator, expectation, key reuse; nothing was written), 1 unexpected error.
 */
import { Pool } from 'pg';
import { AuditService } from '../../../common/audit/audit.service';
import type { TransactionClient } from '../../../database/database.types';
import {
  MdfLedgerModeSwitch,
  ModeSwitchRefusal,
  validateModeSwitchRequest,
  type ModeSwitchDatabase,
  type ModeSwitchRequest,
} from '../application/mdf-ledger-mode-switch';

export const USAGE =
  'usage: mdf-ledger-mode-cli --to <legacy|shadow|read_only> --expect <mode> --expect-version <n> --operator <login> --reason <text> --operation <key>';

const OPTIONS: Readonly<Record<string, keyof RawArguments>> = {
  '--to': 'to',
  '--expect': 'expect',
  '--expect-version': 'expectVersion',
  '--operator': 'operator',
  '--reason': 'reason',
  '--operation': 'operation',
};

interface RawArguments {
  to?: string;
  expect?: string;
  expectVersion?: string;
  operator?: string;
  reason?: string;
  operation?: string;
}

/** Strict parsing: `--name value` or `--name=value`; unknown, repeated or missing options are refused. */
export function parseModeCliArgs(argv: readonly string[]): ModeSwitchRequest {
  const raw: RawArguments = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    const name = token.startsWith('--') && eq > 0 ? token.slice(0, eq) : token;
    const key = OPTIONS[name];
    if (!key) throw new ModeSwitchRefusal('INVALID_ARGUMENTS', `unknown argument ${name.slice(0, 40)}`);
    if (raw[key] !== undefined) throw new ModeSwitchRefusal('INVALID_ARGUMENTS', `${name} is given twice`);
    let value: string | undefined;
    if (name !== token) value = token.slice(eq + 1);
    else {
      value = argv[i + 1];
      i += 1;
    }
    if (value === undefined || (name === token && value in OPTIONS)) throw new ModeSwitchRefusal('INVALID_ARGUMENTS', `${name} needs a value`);
    raw[key] = value;
  }
  for (const [name, key] of Object.entries(OPTIONS)) {
    if (raw[key] === undefined) throw new ModeSwitchRefusal('INVALID_ARGUMENTS', `${name} is required`);
  }
  return validateModeSwitchRequest(raw);
}

export function poolModeSwitchDatabase(pool: Pool): ModeSwitchDatabase {
  return {
    async transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const tx = {
          raw: client,
          query: (text: string, params: readonly unknown[] = []) => client.query(text, [...params]),
        } as unknown as TransactionClient;
        const result = await handler(tx);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => { broken = true; });
        throw error;
      } finally {
        client.release(broken);
      }
    },
  };
}

export async function runMdfLedgerModeCli(argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  let request: ModeSwitchRequest;
  try {
    request = parseModeCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}\n`);
    return 2;
  }
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    process.stderr.write('DATABASE_URL is not set\n');
    return 2;
  }
  // Same connection settings as DatabaseService: SSL by DATABASE_SSL, bounded connect and query times (agy r5-5).
  const ssl = ['1', 'true', 'yes', 'on'].includes((env.DATABASE_SSL ?? '').trim().toLowerCase()) ? { rejectUnauthorized: false } : undefined;
  const pool = new Pool({ connectionString: databaseUrl, max: 2, ssl, connectionTimeoutMillis: 10_000, query_timeout: 30_000,
    statement_timeout: 30_000 });
  pool.on('error', () => undefined);
  try {
    const result = await new MdfLedgerModeSwitch(poolModeSwitchDatabase(pool), new AuditService()).execute(request);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ModeSwitchRefusal) {
      process.stderr.write(`REFUSED ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`ERROR: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  void runMdfLedgerModeCli(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
