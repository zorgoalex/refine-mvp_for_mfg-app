import { describe, expect, it, vi } from 'vitest';
import type { RecordCncTelegramDeniedAuditCommand } from '../application/cnc-telegram.types';
import { PgCncTelegramRepository } from './pg-cnc-telegram-repository';

type DeniedEvent = RecordCncTelegramDeniedAuditCommand['event'];

const TELEGRAM = 'backend-cnc-telegram-command';
const MANUAL_SVG = 'backend-manual-svg-upload-command';
const SETTING = 'status_automation.cnc_mark_cut_details';

describe('PgCncTelegramRepository.recordDenied', () => {
  it.each<[DeniedEvent, string, string, Record<string, unknown>]>([
    ['cnc.telegram_packet.ingest_denied', 'cnc_telegram_packet', TELEGRAM, { externalPacketKey: 'packet-1' }],
    ['cnc.manual_svg_upload.denied', 'cnc_manual_svg_upload', MANUAL_SVG, { externalPacketKey: 'packet-1' }],
    ['cnc.manual_svg_comment_preset.create_denied', 'cnc_manual_svg_comment_preset', MANUAL_SVG, { externalPacketKey: 'packet-1' }],
  ])('%s names the packet', async (event, entityType, source, metadata) => {
    expect(await recorded({ event, requestId: 'req-1', externalPacketKey: 'packet-1' }))
      .toMatchObject({ event, entityType, entityId: 'packet-1', requestId: 'req-1', source, metadata });
  });

  it.each<[DeniedEvent, string, string, string, string, Record<string, unknown>]>([
    ['cnc.telegram_packet.ingest_denied', 'cnc_telegram_packet', 'unknown', 'cnc-telegram-ingest-denied', TELEGRAM, { externalPacketKey: null }],
    ['cnc.manual_svg_upload.denied', 'cnc_manual_svg_upload', 'unknown', 'cnc-telegram-ingest-denied', MANUAL_SVG, { externalPacketKey: null }],
    ['cnc.manual_svg_comment_preset.create_denied', 'cnc_manual_svg_comment_preset', 'unknown', 'cnc-telegram-ingest-denied', MANUAL_SVG, { externalPacketKey: null }],
    ['cnc.telegram_packet.auto_cut_status_configure_denied', 'app_setting', SETTING, 'cnc-auto-cut-status-configure-denied', TELEGRAM, { settingKey: SETTING }],
    ['cnc.telegram_worker.audit_write_denied', 'cnc_telegram_worker_audit', 'batch', 'cnc-telegram-worker-audit-write-denied', TELEGRAM, {}],
  ])('%s has its own defaults', async (event, entityType, entityId, requestId, source, metadata) => {
    expect(await recorded({ event })).toEqual({
      event, entityType, entityId, requestId, source,
      actor: ['7', 'operator', 'operator'],
      denied: ['denied', 'PERMISSION_DENIED'],
      metadata: { ...metadata, source, denied: true, reason: 'PERMISSION_DENIED', requiredPermissions: ['cut.manage'] },
    });
  });
});

async function recorded(patch: Pick<RecordCncTelegramDeniedAuditCommand, 'event' | 'requestId' | 'externalPacketKey'>) {
  const query = vi.fn(async (_text: string, _values: unknown[]) => ({ rows: [{ audit_id: 'audit-1' }] }));
  await new PgCncTelegramRepository({ query } as never).recordDenied({
    currentUser: { id: '7', username: 'operator', role: 'operator', permissions: [] } as never,
    reason: 'PERMISSION_DENIED',
    requiredPermissions: ['cut.manage'],
    ...patch,
  });
  expect(query).toHaveBeenCalledTimes(1);
  const values = query.mock.calls[0]![1];
  const metadata = values[22];
  return {
    event: values[0], entityType: values[1], entityId: values[2],
    actor: values.slice(3, 6), requestId: values[6], source: values[7],
    denied: [values[14], values[17]],
    metadata: typeof metadata === 'string' ? JSON.parse(metadata) : metadata,
  };
}
