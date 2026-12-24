import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import dayjs from 'dayjs';
import fs from 'node:fs';
import path from 'node:path';
import type { AuditLogEventDto } from '../../api/types/auditApi.types';
import { ApiError } from '../../api/httpClient';
import {
  buildAuditQuery,
  RelatedIds,
  ContextBlock,
  ReadableAuditEvent,
  AuditPrimaryEntity, AuditRequestInfo, userSelectOptions, participantLookupSelectOptions, orderLookupSelectOptions,
  isAuditPermissionError,
  isRowExpandable,
} from './list';

function event(overrides: Partial<AuditLogEventDto> = {}): AuditLogEventDto {
  return {
    auditId: 'a1',
    event: 'org.direction_head_added',
    entityType: 'direction',
    entityId: '5',
    entityName: null,
    entityDetailNumber: null,
    userId: 1,
    username: 'admin',
    role: 'admin',
    source: 'backend-org-command',
    relatedOrderId: null,
    relatedOrderName: null,
    relatedClientId: null,
    relatedClientName: null,
    relatedPaymentId: null,
    relatedDeadlineId: null,
    relatedProductionEventId: null,
    relatedUserId: null,
    relatedEntities: [],
    statusField: null,
    statusId: null,
    statusName: null,
    statusCode: null,
    stageCode: null,
    requestId: 'req1',
    ip: null,
    userAgent: null,
    before: null,
    after: null,
    diff: null,
    metadata: null,
    createdAt: '2026-06-15T10:00:00.000Z',
    ...overrides,
  };
}

describe('buildAuditQuery', () => {
  it('includes role and relatedUserId filters', () => {
    const q = buildAuditQuery({ role: 'admin', relatedUserId: 158 }, 50);
    expect(q).toMatchObject({
      page: 1,
      pageSize: 50,
      role: 'admin',
      relatedUserId: 158,
    });
  });

  it('converts createdFrom/createdTo Dayjs to ISO strings', () => {
    const from = dayjs('2026-01-01T00:00:00.000Z');
    const to = dayjs('2026-12-31T23:59:59.000Z');
    const q = buildAuditQuery({ createdFrom: from, createdTo: to }, 20);
    expect(q.createdFrom).toBe('2026-01-01T00:00:00.000Z');
    expect(q.createdTo).toBe('2026-12-31T23:59:59.000Z');
  });

  it('omits empty/undefined values', () => {
    const q = buildAuditQuery({ role: '', relatedUserId: undefined }, 50);
    expect(q).toEqual({ page: 1, pageSize: 50 });
  });

  it('maps business-history multi-select filters and RangePicker period', () => {
    const from = dayjs('2026-01-01T00:00:00.000Z');
    const to = dayjs('2026-01-02T00:00:00.000Z');
    const q = buildAuditQuery(
      {
        events: ['orders.update', 'payments.create'],
        orderIds: [2678],
        participantUserIds: [7, 8],
        createdRange: [from, to],
      },
      50,
      'business',
    );
    expect(q).toEqual({
      page: 1,
      pageSize: 50,
      scope: 'business',
      events: ['orders.update', 'payments.create'],
      orderIds: [2678],
      participantUserIds: [7, 8],
      createdFrom: '2026-01-01T00:00:00.000Z',
      createdTo: '2026-01-02T00:00:00.000Z',
    });
  });
});

describe('isAuditPermissionError', () => {
  it('recognizes ApiError 401 and 403 by status', () => {
    expect(isAuditPermissionError(new ApiError({ code: 'AUTH_REQUIRED', message: 'Unauthorized', status: 401 }))).toBe(true);
    expect(isAuditPermissionError(new ApiError({ code: 'PERMISSION_DENIED', message: 'Forbidden', status: 403 }))).toBe(true);
  });

  it('rejects other statuses and legacy statusCode-shaped objects', () => {
    expect(isAuditPermissionError(new ApiError({ code: 'ORDER_NOT_FOUND', message: 'Not found', status: 404 }))).toBe(false);
    expect(isAuditPermissionError({ statusCode: 403 })).toBe(false);
  });
});

describe('Journals source guards', () => {
  it('keeps a single journals page with business history and technical audit tabs', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'list.tsx'), 'utf8');

    expect(source).toContain("className=\"journals-top-tabs\"");
    expect(source).toContain("label: 'История бизнеса'");
    expect(source).toContain("label: 'Технический аудит'");
    expect(source).toContain("className=\"technical-audit-tabs\"");
    expect(source).toContain("label: 'Действия ERP'");
    expect(source).toContain("label: 'Telegram-бот'");
  });

  it('keeps business history filters visible, scoped and multi-select based', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'list.tsx'), 'utf8');

    expect(source).toContain("mode === 'business-history'");
    expect(source).toContain("scope: 'business'");
    expect(source).toContain('DatePicker.RangePicker');
    expect(source).toContain('name="events"');
    expect(source).toContain('name="orderIds"');
    expect(source).toContain('name="participantUserIds"');
    expect(source.match(/mode="multiple"/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('does not expose technical view controls in business history mode', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'list.tsx'), 'utf8');

    expect(source).toContain('!businessHistoryMode && (');
    expect(source).toContain("businessHistoryMode || viewMode === 'readable'");
    expect(source).toContain("businessHistoryMode ? 'Нет записей истории бизнеса' : 'Нет записей аудита'");
  });
});

describe('RelatedIds', () => {
  it('shows the cutting number and ID before the related orders in either presentation', () => {
    const record = event({ event: 'cut_job.deleted', entityType: 'cut_job', entityId: '912',
      metadata: { cutJobDisplayNumber: 'В-27', cutJobName: 'Тест раскрой' },
      relatedOrderId: 42, relatedOrderName: '2728' });
    for (const Component of [ReadableAuditEvent, AuditPrimaryEntity]) {
      const html = renderToString(<Component record={record} />);
      expect(html).toContain('Задание на раскрой №В-27 (ID: 912)');
    }
    const html = renderToString(<ReadableAuditEvent record={record} />);
    expect(html.indexOf('Задание на раскрой №В-27')).toBeLessThan(html.indexOf('Заказ 2728'));
    expect(html).toContain('Удалено задание на раскрой');
  });
  it('renders a related user tag by name, never by id', () => {
    const named = renderToString(<RelatedIds record={event({ relatedUserId: 158, relatedUserName: 'Алиса Иванова' })} />);
    expect(named).toContain('Пользователь');
    expect(named).toContain('Алиса Иванова');
    expect(named).not.toContain('158');
    expect(named).toContain('ant-tag-cyan');
    const unnamed = renderToString(<RelatedIds record={event({ relatedUserId: 158 })} />);
    expect(unnamed).toContain('—');
    expect(unnamed).not.toContain('158');
  });

  it('names a task board handoff entity by its label only', () => {
    const html = renderToString(<AuditPrimaryEntity record={event({ entityType: 'auth_handoff', entityId: '77' })} />);
    expect(html).toContain('Вход на доску задач');
    expect(html).not.toContain('77');
  });

  it('renders order, client and detail labels with names and position numbers', () => {
    const html = renderToString(
      <RelatedIds
        record={event({
          relatedOrderId: 11472,
          relatedOrderName: '2729',
          relatedClientId: 55,
          relatedClientName: 'Иван Петров',
          relatedEntities: [{ entityType: 'order_detail', entityId: 1001, detailNumber: 3 }],
        })}
      />
    );

    expect(html).toContain('Заказ 2729 (#11472)');
    expect(html).toContain('Клиент Иван Петров (#55)');
    expect(html).toContain('Деталь №3 (#1001)');
  });

  it('renders a dash when no related ids are present', () => {
    const html = renderToString(<RelatedIds record={event()} />);
    expect(html).toContain('—');
    expect(html).not.toContain('Пользователь #');
  });
});

describe('isRowExpandable', () => {
  it('is true when only stage_code is present (matches ContextBlock visibility)', () => {
    expect(isRowExpandable(event({ stageCode: 'S3' }))).toBe(true);
  });
  it('is true when only status_name/status_code are present', () => {
    expect(isRowExpandable(event({ statusName: 'Готов', statusCode: 'READY' }))).toBe(true);
  });
  it('is true on ip/userAgent or JSON blobs', () => {
    expect(isRowExpandable(event({ ip: '10.0.0.1' }))).toBe(true);
    expect(isRowExpandable(event({ after: { a: 1 } }))).toBe(true);
  });
  it('is false when nothing expandable is present', () => {
    expect(isRowExpandable(event())).toBe(false);
  });
});

describe('ContextBlock', () => {
  it('renders status, ip and user_agent dimensions', () => {
    const html = renderToString(
      <ContextBlock
        record={event({
          statusField: 'order_status',
          statusName: 'Готов к выдаче',
          statusCode: 'READY',
          stageCode: 'S3',
          ip: '10.0.0.5',
          userAgent: 'Mozilla/5.0',
        })}
      />
    );
    expect(html).toContain('status_name');
    expect(html).toContain('Готов к выдаче');
    expect(html).toContain('ip');
    expect(html).toContain('10.0.0.5');
    expect(html).toContain('user_agent');
    expect(html).toContain('Mozilla/5.0');
  });

  it('renders nothing when no context dimensions are present', () => {
    const html = renderToString(<ContextBlock record={event()} />);
    expect(html).toBe('');
  });
});

describe('ReadableAuditEvent', () => {
  it('renders a non-technical status-change description with actor and before/after values', () => {
    const html = renderToString(
      <ReadableAuditEvent
        record={event({
          event: 'orders.status_change',
          relatedOrderId: 42,
          relatedOrderName: '2728',
          statusField: 'orderStatus',
          statusId: 2,
          statusName: 'Готов к выдаче',
          before: { orderStatusId: 1 },
          after: { orderStatusId: 2, orderStatusName: 'Готов к выдаче' },
          diff: { orderStatusId: { before: 1, after: 2 } },
        })}
      />
    );

    expect(html).toContain('Изменён статус заказа');
    expect(html).toContain('Кем:');
    expect(html).toContain('admin (admin)');
    expect(html).toContain('Статус заказа');
    expect(html).toContain('#1');
    expect(html).toContain('Готов к выдаче');
    expect(html).not.toContain('Request ID');
    expect(html).not.toContain('req1');
  });
});

it('renders a Corel access audit by name and order number only', () => {
  const record = event({ entityType: 'corel_connection', entityId: 'private-trace', event: 'corel.read.authorized',
    username: 'constructor', userId: 96887, relatedOrderId: 78789, relatedOrderName: 'П-023', relatedEntities: [] });
  const html = renderToString(<><AuditPrimaryEntity record={record} /><RelatedIds record={record} /></>);
  expect(html).toContain('Подключение CorelDRAW');
  expect(html).toContain('П-023');
  expect(html).not.toMatch(/private-trace|96887|78789/);
});

it('keeps audit keys out of request details and user and order filter labels', () => {
  const record = event({ entityType: 'corel_connection', requestId: 'req_private' });
  expect(renderToString(<AuditRequestInfo record={record} />)).toBe('');
  const people = [{ userId: 12345, username: 'Ирина', role: 'manager' }];
  expect(userSelectOptions(people)[0].label).toBe('Ирина · manager');
  expect(participantLookupSelectOptions(people)[0].label).toBe('Ирина · manager');
  expect(orderLookupSelectOptions([{ orderId: 45678, orderName: 'П-023' }])[0].label).toBe('Заказ П-023');
});

it('displays the drawing export without technical ids in either mode', () => {
  const record=event({entityType:'cad_sheet_drawing',entityId:'private-id',event:'cad.sheet_drawing.downloaded',
    requestId:'private-request',username:null,userId:96887,relatedOrderId:78789,statusCode:'tools',metadata:{itemCount:3}});
  const html=renderToString(<><ReadableAuditEvent record={record}/><AuditPrimaryEntity record={record}/><RelatedIds record={record}/><AuditRequestInfo record={record}/></>);
  expect(html).toContain('DXF по фрезам и параметрам');
  expect(html).not.toMatch(/private|96887|78789/);
});

it.each(['cad_sheet_binding', 'cad_sheet_binding_import'])('shows %s in both journal modes without internal keys', entityType => {
  const record=event({ entityType, entityId:'private-trace', event:entityType.endsWith('import')?'cad.sheet_binding.imported':'cad.sheet_binding.updated',
    requestId:'private-request', username:null, userId:96887, relatedOrderId:78789, relatedOrderName:'П-023', metadata:{millingId:88776,position:2},
    relatedEntities:[{entityType:'order_detail',entityId:88767}] as AuditLogEventDto['relatedEntities'] });
  const html=renderToString(<><ReadableAuditEvent record={record}/><AuditPrimaryEntity record={record}/><RelatedIds record={record}/><AuditRequestInfo record={record}/></>);
  expect(html).toContain('П-023');
  expect(html).not.toMatch(/private|96887|78789|88776|88767/);
  expect(renderToString(<AuditPrimaryEntity record={{...record,relatedOrderName:null}}/>)).not.toContain('78789');
});

it.each(['cnc.chat_signal.reaction_observed', 'cnc.chat_signal.reaction_changed_observed', 'cnc.chat_signal.role_unknown'])(
  'shows %s in both journal modes without chat, message and request ids', (name) => {
    const record = event({ entityType: 'cnc_chat_message', entityId: '-100292:78789', event: name, requestId: 'private-request',
      username: null, userId: 96887, metadata: { reactions: ['💯'], changes: [{ before: null, after: ['💯'] }] },
      relatedEntities: [{ entityType: 'cnc_chat_sawn_signal', entityId: 88767 }] as AuditLogEventDto['relatedEntities'] });
    const html = renderToString(<><ReadableAuditEvent record={record} /><AuditPrimaryEntity record={record} /><RelatedIds record={record} /><AuditRequestInfo record={record} /></>);
    expect(html).toContain('Сообщение чата CNC');
    expect(html).toContain('неизвестно');
    expect(html).toContain('💯');
    expect(html).not.toMatch(/private|96887|78789|88767|100292|cnc_chat/);
  });
