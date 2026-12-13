import type { MdfLedgerMode } from './mdf-ledger-types';

const MODES: readonly MdfLedgerMode[] = ['legacy', 'shadow', 'active', 'read_only'];

/** Fail-closed: a missing row or an unknown value reads as `read_only` (R2.3). */
export function parseMdfLedgerMode(value: unknown): MdfLedgerMode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value) ? value as MdfLedgerMode : 'read_only';
}
