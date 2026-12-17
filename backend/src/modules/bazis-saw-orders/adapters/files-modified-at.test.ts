import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { filesModifiedAtOfBody } from './pg-bazis-saw-read-repository';

const body = (document: unknown) => gzipSync(Buffer.from(JSON.stringify(document)));

describe('the file times of a stored document are read from its header only', () => {
  it('takes header.sourceFilesModifiedMin/MaxUtc, not a field of that name elsewhere', async () => {
    const stored = body({
      schema: 'bazis-order/v1', metadata: { sourceFilesModifiedMaxUtc: '2026-12-17T00:00:00Z', sourceFilesModifiedMinUtc: '2026-12-17T00:00:00Z' },
      header: { sourceFilesModifiedMinUtc: '2026-12-09T06:00:00Z', sourceFilesModifiedMaxUtc: '2026-12-10T06:16:15Z' },
    });
    expect(await filesModifiedAtOfBody(stored, 'max')).toBe('2026-12-10T06:16:15.000Z');
    expect(await filesModifiedAtOfBody(stored)).toBe('2026-12-09T06:00:00.000Z');
  });

  it('is null without the field, with a time that is not one, or for a body that cannot be read', async () => {
    expect(await filesModifiedAtOfBody(body({ header: {} }), 'max')).toBeNull();
    expect(await filesModifiedAtOfBody(body({ header: { sourceFilesModifiedMaxUtc: 'вчера' } }), 'max')).toBeNull();
    expect(await filesModifiedAtOfBody(Buffer.from('not gzip'), 'max')).toBeNull();
  });
});
