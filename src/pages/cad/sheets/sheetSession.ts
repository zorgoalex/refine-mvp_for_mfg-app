import type { SheetAck, SheetSave } from '@shared/cad-sheets';

// Keep a possibly committed create until we have its acknowledgement. A later
// draft never replaces the pending body under the same idempotency key.
export class SheetSession {
  pending?: { body: SheetSave; key: string };
  sending = false;
  constructor(public plan?: SheetAck) {}
  async save(draft: Omit<SheetSave, 'revision' | 'id'>, send: (body: SheetSave, key: string) => Promise<SheetAck>) {
    if (this.sending) return;
    const replay = !!this.pending;
    this.sending = true;
    const request = (this.pending ??= {
      body: { ...draft, revision: this.plan?.revision ?? 0, id: this.plan?.id },
      key: crypto.randomUUID(),
    });
    try {
      this.plan = await send(request.body, request.key);
      this.pending = undefined;
      return request.body;
    } catch (error) {
      const status = (error as { status?: number })?.status;
      // A retry can lose access to a project already created on the first attempt.
      if (status && [400, 403, 404, 409, 413, 422].includes(status) && !(replay && [403, 404].includes(status))) {
        this.pending = undefined;
      }
      throw error;
    } finally {
      this.sending = false;
    }
  }
}
