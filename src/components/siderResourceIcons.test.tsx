import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { SIDER_RESOURCE_ICONS } from './siderResourceIcons';

const NAVIGATION_RESOURCES = [
  'orders_view',
  'calendar',
  'scan',
  'groups',
  'projects',
  'cut-jobs',
  'bazis-cut-sets',
  'bazis',
  'bazis_saw_orders',
  'ldsp_board',
  'label_print',
  'task_board',
  'clients',
  'clients_analytics_view',
  'suppliers',
  'vendors',
  'payments',
  'payments_view',
  'films',
  'materials',
  'order_resource_requirements',
  'onec_purchase_documents',
  'film_types',
  'units',
  'material_types',
  'edge_types',
  'milling_types',
  'extra_resources',
  'catalog_items',
  'order_statuses',
  'payment_statuses',
  'production_statuses',
  'requisition_statuses',
  'resource_requirements_statuses',
  'workshops',
  'work_centers',
  'payment_types',
  'transaction_direction',
  'material_transaction_types',
  'employees',
  'users',
  'movements_statuses',
  'order_workshops',
  'doweling_orders_view',
  'configuration',
  'audit',
  'sheet_material_types',
  'onec',
  'integrations',
] as const;

describe('SIDER_RESOURCE_ICONS', () => {
  it.each(NAVIGATION_RESOURCES)('provides a semantic icon for %s', (resource) => {
    expect(SIDER_RESOURCE_ICONS[resource]).toBeTruthy();
  });

  it('uses different icons for regular cut and Bazis cut', () => {
    const cutIcon = SIDER_RESOURCE_ICONS['cut-jobs'] as ReactElement;
    const bazisCutIcon = SIDER_RESOURCE_ICONS['bazis-cut-sets'] as ReactElement;

    expect(cutIcon.type).not.toBe(bazisCutIcon.type);
  });
});
