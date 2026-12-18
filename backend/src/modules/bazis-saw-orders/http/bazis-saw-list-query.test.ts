import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../common/errors/api-error';
import { parseListQuery } from './bazis-saw-orders.controller';

const codeOf = (call: () => unknown) => {
  try { call(); return 'ok'; } catch (error) { return error instanceof ApiError ? error.code : String(error); }
};

describe('«Заказы Базис-распила» list query: the client filter', () => {
  it('is absent unless asked for', () => {
    expect(parseListQuery({}).clientId).toBeNull();
  });

  it('takes a client id', () => {
    expect(parseListQuery({ clientId: '9' }).clientId).toBe(9);
    expect(parseListQuery({ clientId: '2147483647' }).clientId).toBe(2_147_483_647);
  });

  it('refuses a value it cannot read instead of dropping the filter (that would list every client)', () => {
    for (const bad of ['', '0', '-1', 'abc', '9.5', '2147483648', '12345678901', ['9', '10']]) {
      expect(codeOf(() => parseListQuery({ clientId: bad }))).toBe('VALIDATION_ERROR');
    }
  });

  it('«Клиент ERP: есть / нет» takes only its two values', () => {
    expect(parseListQuery({ client: 'with' }).client).toBe('with');
    expect(parseListQuery({ client: 'without' }).client).toBe('without');
    for (const other of [undefined, '', 'all', 'WITH', ['with']]) expect(parseListQuery({ client: other }).client).toBeNull();
  });
});
