import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '321_onec_write_intents.sql'), 'utf8').replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 321: ERP → 1C write intents and attempts', () => {
  it('locks permissions_state first and registers onec.write.request as dangerous, granted to no role', () => {
    expect(sql.indexOf('FROM public.permissions_state WHERE id = true FOR UPDATE'))
      .toBeLessThan(sql.indexOf('CREATE TABLE IF NOT EXISTS public.onec_write_intents'));
    expect(sql).toMatch(/'onec\.write\.request', 'onec', '1С: создавать документы и справочники'/);
    expect(sql).toMatch(/is_dangerous = true/);
    expect(sql).not.toMatch(/role_permissions/i);
    expect(sql).not.toMatch(/permissions_state SET/i);
  });

  it('keeps one live generation per ERP key and one unfinished attempt per intent', () => {
    expect(sql).toMatch(/ux_onec_write_intents_live_key\s+ON public\.onec_write_intents \(source_id, erp_key\) WHERE state NOT IN \('failed_final', 'cancelled'\)/);
    expect(sql).toMatch(/ux_onec_write_attempts_open\s+ON public\.onec_write_attempts \(intent_id\) WHERE status = 'queued'/);
    expect(sql).toMatch(/ux_onec_write_intents_operation\s+ON public\.onec_write_intents \(entity_type, entity_id, command_family, generation\)/);
  });

  it('freezes the approved payload and binds every attempt to its hash', () => {
    expect(sql).toMatch(/onec_write_intents: the approved operation is immutable/);
    expect(sql).toMatch(/payload_hash differs from the approved hash/);
    expect(sql).toMatch(/a finished attempt stays finished/);
  });

  it('is registered in the migration runner with an end-state probe', () => {
    expect(runner).toMatch(/321_onec_write_intents\*\) probe_all/);
    expect(runner).toMatch(/321_onec_write_intents\*\)\n\s+probe_file/);
  });
});
