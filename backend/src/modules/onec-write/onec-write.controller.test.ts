import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import type { FilmNomenclatureRepository } from './film-nomenclature.repository';
import { OnecWriteController } from './onec-write.controller';
import type { OnecWriteService } from './onec-write.service';

const CLIENT = ['clients.view', 'clients.update', 'onec.write.request'];
const FILM = ['references.manage', 'onec.write.request'];
const REF = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
const request = (permissions: string[]) =>
  ({ user: { id: '7', username: 'E2E-Тест', role: 'admin', roleId: 1, permissions }, requestId: 'r-1', headers: {} }) as unknown as RequestWithCurrentUser;

function build(entityType: 'client' | 'film') {
  const writes = {
    intentEntity: vi.fn(async () => ({ entityType, entityId: 7 })),
    kindOf: (type: string) => ({ permissions: type === 'client' ? CLIENT : FILM }),
    retry: vi.fn(async () => 'retried'), resolve: vi.fn(async () => 'resolved'),
  };
  const films = { setLink: vi.fn(async () => ({ filmId: 7, refKey1c: REF })) };
  return { writes, films, controller: new OnecWriteController(writes as unknown as OnecWriteService, films as unknown as FilmNomenclatureRepository) };
}
const code = async (fn: () => Promise<unknown>) => {
  try { await fn(); return 'ok'; } catch (error) { if (error instanceof ApiError) return `${error.statusCode} ${error.code}`; throw error; }
};
const resolveBody = { expectedState: 'needs_reconciliation', expectedAttemptNo: 1, expectedEvidenceSeq: 1, action: 'absent' };

describe('ERP → 1C writes: routes', () => {
  it.each([['client', CLIENT, FILM], ['film', FILM, CLIENT]] as const)('retry and resolve of a %s write: the rights on the other entity find nothing', async (type, own, other) => {
    const { controller, writes } = build(type);
    const id = randomUUID();
    expect(await code(() => controller.retry(id, { expectedAttemptNo: 1 }, request([...other])))).toBe('404 ONEC_WRITE_NOT_FOUND');
    expect(await code(() => controller.resolve(id, resolveBody, request([...other])))).toBe('404 ONEC_WRITE_NOT_FOUND');
    expect(await code(() => controller.retry(id, { expectedAttemptNo: 1 }, request([...own.filter((right) => right !== 'onec.write.request')])))).toBe('404 ONEC_WRITE_NOT_FOUND');
    expect(writes.retry).not.toHaveBeenCalled();
    expect(writes.resolve).not.toHaveBeenCalled();
    expect(await code(() => controller.retry(id, { expectedAttemptNo: 1 }, request([...own])))).toBe('ok');
    expect(await code(() => controller.resolve(id, resolveBody, request([...own])))).toBe('ok');
  });

  it('every route names its rights', () => {
    const of = (method: keyof OnecWriteController) => Reflect.getMetadataKeys(OnecWriteController.prototype[method] as object)
      .map((key) => Reflect.getMetadata(key, OnecWriteController.prototype[method] as object) as unknown)
      .find((value) => Array.isArray(value) && value.some((entry) => typeof entry === 'string' && entry.includes('.')));
    expect(of('linkFilm')).toEqual(['references.manage']);
    expect(of('filmNomenclature')).toEqual(['references.manage']);
    expect(of('filmLinkedNomenclature')).toEqual(['references.manage']);
    expect(of('createFilm')).toEqual(FILM);
    expect(of('create')).toEqual(CLIENT);
    expect(of('retry')).toEqual(['onec.write.request']);
    expect(of('resolve')).toEqual(['onec.write.request']);
  });

  it('«Оставить» names no object: the backend keeps the link it finds', async () => {
    const { controller, writes } = build('film');
    const keep = { ...resolveBody, action: 'keep' };
    expect(await code(() => controller.resolve(randomUUID(), { ...keep, refKey1c: REF }, request(FILM)))).toBe('422 VALIDATION_ERROR');
    expect(await code(() => controller.resolve(randomUUID(), { ...keep, replaceLink: true }, request(FILM)))).toBe('422 VALIDATION_ERROR');
    expect(await code(() => controller.resolve(randomUUID(), keep, request(FILM)))).toBe('ok');
    expect(writes.resolve).toHaveBeenCalledWith(expect.any(String), { action: 'keep' }, expect.anything(), expect.anything(), expect.anything());
  });

  it('a manual link needs an Idempotency-Key', async () => {
    const { controller, films } = build('film');
    const body = { refKey1c: REF, expectedRefKey1c: null };
    expect(await code(() => controller.linkFilm('7', body, undefined, request(['references.manage'])))).toBe('422 IDEMPOTENCY_KEY_REQUIRED');
    expect(await code(() => controller.linkFilm('7', body, 'key-12345', request(['references.manage'])))).toBe('ok');
    expect(films.setLink).toHaveBeenCalledTimes(1);
  });
});
