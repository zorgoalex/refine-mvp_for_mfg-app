import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import type { SheetState } from '@shared/cad-sheets';
import { SheetSession } from './sheetSession';

it('replays a lost create acknowledgement before sending later edits', async () => {
  const session = new SheetSession();
  const draft = { name: 'Тест', sourceHash: 'a'.repeat(64), orderIds: [1], state: {} as SheetState };
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ id: 'test', revision: 1, name: 'Тест' });
  const pending = session.save(draft, send);
  await session.save(draft, send);
  await expect(pending).rejects.toThrow('offline');
  const changed = { ...draft, name: 'Тест 2' };
  const saved = await session.save(changed, send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(saved?.name).toBe('Тест');
  await session.save(changed, send);
  expect(send.mock.calls[2][0]).toMatchObject({ name: 'Тест 2', revision: 1, id: 'test' });
  expect(send.mock.calls[2][1]).not.toBe(send.mock.calls[0][1]);
});

it.each([403, 404])('retains the original command if replay returns %i during a temporary access loss', async (status) => {
  const session = new SheetSession();
  const draft = { name: 'Тест', sourceHash: 'a'.repeat(64), orderIds: [1], state: {} as SheetState };
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce({ status })
    .mockResolvedValueOnce({ id: 'existing', revision: 1, name: 'Тест' });
  await expect(session.save(draft, send)).rejects.toThrow('offline');
  await expect(session.save(draft, send)).rejects.toMatchObject({ status });
  await session.save({ ...draft, name: 'Другое' }, send);
  expect(send.mock.calls[2]).toEqual(send.mock.calls[0]);
  expect(session.plan?.id).toBe('existing');
});

it('does not grant access to same-origin storage, network or parent commands', () => {
  const read = (file: string) => readFileSync(join(__dirname, file), 'utf8');
  expect(read('CadSheets.tsx')).toContain('sandbox="allow-scripts"');
  expect(read('studio.html')).toContain("connect-src 'none'");
  expect(read('clearance.js') + read('studio.js')).not.toMatch(/localStorage|sessionStorage|fetch\(|parent\.postMessage/);
});
