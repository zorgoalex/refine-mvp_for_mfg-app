import { Injectable } from '@nestjs/common';

/**
 * «An event of the 1C outbox has just been committed — relay it now.» The command service asks, the monitor that owns
 * the relay listens. Only a hint: without a listener (the monitor runs in another process or is off) nothing happens and
 * the event waits for the monitor's own tick, as before.
 */
@Injectable()
export class OnecOutboxRelayKick {
  private listener: (() => void) | null = null;

  listen(listener: (() => void) | null): void {
    this.listener = listener;
  }

  /** Never throws and never waits: the caller has already answered for its own work. */
  request(): void {
    try {
      this.listener?.();
    } catch {
      // the tick relays the event anyway
    }
  }
}
