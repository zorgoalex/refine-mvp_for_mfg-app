import type { WorkspaceTab } from '../../stores/tabStore';
import { RESOURCE_LABELS, resourceFromPath } from '../../utils/tabLabels';

export interface ErpLink {
  path: string;
  label: string;
}

/** The path of an ERP screen that came from the chat; null for anything else (sign-in pages, other sites). */
export function erpScreenPath(value: unknown, origin: string = window.location.origin): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || !URL.canParse(value, origin)) return null;
  const url = new URL(value, origin);
  const resource = resourceFromPath(url.pathname);
  if (url.origin !== origin || !resource || !Object.hasOwn(RESOURCE_LABELS, resource)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** What a link to the tab says and where it leads; null — there is nothing to show to others yet. */
export function erpLinkOfTab(tab: Pick<WorkspaceTab, 'key' | 'path' | 'label'>): ErpLink | null {
  if (tab.key === '/messenger' || tab.key.endsWith('/create')) return null;
  const label = tab.label.replace(/ · (?:Просмотр|Редактирование)(?= · |$)/, '').trim();
  // the others get the card, not the form with somebody's unsaved work
  const record = /^(\/.+)\/(?:show|edit)\/(\d+)$/.exec(tab.key);
  if (!record) return { path: tab.path, label };
  return {
    path: `${record[1]}/show/${record[2]}`,
    label: record[1] === '/orders' && label !== 'Заказ' ? `Заказ ${label}` : label,
  };
}

/** The link as the chat writes it. */
export function erpLinkMarkdown(link: ErpLink, origin: string = window.location.origin): string {
  const label = link.label.replace(/[\\[\]*_~`<>|]/g, '\\$&');
  return `[${label}](${new URL(link.path, origin).href.replace(/[()[\]]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)})`;
}
