import React from 'react';
import { Select, type SelectProps } from 'antd';
import { millingTypeOptions } from '../../query/orderMillingFilter';

/** «Фрезеровка» of the orders filters: the captions follow the chosen value itself, so an id is never shown. */
export const MillingTypeFilterSelect: React.FC<SelectProps> = ({ options, value, ...props }) => (
  <Select
    {...props}
    value={value}
    options={millingTypeOptions(options, value)}
    onSearch={undefined}
    mode="multiple"
    allowClear
    showSearch
    maxTagCount="responsive"
    placeholder="Есть деталь с фрезеровкой"
    filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
  />
);
