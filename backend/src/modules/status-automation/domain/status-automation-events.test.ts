import { describe, expect, it } from 'vitest';
import {
  getEventDescriptor,
  STATUS_AUTOMATION_EVENTS,
} from './status-automation-events';

const expectedEventTypes = [
  'message.signal_detected',
  'payment.created',
  'order.payment_status_changed',
  'order.created',
  'order.updated',
  'order.planned_completion_date_changed',
  'order.status_changed',
  'order.production_status_changed',
  'mdf.order_machine_files_present',
  'mdf.board.completed',
  'mdf.board.baths',
  'mdf.board.baths_ready',
  'mdf.board.baths_laminated',
  'ldsp.saw_order.label_printed',
  'ldsp.saw_order.sawn',
] as const;

const baseConditions = [
  'currentOrderStatusIn',
  'currentOrderStatusNotIn',
  'currentPaymentStatusIn',
  'currentPaymentStatusNotIn',
  'currentProductionStatusIn',
  'currentProductionStatusNotIn',
  'anyProductionStatusIn',
  'paidShareGte',
  'orderSourceIn',
] as const;

const actionTypes = [
  'change_order_status',
  'change_production_status',
  'change_details_production_status',
] as const;

describe('status automation event catalog', () => {
  it('contains exactly the supported events', () => {
    expect(STATUS_AUTOMATION_EVENTS).toHaveLength(expectedEventTypes.length);
    expect(STATUS_AUTOMATION_EVENTS.map((descriptor) => descriptor.eventType)).toEqual(
      expectedEventTypes,
    );
  });

  it('exposes unique event types, groups, and user-facing descriptions', () => {
    expect(new Set(STATUS_AUTOMATION_EVENTS.map((descriptor) => descriptor.eventType)).size).toBe(expectedEventTypes.length);
    for (const descriptor of STATUS_AUTOMATION_EVENTS) {
      expect(['order', 'dates', 'statuses', 'payments', 'production', 'messages']).toContain(descriptor.group);
      expect(descriptor.description.trim().length).toBeGreaterThan(10);
    }
    expect(getEventDescriptor('order.planned_completion_date_changed')).toMatchObject({
      group: 'dates',
      title: 'Изменилась плановая дата готовности',
    });
    expect(getEventDescriptor('mdf.order_machine_files_present')).toMatchObject({
      group: 'production',
      title: 'Файлы заказа на станке',
    });
  });

  it('allows firstPaymentOnly only for payment.created', () => {
    expect(getEventDescriptor('payment.created')?.allowedConditions).toContain(
      'firstPaymentOnly',
    );
    expect(getEventDescriptor('order.status_changed')?.allowedConditions).not.toContain(
      'firstPaymentOnly',
    );
  });

  it('allows signalCodeIn only for incoming signals', () => {
    for (const descriptor of STATUS_AUTOMATION_EVENTS) {
      expect(descriptor.allowedConditions.includes('signalCodeIn')).toBe(
        descriptor.eventType === 'message.signal_detected',
      );
    }
  });

  it('exposes all base conditions and actions for every event', () => {
    // Saw-order events have no ERP order: their own test is below.
    for (const descriptor of STATUS_AUTOMATION_EVENTS.filter((item) => !item.eventType.startsWith('ldsp.'))) {
      expect(descriptor.allowedConditions).toEqual(expect.arrayContaining(baseConditions));
      expect(descriptor.allowedConditions).toHaveLength(
        baseConditions.length + (
          descriptor.eventType === 'payment.created' || descriptor.eventType === 'order.status_changed' || descriptor.eventType === 'message.signal_detected'
            ? 1
            : 0
        ),
      );
      expect(descriptor.allowedActions).toEqual(expect.arrayContaining(
        descriptor.eventType.startsWith('mdf.') ? ['change_details_production_status']
          : descriptor.eventType === 'order.production_status_changed'
            ? ['change_order_status', 'map_production_status_to_order_status', 'clear_details_production_status'] : actionTypes,
      ));
      if (descriptor.eventType.startsWith('mdf.')) {
        expect(descriptor.allowedActions).toEqual(['change_details_production_status']);
      }
    }
    expect(getEventDescriptor('payment.created')?.allowedActions).toHaveLength(4);
    expect(getEventDescriptor('order.status_changed')?.allowedActions).toContain(
      'map_order_status_to_details_production_status',
    );
    expect(getEventDescriptor('order.status_changed')?.allowedActions).not.toContain(
      'map_production_status_to_order_status',
    );
    expect(getEventDescriptor('order.production_status_changed')?.allowedActions).toEqual([
      'change_order_status', 'map_production_status_to_order_status', 'clear_details_production_status',
    ]);
  });

  it('looks up known events and returns null for unknown events', () => {
    expect(getEventDescriptor('payment.created')).toEqual(
      expect.objectContaining({ eventType: 'payment.created' }),
    );
    expect(getEventDescriptor('nope')).toBeNull();
  });

  it('saw-order events take no conditions of an ERP order and only move the card of the «ЛДСП-работы» board', () => {
    for (const eventType of ['ldsp.saw_order.label_printed', 'ldsp.saw_order.sawn']) {
      expect(getEventDescriptor(eventType)).toMatchObject({ group: 'production', allowedConditions: [], allowedActions: ['move_ldsp_board_card'] });
    }
    expect(STATUS_AUTOMATION_EVENTS.filter((descriptor) => descriptor.allowedActions.includes('move_ldsp_board_card'))
      .map((descriptor) => descriptor.eventType)).toEqual(['ldsp.saw_order.label_printed', 'ldsp.saw_order.sawn']);
  });
});
