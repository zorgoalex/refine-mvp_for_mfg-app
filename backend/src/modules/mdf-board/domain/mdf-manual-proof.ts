import { createHash } from 'node:crypto';
import type { MdfBoardSource } from '../../status-automation/application/mdf-board-event.types';

/** Opaque concurrency token, NOT an authorization token. Owner RBAC remains
 * mandatory; source identity/epoch/version prevent cross-card or stale replay. */
export function mdfSourceCommandToken(source: MdfBoardSource, head: {
  received: string; version: string; epoch: string;
}): string {
  return createHash('sha256').update(JSON.stringify(['mdf-command-v1',source.kind,source.id,
    head.received,head.version,head.epoch])).digest('hex');
}
