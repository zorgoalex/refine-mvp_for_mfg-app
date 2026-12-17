import { createHash } from 'node:crypto';
import type { AuditService } from '../../../common/audit/audit.service';
import { redactLogFields } from '../../../common/logging/redaction';
import type { TransactionClient } from '../../../database/database.types';

/**
 * Operator command that switches the MDF ledger mode (accepted plan R2.8 + R3.10). Runs from the CLI
 * (`cli/mdf-ledger-mode-cli.ts`); there is no HTTP route. Stage 3 allows the targets legacy, shadow and read_only:
 * `active` is refused here and, independently, by the mode trigger of migration 315.
 *
 * One READ COMMITTED transaction, `lock_timeout` 5 s, in this order:
 *   1. advisory transaction lock for mode switching (two switches never interleave);
 *   2. the operator: an active ERP user found by login with the `system.superadmin` right (the literal membership
 *      check PermissionsService uses for superadmin-only commands);
 *   3. operation idempotency: an audit row `mdf.ledger_mode.changed` with request_id = operation —
 *      identical arguments → `replayed` (nothing is written), other arguments → OPERATION_KEY_REUSED;
 *   4. `mdf_ledger_mode FOR UPDATE`: mode/version differ from the expectation → EXPECTATION_MISMATCH;
 *   5. target equals the current mode → `noop` (nothing is written);
 *   6. UPDATE + audit row + outbox event in the same transaction.
 */

export const MDF_LEDGER_MODE_CHANGED_EVENT = 'mdf.ledger_mode.changed';
export const SWITCH_TARGETS = ['legacy', 'shadow', 'read_only'] as const;
export const ALL_MODES = ['legacy', 'shadow', 'active', 'read_only'] as const;
export type SwitchTarget = (typeof SWITCH_TARGETS)[number];
export type LedgerModeName = (typeof ALL_MODES)[number];

export const REASON_MAX_LENGTH = 500;
const OPERATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SUPERADMIN_PERMISSION = 'system.superadmin';

export interface ModeSwitchRequest {
  to: SwitchTarget;
  expect: LedgerModeName;
  expectVersion: number;
  operator: string;
  reason: string;
  operation: string;
}

export interface ModeSwitchResult {
  result: 'changed' | 'noop' | 'replayed';
  mode: LedgerModeName;
  version: number;
}

export type ModeSwitchRefusalCode =
  | 'INVALID_ARGUMENTS'
  | 'OPERATOR_NOT_ALLOWED'
  | 'OPERATION_KEY_REUSED'
  | 'EXPECTATION_MISMATCH'
  | 'MODE_ROW_MISSING'
  | 'TRANSITION_REFUSED'
  | 'LOCK_TIMEOUT';

/** A refusal: the command was understood and deliberately not executed (CLI exit code 2). Nothing was written. */
export class ModeSwitchRefusal extends Error {
  constructor(
    readonly code: ModeSwitchRefusalCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = 'ModeSwitchRefusal';
  }
}

export interface ModeSwitchDatabase {
  transaction<T>(handler: (tx: TransactionClient) => Promise<T>): Promise<T>;
}

/** Validation of raw (string) arguments; throws ModeSwitchRefusal INVALID_ARGUMENTS. */
export function validateModeSwitchRequest(raw: {
  to?: unknown; expect?: unknown; expectVersion?: unknown; operator?: unknown; reason?: unknown; operation?: unknown;
}): ModeSwitchRequest {
  const invalid = (message: string) => new ModeSwitchRefusal('INVALID_ARGUMENTS', message);
  const to = raw.to;
  if (typeof to !== 'string' || !(SWITCH_TARGETS as readonly string[]).includes(to)) {
    throw invalid(`--to must be one of ${SWITCH_TARGETS.join('|')}`);
  }
  const expect = raw.expect;
  if (typeof expect !== 'string' || !(ALL_MODES as readonly string[]).includes(expect)) {
    throw invalid(`--expect must be one of ${ALL_MODES.join('|')}`);
  }
  const versionText = typeof raw.expectVersion === 'number' ? String(raw.expectVersion) : raw.expectVersion;
  if (typeof versionText !== 'string' || !/^[1-9][0-9]{0,14}$/.test(versionText)) {
    throw invalid('--expect-version must be a positive integer');
  }
  const operator = raw.operator;
  if (typeof operator !== 'string' || operator.trim() === '' || operator.length > 200 || /[\r\n]/.test(operator)) {
    throw invalid('--operator must be a login (1-200 characters, no line breaks)');
  }
  const reason = raw.reason;
  if (typeof reason !== 'string' || reason.trim() === '' || [...reason].length > REASON_MAX_LENGTH
    || /[\r\n\u2028\u2029\u0085]/.test(reason)) {
    throw invalid(`--reason must be 1-${REASON_MAX_LENGTH} characters without line breaks`);
  }
  const operation = raw.operation;
  if (typeof operation !== 'string' || !OPERATION_PATTERN.test(operation)) {
    throw invalid('--operation must be a key of 1-128 characters: letters, digits, . _ : -');
  }
  return {
    to: to as SwitchTarget,
    expect: expect as LedgerModeName,
    expectVersion: Number(versionText),
    operator,
    reason,
    operation,
  };
}

interface ModeRow {
  mode: string;
  version: string | number;
}

interface OperatorRow {
  user_id: string | number;
  username: string;
}

interface OperatorSnapshot {
  userId: string;
  username: string;
  isActive: boolean;
  roleCode: string;
  permissions: string[];
}

/** The arguments an audit row records; replay compares them to the new request (both through the audit redaction). */
function recordedArguments(request: ModeSwitchRequest): Record<string, unknown> {
  return redactLogFields({
    to: request.to, expect: request.expect, expectVersion: request.expectVersion,
    operator: request.operator, reason: request.reason,
  }) as Record<string, unknown>;
}

/** A digest of the original (unredacted) arguments: replay compares it, so arguments that differ only inside a redacted
 * fragment are still different (codex r5-6). The digest reveals nothing of the text. */
function argumentsDigest(request: ModeSwitchRequest): string {
  return createHash('sha256').update(JSON.stringify([request.to, request.expect, request.expectVersion, request.operator, request.reason]))
    .digest('hex');
}

function sameArguments(recorded: Record<string, unknown> | null, request: ModeSwitchRequest): boolean {
  if (!recorded) return false;
  if (typeof recorded.argumentsDigest === 'string') return recorded.argumentsDigest === argumentsDigest(request);
  const wanted = recordedArguments(request);
  return Object.keys(wanted).every((key) => recorded[key] === wanted[key]);
}

function asRefusal(error: unknown): ModeSwitchRefusal | null {
  if (error instanceof ModeSwitchRefusal) return error;
  const pg = error as { code?: string; message?: string } | null;
  if (pg?.code === '55P03') return new ModeSwitchRefusal('LOCK_TIMEOUT', 'the ledger mode is busy (lock_timeout 5s); retry');
  if (pg?.code === '55000' && /^MDF_LEDGER_[A-Z_]+/.test(pg.message ?? '')) {
    return new ModeSwitchRefusal('TRANSITION_REFUSED', (pg.message ?? '').split('\n')[0]);
  }
  return null;
}

export class MdfLedgerModeSwitch {
  constructor(
    private readonly database: ModeSwitchDatabase,
    private readonly audit: AuditService,
  ) {}

  async execute(input: ModeSwitchRequest): Promise<ModeSwitchResult> {
    const request = validateModeSwitchRequest(input); // the command validates for itself: it is not only the CLI's
    try {
      return await this.database.transaction((tx) => this.run(tx, request));
    } catch (error) {
      throw asRefusal(error) ?? error;
    }
  }

  private async run(tx: TransactionClient, request: ModeSwitchRequest): Promise<ModeSwitchResult> {
    await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await tx.query(`SET LOCAL lock_timeout = '5s'`);
    // 1. one mode switch at a time
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('mdf_ledger_mode_switch', 0))`);

    // 2. the operator (read under the lock: a right taken away meanwhile is seen)
    const operator = await this.loadOperator(tx, request.operator);

    // 3. operation idempotency
    const previous = (await tx.query<{ after_json: Record<string, unknown> | null; metadata_json: Record<string, unknown> | null }>(
      `SELECT after_json, metadata_json FROM audit_log
        WHERE event = $1 AND request_id = $2
        ORDER BY created_at, audit_id LIMIT 1`,
      [MDF_LEDGER_MODE_CHANGED_EVENT, request.operation],
    )).rows[0];
    if (previous) {
      if (!sameArguments(previous.metadata_json, request)) {
        throw new ModeSwitchRefusal('OPERATION_KEY_REUSED', 'the operation key was used with other arguments', {
          operation: request.operation,
        });
      }
      const after = previous.after_json ?? {};
      return { result: 'replayed', mode: after.mode as LedgerModeName, version: Number(after.version) };
    }

    // 4. the current mode, under the row lock (writers of the ledger hold FOR SHARE on this row)
    const current = (await tx.query<ModeRow>(
      'SELECT mode, version FROM mdf_ledger_mode WHERE singleton FOR UPDATE',
    )).rows[0];
    if (!current) throw new ModeSwitchRefusal('MODE_ROW_MISSING', 'mdf_ledger_mode has no row');
    const currentVersion = Number(current.version);
    if (current.mode !== request.expect || currentVersion !== request.expectVersion) {
      throw new ModeSwitchRefusal(
        'EXPECTATION_MISMATCH',
        `expected ${request.expect} v${request.expectVersion}, actual ${current.mode} v${currentVersion}`,
        { actualMode: current.mode, actualVersion: currentVersion },
      );
    }

    // 5. already there: nothing to write
    if (current.mode === request.to) {
      return { result: 'noop', mode: current.mode as LedgerModeName, version: currentVersion };
    }

    // 6. the change, its audit and its outbox event commit together
    const updated = (await tx.query<ModeRow>(
      'UPDATE mdf_ledger_mode SET mode = $1, changed_by = $2 WHERE singleton RETURNING mode, version',
      [request.to, operator.userId],
    )).rows[0];
    const newVersion = Number(updated.version);
    const before = { mode: current.mode, version: currentVersion };
    const after = { mode: updated.mode, version: newVersion };
    await this.audit.record(tx, {
      event: MDF_LEDGER_MODE_CHANGED_EVENT,
      entityType: 'mdf_ledger_mode',
      entityId: 'singleton',
      actorUserId: operator.userId,
      actorUsername: operator.username,
      actorRole: operator.roleCode,
      requestId: request.operation,
      source: 'ops-cli',
      before,
      after,
      diff: { mode: { before: before.mode, after: after.mode } },
      metadata: {
        reason: request.reason, to: request.to, expect: request.expect, expectVersion: request.expectVersion,
        operator: request.operator, operatorUserId: Number(operator.userId), argumentsDigest: argumentsDigest(request),
      },
    });
    const payload = redactLogFields({
      eventType: MDF_LEDGER_MODE_CHANGED_EVENT, operation: request.operation,
      before, after, operatorUserId: Number(operator.userId), operator: operator.username, reason: request.reason,
    });
    await tx.query(
      `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
       VALUES ($1, 'mdf_ledger_mode', 'singleton', $2::jsonb, $3)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [MDF_LEDGER_MODE_CHANGED_EVENT, JSON.stringify(payload), `${MDF_LEDGER_MODE_CHANGED_EVENT}:${request.operation}`],
    );
    return { result: 'changed', mode: after.mode as LedgerModeName, version: newVersion };
  }

  /** Active ERP user by login with the superadmin right; anything else is one and the same refusal. */
  private async loadOperator(tx: TransactionClient, login: string): Promise<OperatorSnapshot> {
    const denied = () => new ModeSwitchRefusal('OPERATOR_NOT_ALLOWED', 'the operator is unknown or is not a superadmin');
    const user = (await tx.query<OperatorRow>('SELECT user_id, username FROM users WHERE username = $1', [login])).rows[0];
    if (!user) throw denied();
    const raw = (await tx.query<{ snapshot: Record<string, unknown> | null }>(
      'SELECT public.user_authorization_snapshot($1::bigint) AS snapshot',
      [String(user.user_id)],
    )).rows[0]?.snapshot;
    if (!raw) throw denied();
    const permissions = Array.isArray(raw.permissions) ? (raw.permissions as string[]) : [];
    if (raw.isActive !== true || raw.roleIsActive !== true || !permissions.includes(SUPERADMIN_PERMISSION)) throw denied();
    return {
      userId: String(user.user_id),
      username: String(user.username),
      isActive: true,
      roleCode: String(raw.roleCode ?? ''),
      permissions,
    };
  }
}
