import { describe, expect, it } from 'vitest';
import { yieldToEventLoop } from './yield-to-event-loop';

describe('yieldToEventLoop', () => {
  it('serves what was already waiting before the caller goes on', async () => {
    const order: string[] = [];
    setImmediate(() => order.push('request'));
    // A resolved promise alone would go on before the waiting request.
    await Promise.resolve();
    order.push('microtask');
    await yieldToEventLoop();
    order.push('job');
    expect(order).toEqual(['microtask', 'request', 'job']);
  });
});
