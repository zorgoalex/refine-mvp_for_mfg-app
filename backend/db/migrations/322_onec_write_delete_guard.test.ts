import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(resolve(__dirname, '322_onec_write_delete_guard.sql'), 'utf8').replace(/--.*$/gm, '');
const runner = readFileSync(resolve(__dirname, '../../../ops/apply-migrations.sh'), 'utf8');

describe('migration 322: no deletion under a live 1C write', () => {
  it('guards clients and films by the same active states as the reservation', () => {
    expect(sql).toMatch(/BEFORE DELETE ON public\.clients FOR EACH ROW EXECUTE FUNCTION public\.onec_write_delete_guard\('client', 'client_id'\)/);
    expect(sql).toMatch(/BEFORE DELETE ON public\.films FOR EACH ROW EXECUTE FUNCTION public\.onec_write_delete_guard\('film', 'film_id'\)/);
    expect(sql).toMatch(/state IN \('in_flight', 'outcome_unknown', 'needs_reconciliation'\)/);
  });

  it('is registered in the migration runner with an end-state probe', () => {
    expect(runner).toMatch(/322_onec_write_delete_guard\*\) probe_all/);
    expect(runner).toMatch(/322_onec_write_delete_guard\*\)\n\s+probe_file/);
  });
});
