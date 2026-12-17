import { DbReaderCanceledError, DbReaderOverloadedError, type DbReaderLane } from './db-reader.types';

/** Capacity of one lane: concurrent slots, waiting requests and how long one may wait for a slot. */
export interface LaneLimits {
  slots: number;
  maxQueue: number;
  maxWaitMs: number;
}

/**
 * Pool of the three replica connections split into lanes (agreement with CorelDRAW): with the interactive lane on,
 * one slot is reserved for interactive ERP reads and two serve analytics; off — one shared lane of all three slots
 * (an interactive request waits there no longer than its own deadline allows). A full queue or a wait past
 * maxWaitMs → Overloaded (429); a request canceled while waiting → Canceled.
 */
export function laneLimits(interactiveLane: boolean): { interactive: LaneLimits; analytics: LaneLimits } | { shared: LaneLimits } {
  return interactiveLane
    ? {
        interactive: { slots: 1, maxQueue: 5, maxWaitMs: 2000 },
        analytics: { slots: 2, maxQueue: 10, maxWaitMs: 15000 },
      }
    : { shared: { slots: 3, maxQueue: 10, maxWaitMs: 15000 } };
}

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  detach: () => void;
}

/** One semaphore; with the lane off both lanes share it (same object). */
export class LaneSemaphore {
  private active = 0;
  private readonly waiting: Waiter[] = [];

  constructor(private readonly limits: LaneLimits) {}

  /** `maxWaitMs` — the caller's own bound (its remaining deadline); the lane's limit applies anyway. */
  acquire(signal?: AbortSignal, maxWaitMs = Number.POSITIVE_INFINITY): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new DbReaderCanceledError());
    if (this.active < this.limits.slots) {
      this.active += 1;
      return Promise.resolve(this.releaser());
    }
    if (this.waiting.length >= this.limits.maxQueue) return Promise.reject(new DbReaderOverloadedError());
    return new Promise((resolve, reject) => {
      const onAbort = () => this.drop(waiter, new DbReaderCanceledError());
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(
          () => this.drop(waiter, new DbReaderOverloadedError()),
          Math.max(0, Math.min(this.limits.maxWaitMs, maxWaitMs)),
        ),
        detach: () => signal?.removeEventListener('abort', onAbort),
      };
      this.waiting.push(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  get stats(): { active: number; waiting: number } {
    return { active: this.active, waiting: this.waiting.length };
  }

  private drop(waiter: Waiter, error: Error): void {
    const index = this.waiting.indexOf(waiter);
    if (index === -1) return;
    this.waiting.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.detach();
    waiter.reject(error);
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) {
        clearTimeout(next.timer);
        next.detach();
        next.resolve(this.releaser());
      } else {
        this.active -= 1;
      }
    };
  }
}

export function createLanes(interactiveLane: boolean): Record<DbReaderLane, LaneSemaphore> {
  const limits = laneLimits(interactiveLane);
  if ('shared' in limits) {
    const shared = new LaneSemaphore(limits.shared);
    return { interactive: shared, analytics: shared };
  }
  return { interactive: new LaneSemaphore(limits.interactive), analytics: new LaneSemaphore(limits.analytics) };
}
