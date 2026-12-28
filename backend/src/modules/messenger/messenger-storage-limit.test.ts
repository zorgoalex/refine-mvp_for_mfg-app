import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MessengerStorageLimit } from './messenger-storage-limit';

function setup(stored: number) {
  const storage = { bytes: stored };
  const clock = { now: 1_000_000 };
  const measure = vi.fn(async () => storage.bytes);
  return { storage, clock, measure, limit: new MessengerStorageLimit(3e9, measure, () => clock.now) };
}

beforeEach(() => { vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });

describe('MessengerStorageLimit', () => {
  it('lets files in below the limit and refuses them once it is reached', async () => {
    const { limit, storage, clock } = setup(2.99e9);
    await limit.assertRoom();
    storage.bytes = 3.04e9;
    clock.now += 10_000;
    await expect(limit.assertRoom()).rejects.toMatchObject({
      statusCode: 413, code: 'MESSENGER_STORAGE_FULL', message: expect.stringContaining('занято 3,04 из 3 ГБ'),
    });
    storage.bytes = 1e9;
    clock.now += 10_000;
    await limit.assertRoom();
  });

  it('measures once for the files sent together', async () => {
    const { limit, measure } = setup(1e9);
    await Promise.all(Array.from({ length: 5 }, () => limit.assertRoom()));
    await limit.assertRoom();
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('refuses when the storage cannot be read, and asks it again next time', async () => {
    const { limit, measure } = setup(0);
    measure.mockRejectedValueOnce(new Error('away'));
    await expect(limit.assertRoom()).rejects.toThrow('away');
    await limit.assertRoom();
  });
});
