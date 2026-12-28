import { describe, expect, it } from 'vitest';
import { erpLinkMarkdown, erpLinkOfTab, erpScreenPath } from './erpLinks';

const ORIGIN = 'https://erp.example.test';
const tab = (key: string, label: string, path = key) => ({ key, path, label });

describe('links to ERP screens', () => {
  it('opens only screens of the ERP', () => {
    expect(erpScreenPath('/orders/show/5?highlightDetail=7#a', ORIGIN)).toBe('/orders/show/5?highlightDetail=7#a');
    expect(erpScreenPath('/procurement/onec-documents/show/3', ORIGIN)).toBe('/procurement/onec-documents/show/3');
    for (const value of ['//evil.test/orders', '/\\evil.test/orders', 'https://evil.test/orders', '/login', '/auth/workos/callback?code=1',
      '/constructor', '/', 'javascript:alert(1)', undefined, 5]) {
      expect(erpScreenPath(value, ORIGIN)).toBeNull();
    }
  });

  it('names the record and leads to its card, not to the form', () => {
    expect(erpLinkOfTab(tab('/orders/edit/5', '3087', '/orders/edit/5?tab=finance'))).toEqual({ path: '/orders/show/5', label: 'Заказ 3087' });
    expect(erpLinkOfTab(tab('/orders/show/5', 'Заказ'))).toEqual({ path: '/orders/show/5', label: 'Заказ' });
    expect(erpLinkOfTab(tab('/clients/show/2', 'Клиенты · Просмотр · Магазин #12'))).toEqual({ path: '/clients/show/2', label: 'Клиенты · Магазин #12' });
    expect(erpLinkOfTab(tab('/calendar', 'Календарь', '/calendar?week=2'))).toEqual({ path: '/calendar?week=2', label: 'Календарь' });
  });

  it('has no link to the chat itself and to a record that is not saved yet', () => {
    expect(erpLinkOfTab(tab('/messenger', 'Чат'))).toBeNull();
    expect(erpLinkOfTab(tab('/orders/create', 'Новый заказ'))).toBeNull();
  });

  it('writes a link the text around it cannot break', () => {
    expect(erpLinkMarkdown({ path: '/orders?a=(1)&b[0]=2', label: 'ООО [Лес] *' }, ORIGIN))
      .toBe('[ООО \\[Лес\\] \\*](https://erp.example.test/orders?a=%281%29&b%5B0%5D=2)');
  });
});
