import React, { useRef } from 'react';
import { Select, type SelectProps } from 'antd';
import { optionsWithChosen } from '../../query/orderMillingFilter';

/** The backend accepts at most this many values of one filter (MAX_DETAIL_FILTER_IDS of the orders controller). */
export const MAX_DETAIL_FILTER_VALUES = 200;

export const detailFilterRules = [
  { type: 'array' as const, max: MAX_DETAIL_FILTER_VALUES, message: `Не больше ${MAX_DETAIL_FILTER_VALUES} значений` },
];

/**
 * Orders filter by a reference (client, author, a property of a detail): the captions follow the chosen value itself —
 * applied or not yet — so an id is never shown. Names already seen are kept: a server search replaces the options, not the chosen captions.
 */
export const NamedFilterSelect: React.FC<SelectProps> = ({ options, value, ...props }) => {
  const seen = useRef(new Map<number, string>());
  for (const option of options ?? []) {
    if (typeof option.label === 'string' && option.label.trim() !== '') seen.current.set(Number(option.value), option.label);
  }
  return (
    <Select
      {...props}
      value={value}
      options={optionsWithChosen(options, value, seen.current)}
      allowClear
      showSearch
      filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.trim().toLowerCase())}
    />
  );
};

/** The same with several values: milling, material, film. */
export const DetailFilterSelect: React.FC<SelectProps> = (props) => <NamedFilterSelect {...props} mode="multiple" />;
