import { describe, expect, it } from 'vitest';
import { mdfSourceCommandToken } from './mdf-manual-proof';

describe('MDF source command token', () => {
  it('binds token to source identity, received revision, version and epoch', () => {
    const source = { kind: 'packet' as const,id: '1' }, head = { received: 'r1',version: '1',epoch: '0' };
    const token = mdfSourceCommandToken(source,head);
    const changed = [mdfSourceCommandToken({ ...source,id: '2' },head),
      mdfSourceCommandToken({ kind: 'bazisCutSet',id: '1' },head),
      ...['received','version','epoch'].map(key => mdfSourceCommandToken(source,{ ...head,[key]: '2' }))];
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(changed.every(t => t !== token)).toBe(true);
  });
});
