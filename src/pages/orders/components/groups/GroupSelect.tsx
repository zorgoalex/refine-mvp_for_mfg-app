import React, { useEffect, useRef, useState } from 'react';
import { Select } from 'antd';
import type { SelectProps } from 'antd';
import { groupsApi } from '../../../../api/groupsApi';
import type { GroupLookupItem, GroupRef } from '../../../../api/types/groupApi.types';
import { useOrderAsyncReadGuard } from '../../../../query/orderLifecycleQueries';

const groupLabel = (group: { code: string; name: string }) => `${group.code} · ${group.name}`;

/** Options of the select: every chosen group has one — with «—» while its name is unknown, never the internal id. */
export function groupSelectOptions(
  found: ReadonlyArray<{ id: string; code: string; name: string }>,
  chosen: readonly string[],
  names: ReadonlyMap<string, string>,
): { value: string; label: string }[] {
  const merged = new Map(found.map((group) => [group.id, groupLabel(group)]));
  for (const id of chosen) if (!merged.has(id)) merged.set(id, names.get(id) ?? '—');
  return [...merged].map(([value, label]) => ({ value, label }));
}

interface GroupSelectProps extends Omit<SelectProps<string | string[]>, 'options' | 'onSearch'> {
  mode?: 'multiple';
  selectedGroups?: GroupRef[];
}

export const GroupSelect: React.FC<GroupSelectProps> = ({ value, mode, selectedGroups = [], ...props }) => {
  const [search, setSearch] = useState('');
  const readGuard = useOrderAsyncReadGuard(`group-lookup:${search}`);
  const readScopeKey = `${readGuard.authNamespace}|search:${search}`;
  const [itemsState, setItemsState] = useState<{
    scopeKey: string;
    value: GroupLookupItem[];
  } | null>(null);
  const items = itemsState?.scopeKey === readScopeKey ? itemsState.value : [];

  useEffect(() => {
    if (!readGuard.active) return;
    const token = readGuard.capture();
    if (!token) return;
    void groupsApi.lookupGroups({ search, limit: 20 }).then((response) => {
      if (readGuard.isCurrent(token)) {
        setItemsState({ scopeKey: readScopeKey, value: response.data });
      }
    }).catch(() => {
      if (readGuard.isCurrent(token)) {
        setItemsState({ scopeKey: readScopeKey, value: [] });
      }
    });
  }, [readGuard.active, readGuard.capture, readGuard.isCurrent, readScopeKey, search]);

  // Names of the chosen groups: seen in a lookup, or read one by one (a restored filter may hold more than the lookup)
  const chosen = (Array.isArray(value) ? value : value ? [value] : []).map(String);
  const namesGuard = useOrderAsyncReadGuard('group-names');
  const names = useRef({ scope: '', labels: new Map<string, string>(), asked: new Set<string>() });
  const [, showNames] = useState(0);
  if (names.current.scope !== namesGuard.authNamespace) {
    names.current = { scope: namesGuard.authNamespace, labels: new Map(), asked: new Set() };
  }
  const found = [...selectedGroups, ...items];
  for (const group of found) names.current.labels.set(group.id, groupLabel(group));
  const lookupDone = itemsState?.scopeKey === readScopeKey;
  const unnamed = lookupDone ? chosen.filter((id) => !names.current.labels.has(id)).join(',') : '';

  useEffect(() => {
    if (!unnamed || !namesGuard.active) return;
    const token = namesGuard.capture();
    if (!token) return;
    const store = names.current;
    for (const id of unnamed.split(',')) {
      if (store.asked.has(id)) continue;
      store.asked.add(id);
      void groupsApi.getGroup(id).then((group) => {
        store.labels.set(id, groupLabel(group));
        if (namesGuard.isCurrent(token)) showNames((count) => count + 1);
      }).catch(() => undefined); // stays «—»
    }
  }, [namesGuard.active, namesGuard.capture, namesGuard.isCurrent, unnamed]);

  const options = groupSelectOptions(found, chosen, names.current.labels);

  return (
    <Select
      {...props}
      mode={mode}
      value={value}
      options={options}
      allowClear
      showSearch
      filterOption={false}
      onSearch={setSearch}
      placeholder={props.placeholder ?? 'Группа'}
    />
  );
};
