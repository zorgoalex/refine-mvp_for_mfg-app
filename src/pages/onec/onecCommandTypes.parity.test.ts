import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ONEC_COMMAND_TYPES } from './onecApi.types';
import { ONEC_COMMAND_TYPE_LABELS } from './onecFormat';

/**
 * The configuration editor renders exactly ONEC_COMMAND_TYPES as checkboxes and saves the checked set: a type the
 * backend accepts but the editor does not know would be silently dropped from the configuration on the next save.
 */
const backend = readFileSync(new URL('../../../backend/src/modules/onec-agent/domain/onec-config.ts', import.meta.url), 'utf8');
const block = backend.slice(backend.indexOf('export const ONEC_BUSINESS_COMMAND_TYPES = ['), backend.indexOf('] as const;', backend.indexOf('export const ONEC_BUSINESS_COMMAND_TYPES')));
const backendTypes = [...block.matchAll(/^\s*'([a-z][a-z0-9_.]*)',/gm)].map((match) => match[1]);

describe('1C business command types: frontend editor = backend allowlist', () => {
  it('lists the same command types in the same order', () => {
    expect(backendTypes.length).toBeGreaterThanOrEqual(14);
    expect([...ONEC_COMMAND_TYPES]).toEqual(backendTypes);
  });

  it('every type has a Russian label (no raw name in the editor)', () => {
    for (const type of ONEC_COMMAND_TYPES) expect(ONEC_COMMAND_TYPE_LABELS[type], type).toBeTruthy();
  });
});
