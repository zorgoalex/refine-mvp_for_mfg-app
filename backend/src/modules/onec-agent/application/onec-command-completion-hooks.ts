import { Injectable } from '@nestjs/common';
import type { DatabaseClient } from '../../../database/database.types';

/** Data of `onec.command.completed` (written by `OnecCommandsService.result` and the local terminal transitions). */
export interface OnecCommandCompletion {
  commandId: string;
  commandType: string;
  status: string;
  sourceModule: string | null;
}

/** A business module that owns commands of one `source_module` and must learn their outcome. */
export interface OnecCommandCompletionHook {
  readonly sourceModule: string;
  /** Runs inside the outbox relay transaction; must be idempotent by `commandId`; a throw retries the event. */
  onCompleted(tx: DatabaseClient, completion: OnecCommandCompletion): Promise<void>;
}

/**
 * Registry of completion hooks (plan 1c-agent R4 §5): the relay of `onec_outbox_events` runs the alert projector, then
 * the hook of the command's source module, then marks the event processed — all in one transaction, so a failing hook
 * rolls the event back for a retry and no second consumer competes for it. Business modules register at module init;
 * this keeps the 1C module free of imports of the business modules.
 */
@Injectable()
export class OnecCommandCompletionHooks {
  private readonly hooks = new Map<string, OnecCommandCompletionHook>();

  register(hook: OnecCommandCompletionHook): void {
    if (this.hooks.has(hook.sourceModule)) throw new Error(`1C completion hook for ${hook.sourceModule} is already registered`);
    this.hooks.set(hook.sourceModule, hook);
  }

  async run(tx: DatabaseClient, eventType: string, data: Record<string, unknown> | undefined): Promise<void> {
    if (eventType !== 'onec.command.completed' || !data) return;
    const sourceModule = typeof data.sourceModule === 'string' ? data.sourceModule : null;
    const hook = sourceModule ? this.hooks.get(sourceModule) : undefined;
    if (!hook || typeof data.commandId !== 'string') return;
    await hook.onCompleted(tx, {
      commandId: data.commandId,
      commandType: typeof data.commandType === 'string' ? data.commandType : '',
      status: typeof data.status === 'string' ? data.status : '',
      sourceModule,
    });
  }
}
