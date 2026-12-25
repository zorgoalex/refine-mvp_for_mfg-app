import { describe, expect, it } from 'vitest';
import { bazisProjectClientError, clientMergedError, dowelingDesignEngineerKeptError } from './api-error.filter';

describe('a write referencing a merged client', () => {
  it('becomes 409 CLIENT_MERGED with the client to use instead', () => {
    const error = clientMergedError({ code: '23514', constraint: 'chk_client_not_merged', detail: 'merged_client_id=12 survivor_id=7' });
    expect(error).toMatchObject({ statusCode: 409, code: 'CLIENT_MERGED', details: { mergedClientId: 12, survivorId: 7 } });
  });

  it('leaves other errors alone', () => {
    expect(clientMergedError({ code: '23514', constraint: 'chk_other' })).toBeNull();
    expect(clientMergedError(new Error('boom'))).toBeNull();
    expect(clientMergedError(null)).toBeNull();
  });
});

describe('a write breaking the Bazis project client invariant (migration 279)', () => {
  it('becomes 409 BAZIS_PROJECT_CLIENT_MISMATCH naming the card', () => {
    const error = bazisProjectClientError({ code: '23514', constraint: 'chk_bazis_project_client', detail: 'dowelingOrderId=41' });
    expect(error).toMatchObject({ statusCode: 409, code: 'BAZIS_PROJECT_CLIENT_MISMATCH', details: { dowelingOrderId: 41 } });
  });

  it('leaves other errors alone', () => {
    expect(bazisProjectClientError({ code: '23514', constraint: 'chk_client_not_merged' })).toBeNull();
    expect(bazisProjectClientError(new Error('boom'))).toBeNull();
  });
});

describe('a write removing the design engineer of a Bazis project card (migration 326)', () => {
  it('becomes 422 on the field instead of 500', () => {
    const error = dowelingDesignEngineerKeptError({ code: '23514', constraint: 'chk_doweling_orders_design_engineer_kept' });
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_ERROR', details: { field: 'designEngineerId' } });
  });

  it('leaves other errors alone', () => {
    expect(dowelingDesignEngineerKeptError({ code: '23514', constraint: 'chk_bazis_project_client' })).toBeNull();
    expect(dowelingDesignEngineerKeptError({ code: '23502', constraint: 'chk_doweling_orders_design_engineer_kept' })).toBeNull();
    expect(dowelingDesignEngineerKeptError(new Error('boom'))).toBeNull();
  });
});
