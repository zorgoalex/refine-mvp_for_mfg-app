import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BALLOON_LEASE_SECONDS } from '../../../backend/src/modules/notifications/adapters/pg-notification-repository';
import { CONNECTED_SYNC_MS, DISCONNECTED_SYNC_MS, STALLED_STREAM_MS, startNotificationSync } from './notificationSync';

/** A controllable SSE response: push events, then end or fail. */
function sseResponse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const encoder = new TextEncoder();
  return {
    response: new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } }),
    ping() { controller.enqueue(encoder.encode(': ping\n\n')); },
    send(event: string, data = '{}') { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${data}\n\n`)); },
    fail() { controller.error(new DOMException('aborted', 'AbortError')); },
    end() { controller.close(); },
  };
}

const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

describe('startNotificationSync (plan part B)', () => {
  let visibility: () => void = () => undefined;
  let visible = true;
  beforeEach(() => { vi.useFakeTimers(); visible = true; });
  afterEach(() => vi.useRealTimers());

  const start = (openStream: (signal: AbortSignal) => Promise<Response>) => {
    const onSync = vi.fn();
    const sync = startNotificationSync({
      openStream, onSync, isVisible: () => visible,
      addVisibilityListener: (listener) => { visibility = listener; return () => { visibility = () => undefined; }; },
    });
    return { sync, onSync };
  };

  it('syncs on `hello` and on every `changed`; polls only every 2.5 minutes while connected', async () => {
    const stream = sseResponse();
    const { sync, onSync } = start(async () => stream.response);
    await flush();
    stream.send('hello');
    await flush();
    expect(sync.connected).toBe(true);
    expect(onSync).toHaveBeenCalledTimes(1);
    stream.send('changed');
    stream.send('changed');
    await flush();
    expect(onSync).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(3);
    for (let passed = DISCONNECTED_SYNC_MS; passed < CONNECTED_SYNC_MS; passed += 60_000) {
      stream.ping(); // the server pings; a silent stream would be reopened
      await flush();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(onSync).toHaveBeenCalledTimes(4);
    sync.stop();
  });

  it('a dropped stream re-syncs at once, polls every minute while down and reconnects with backoff (hello re-syncs)', async () => {
    const first = sseResponse();
    const second = sseResponse();
    const openStream = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    const { sync, onSync } = start(openStream);
    await flush();
    first.send('hello');
    await flush();
    first.end();
    await flush();
    expect(sync.connected).toBe(false);
    expect(onSync).toHaveBeenCalledTimes(2); // hello + catch-up after the drop
    await vi.advanceTimersByTimeAsync(2_000);
    expect(openStream).toHaveBeenCalledTimes(2);
    second.send('hello');
    await flush();
    expect(sync.connected).toBe(true);
    expect(onSync).toHaveBeenCalledTimes(3);
    sync.stop();
  });

  it('stream disabled on the server (204): polls every minute, re-checks the stream after 10 minutes', async () => {
    const openStream = vi.fn(async () => new Response(null, { status: 204 }));
    const { sync, onSync } = start(openStream);
    await flush();
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(2);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(openStream).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('the poll skips a hidden tab; a return to the tab syncs and reconnects at once', async () => {
    const openStream = vi.fn().mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(new Response(null, { status: 204 }));
    const { sync, onSync } = start(openStream);
    await flush();
    visible = false;
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).not.toHaveBeenCalled();
    // the network error was retried after the backoff (2nd call, 204); a return to the tab syncs and connects again
    expect(openStream).toHaveBeenCalledTimes(2);
    visible = true;
    visibility();
    await flush();
    expect(onSync).toHaveBeenCalledTimes(1);
    expect(openStream).toHaveBeenCalledTimes(3);
    sync.stop();
  });

  it('server not listening (hello/listener listening:false) → 60-second fallback while the HTTP stream stays open', async () => {
    const stream = sseResponse();
    const { sync, onSync } = start(async () => stream.response);
    await flush();
    stream.send('hello', '{"listening":false}');
    await flush();
    expect(sync.connected).toBe(false);
    expect(onSync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(2);
    stream.send('listener', '{"listening":true}');
    await flush();
    expect(sync.connected).toBe(true);
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(2);
    stream.send('listener', '{"listening":false}');
    await flush();
    await vi.advanceTimersByTimeAsync(DISCONNECTED_SYNC_MS);
    expect(onSync).toHaveBeenCalledTimes(3);
    sync.stop();
  });

  it('stop() on a connected stream leaves no timer, also when the aborted read rejects later', async () => {
    const stream = sseResponse();
    const { sync, onSync } = start(async () => stream.response);
    await flush();
    stream.send('hello');
    await flush();
    sync.stop();
    stream.fail();
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(CONNECTED_SYNC_MS * 2);
    expect(onSync).toHaveBeenCalledTimes(1);
  });

  it('a silent connection (no bytes, no EOF) is dropped and reopened; pings keep a quiet one alive', async () => {
    const stalled = sseResponse();
    const next = sseResponse();
    const openStream = vi.fn().mockResolvedValueOnce(stalled.response).mockResolvedValueOnce(next.response);
    const { sync } = start(openStream);
    await flush();
    stalled.send('hello');
    await flush();
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(STALLED_STREAM_MS - 1_000);
      stalled.ping();
      await flush();
    }
    expect(sync.connected).toBe(true);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(STALLED_STREAM_MS);
    await flush();
    expect(sync.connected).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(openStream).toHaveBeenCalledTimes(2);
    next.send('hello');
    await flush();
    expect(sync.connected).toBe(true);
    sync.stop();
    next.fail();
    await flush();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('connection limit (429): returning to the tab syncs, but asks for the stream again only after 30 seconds', async () => {
    const openStream = vi.fn(async () => new Response(null, { status: 429 }));
    const { sync, onSync } = start(openStream);
    await flush();
    for (let i = 0; i < 5; i += 1) { visibility(); await flush(); }
    expect(onSync).toHaveBeenCalledTimes(5);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(openStream).toHaveBeenCalledTimes(2);
    sync.stop();
  });

  it('the connected safety sync comes after the balloon lease ends', () => {
    expect(CONNECTED_SYNC_MS).toBeGreaterThan(BALLOON_LEASE_SECONDS * 1000);
    expect(CONNECTED_SYNC_MS).toBeLessThanOrEqual(BALLOON_LEASE_SECONDS * 1000 + 30_000);
  });

  it('a hidden tab does not sync on signals; it syncs once when it becomes visible', async () => {
    const stream = sseResponse();
    const { sync, onSync } = start(async () => stream.response);
    visible = false;
    await flush();
    stream.send('hello');
    stream.send('changed');
    await flush();
    expect(sync.connected).toBe(true);
    expect(onSync).not.toHaveBeenCalled();
    visible = true;
    visibility();
    expect(onSync).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it('after a long outage and a recovery the next drop reconnects in a second, not in thirty', async () => {
    const recovered = sseResponse();
    let down = true;
    const openStream = vi.fn(async () => { if (down) throw new TypeError('network'); return recovered.response; });
    const { sync } = start(openStream);
    await vi.advanceTimersByTimeAsync(120_000);
    down = false;
    await vi.advanceTimersByTimeAsync(30_000);
    recovered.send('hello');
    await flush();
    expect(sync.connected).toBe(true);
    down = true;
    const calls = openStream.mock.calls.length;
    recovered.end();
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(openStream.mock.calls.length).toBe(calls + 1);
    sync.stop();
  });

  it('stop() aborts the stream and timers: nothing syncs afterwards', async () => {
    const stream = sseResponse();
    let aborted = false;
    const { sync, onSync } = start(async (signal) => { signal.addEventListener('abort', () => { aborted = true; }); return stream.response; });
    await flush();
    sync.stop();
    expect(aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(CONNECTED_SYNC_MS * 2);
    expect(onSync).not.toHaveBeenCalled();
  });
});
