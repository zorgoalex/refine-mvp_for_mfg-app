import { describe, expect, it, vi } from 'vitest';
import type { CurrentUser } from '../../../permissions/current-user';
import { CutConfigAdminService } from './cut-config-admin.service';
import type { CutConfigAdminPort } from './cut-config-admin.types';

function user(permissions: string[]): CurrentUser {
  return { id: '7', username: 'cfg', role: 'operator', permissions } as unknown as CurrentUser;
}

function fakePort(): CutConfigAdminPort {
  return {
    recordPermissionDenied: vi.fn(async () => undefined),
    getConfig: vi.fn(async () => ({ settings: [], paramProfiles: [], renderPresets: [], pdfTemplates: [] })),
    updateSetting: vi.fn(async () => ({ key: 'grain.rules', value: {}, version: 1 })),
    upsertParamProfile: vi.fn(async () => ({ cutParamProfileId: 1, name: 'x', params: {}, isDefault: false, isActive: true, version: 0 })),
    deleteParamProfile: vi.fn(async () => undefined),
    upsertRenderPreset: vi.fn(async () => ({ cutRenderPresetId: 1, name: 'x', targetPx: 360, background: '#fff', isActive: true, version: 0 })),
    deleteRenderPreset: vi.fn(async () => undefined),
    upsertPdfTemplate: vi.fn(async () => ({ cutPdfTemplateId: 1, code: 'x', name: 'x', layout: {}, isActive: true, version: 1 })),
  };
}

describe('CutConfigAdminService RBAC', () => {
  it('requires literal cut.view before looking up the engine and records a denial', async () => {
    const config = fakePort();
    const engineVersion = { getVersion: vi.fn(async () => '0.2.0+20261228.1') };
    const service = new CutConfigAdminService({ config, engineVersion });
    const context = { currentUser: user(['cut.manage']), requestId: 'read-version' };
    await expect(service.getEngineVersion(context)).rejects.toMatchObject({ statusCode: 403, code: 'PERMISSION_DENIED' });
    expect(config.recordPermissionDenied).toHaveBeenCalledWith({ ...context, requiredPermissions: ['cut.view'] });
    expect(engineVersion.getVersion).not.toHaveBeenCalled();
    const reader = { currentUser: user(['cut.view']) };
    await service.getConfig(reader);
    expect(engineVersion.getVersion).not.toHaveBeenCalled();
    await expect(service.getEngineVersion(reader)).resolves.toEqual({ version: '0.2.0+20261228.1' });
    expect(config.getConfig).toHaveBeenCalledOnce();
  });

  it('reports the same safe error for a missing port and an unavailable engine', async () => {
    for (const engineVersion of [undefined, { getVersion: async () => null }]) {
      const service = new CutConfigAdminService({ config: fakePort(), engineVersion });
      await expect(service.getEngineVersion({ currentUser: user(['cut.view']) })).rejects.toMatchObject({
        statusCode: 503,
        code: 'FREECUT_VERSION_UNAVAILABLE',
        message: 'Не удалось получить версию движка раскроя',
        details: undefined,
      });
    }
  });

  it('allows reads with cut.view and writes with cut.manage', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });
    await expect(service.getConfig({ currentUser: user(['cut.view']) })).resolves.toBeTruthy();
    await expect(
      service.updateSetting({ currentUser: user(['cut.view', 'cut.manage']), key: 'grain.rules', value: {}, expectedVersion: 0 }),
    ).resolves.toBeTruthy();
  });

  it('denies a read without cut.view', async () => {
    const service = new CutConfigAdminService({ config: fakePort() });
    await expect(service.getConfig({ currentUser: user([]) })).rejects.toMatchObject({ statusCode: 403, code: 'PERMISSION_DENIED' });
  });

  it('records the denied cut-config audit carrying the request id', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });
    await expect(
      service.updateSetting({ currentUser: user(['cut.view']), key: 'defaults', value: {}, expectedVersion: 0, requestId: 'req-9' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await Promise.resolve();
    expect(port.recordPermissionDenied).toHaveBeenCalledWith(
      expect.objectContaining({ requiredPermissions: ['cut.manage'], requestId: 'req-9' }),
    );
  });

  it('denies every write without cut.manage (cut.view is not enough)', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });
    const viewer = user(['cut.view']);
    await expect(service.updateSetting({ currentUser: viewer, key: 'defaults', value: {}, expectedVersion: 0 })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.deleteRenderPreset({ currentUser: viewer, id: 1, expectedVersion: 0 })).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.upsertPdfTemplate({ currentUser: viewer, id: 1, input: { name: 'x', layout: {} }, expectedVersion: 0 })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('allows updating pdf templates with cut.manage', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });

    await expect(
      service.upsertPdfTemplate({ currentUser: user(['cut.view', 'cut.manage']), id: 1, input: { name: 'Bath', layout: { elements: [] } }, expectedVersion: 0 }),
    ).resolves.toMatchObject({ cutPdfTemplateId: 1, layout: {} });
    expect(port.upsertPdfTemplate).toHaveBeenCalledWith(expect.objectContaining({ id: 1, expectedVersion: 0 }));
  });

  it('lists PDF template fields with cut.view only', async () => {
    const service = new CutConfigAdminService({ config: fakePort() });
    const fields = await service.listPdfTemplateFields({ currentUser: user(['cut.view']) });

    expect(fields.map((field) => field.id)).toEqual(expect.arrayContaining([
      'job.number',
      'cut.number',
      'cut.current_version',
      'sheet.thumbnail',
      'sheet.film_requirement',
      'sheet.machine_files',
      'sheet.utilization',
      'order.unique_names',
      'order.date',
      'order.ready_date',
      'client.unique_names',
      'detail.table',
      'detail.doweling',
      'detail.machine_file',
      'detail.machine_files',
      'detail.materials',
      'detail.edge_types',
      'detail.order',
      'detail.detail_name',
      'computed.today',
    ]));
    expect(fields.find((field) => field.id === 'order.unique_names')).toMatchObject({ source: 'order' });
    expect(fields.find((field) => field.id === 'job.number')).toMatchObject({
      source: 'job',
      label: 'Номер задания на раскрой',
    });
    expect(fields.find((field) => field.id === 'cut.number')).toMatchObject({
      source: 'cut',
      label: 'Номер раскроя',
    });
    expect(fields.find((field) => field.id === 'cut.current_version')).toMatchObject({
      source: 'cut',
      label: 'Текущая/актуальная версия Карты раскроя',
    });
    expect(fields.find((field) => field.id === 'sheet.film_requirement')).toMatchObject({
      source: 'sheet',
      label: 'Потребность в плёнке',
    });
    expect(fields.find((field) => field.id === 'client.unique_names')).toMatchObject({ source: 'client' });
    expect(fields.find((field) => field.id === 'computed.today')).toMatchObject({ source: 'computed' });
    expect(fields.find((field) => field.id === 'detail.order')).toMatchObject({ source: 'detail' });
    expect(fields.find((field) => field.id === 'detail.materials')).toMatchObject({ source: 'detail' });
    expect(fields.find((field) => field.id === 'detail.edge_types')).toMatchObject({
      source: 'detail',
      label: 'Обкаты деталей',
    });
    expect(fields.some((field) => field.source === 'bazis')).toBe(true);
  });

  it('denies PDF template fields without cut.view', async () => {
    const service = new CutConfigAdminService({ config: fakePort() });
    await expect(service.listPdfTemplateFields({ currentUser: user([]) })).rejects.toMatchObject({
      statusCode: 403,
      code: 'PERMISSION_DENIED',
    });
  });

  it('rejects invalid v3 PDF layouts before persistence', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });
    await expect(
      service.upsertPdfTemplate({
        currentUser: user(['cut.view', 'cut.manage']),
        id: 1,
        expectedVersion: 0,
        input: {
          name: 'bad',
          layout: {
            version: 3,
            page: { width: 297, height: 210 },
            customFieldSchema: {
              bad: {
                type: 'string',
                expression: { type: 'custom_expression', version: 1, root: { type: 'concat', parts: [] } },
              },
            },
            elements: [],
          },
        },
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'LABEL_CUSTOM_EXPRESSION_INVALID' });
    expect(port.upsertPdfTemplate).not.toHaveBeenCalled();
  });

  it('accepts v3 PDF layouts using the editor default detail table columns', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });

    await expect(
      service.upsertPdfTemplate({
        currentUser: user(['cut.view', 'cut.manage']),
        id: 2,
        expectedVersion: 3,
        input: {
          name: 'standard',
          layout: {
            version: 3,
            page: { width: 297, height: 210 },
            customFieldSchema: {},
            elements: [
              {
                id: 'field-order',
                type: 'field',
                label: 'Заказ',
                source: 'order.unique_names',
                x: 12,
                y: 10,
                w: 84,
                h: 8,
                rotation: 0,
                zIndex: 1,
                align: 'left',
                style: { fontSize: 10, color: '#111111' },
              },
              {
                id: 'field-client',
                type: 'field',
                label: 'Клиент',
                source: 'client.unique_names',
                x: 108,
                y: 10,
                w: 78,
                h: 8,
                rotation: 0,
                zIndex: 2,
                align: 'left',
                style: { fontSize: 10, color: '#111111' },
              },
              {
                id: 'detail-table',
                type: 'detail_table',
                source: 'detail.table',
                x: 222,
                y: 34,
                w: 60,
                h: 78,
                rotation: 0,
                zIndex: 1,
                align: 'center',
                style: {
                  columns: [
                    { field: 'detail.row_number', label: '#', width: 0.55, visible: true },
                    { field: 'detail.order', label: 'Заказ', width: 1.6, visible: true },
                    { field: 'detail.detail_name', label: 'Название детали', width: 1.8, visible: true },
                    { field: 'detail.doweling', label: 'Присадка', width: 0.95, visible: true },
                    { field: 'detail.machine_file', label: 'Файл станка', width: 1.8, visible: true },
                  ],
                  sort: { field: 'detail.detail_name', direction: 'asc' },
                },
              },
              {
                id: 'machine-files-table',
                type: 'machine_files_table',
                source: 'sheet.machine_files',
                x: 222,
                y: 116,
                w: 60,
                h: 32,
                rotation: 0,
                zIndex: 2,
                align: 'center',
                style: { fontSize: 7, color: '#111111' },
              },
            ],
          },
        },
      }),
    ).resolves.toMatchObject({ cutPdfTemplateId: 1 });
    expect(port.upsertPdfTemplate).toHaveBeenCalledWith(expect.objectContaining({ id: 2, expectedVersion: 3 }));
  });

  it('rejects non-detail fields in v3 PDF detail table columns', async () => {
    const port = fakePort();
    const service = new CutConfigAdminService({ config: port });

    await expect(
      service.upsertPdfTemplate({
        currentUser: user(['cut.view', 'cut.manage']),
        id: 2,
        expectedVersion: 3,
        input: {
          name: 'standard',
          layout: {
            version: 3,
            page: { width: 297, height: 210 },
            customFieldSchema: {},
            elements: [
              {
                id: 'detail-table',
                type: 'detail_table',
                source: 'detail.table',
                x: 222,
                y: 34,
                w: 60,
                h: 78,
                rotation: 0,
                zIndex: 1,
                align: 'center',
                style: {
                  columns: [{ field: 'order.unique_names', label: 'Заказ', width: 1.6, visible: true }],
                  sort: { field: 'detail.order', direction: 'asc' },
                },
              },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'CUT_PDF_TEMPLATE_LAYOUT_INVALID' });
    expect(port.upsertPdfTemplate).not.toHaveBeenCalled();
  });
});
