import { describe, expect, it } from 'vitest';
import { mapDowelingWriteError } from './doweling-sql';
import { stateFromRow } from './pg-doweling-update';

const row = (designEngineerId: number | string | null) => ({
  doweling_order_name: 'Тест', doweling_order_date: '2026-12-25', legacy_order_id: null, payment_status_id: 1,
  production_status_id: null, design_engineer_id: designEngineerId, operator_id: null, issue_date: null, payment_date: null,
  parts_count: 0, total_amount: null, final_amount: null, discount: '0', surcharge: '0', paid_amount: null,
  link_cad_file: null, link_pdf_file: null, ref_key_1c: null, delete_flag: false, client_id: 5, client_source: 'manual', version: 3,
});

describe('a Bazis project card without a design engineer (migration 326)', () => {
  it('reads no engineer as null — not as 0, which no employee has', () => {
    expect(stateFromRow(row(null) as never).designEngineerId).toBeNull();
    expect(stateFromRow(row('7') as never).designEngineerId).toBe(7);
  });

  it('the trigger that keeps a set engineer answers 422 on the field, not «amounts are inconsistent»', () => {
    const pg = Object.assign(new Error('Конструктора Базис-проекта нельзя убрать'), { code: '23514', constraint: 'chk_doweling_orders_design_engineer_kept' });
    expect(mapDowelingWriteError(pg, {}, 41)).toMatchObject({ statusCode: 422, code: 'VALIDATION_ERROR', details: { field: 'designEngineerId' } });
    // an amount check of the same class keeps its own answer
    const amounts = Object.assign(new Error('check'), { code: '23514', constraint: 'chk_doweling_orders_payment_valid' });
    expect(mapDowelingWriteError(amounts, {}, 41)).toMatchObject({ statusCode: 422, code: 'DOWELING_AMOUNTS_INVALID' });
  });
});
