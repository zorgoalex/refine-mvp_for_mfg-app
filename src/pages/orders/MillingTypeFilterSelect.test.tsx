import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const selectProps = vi.fn();
vi.mock('antd', () => ({ Select: (props: Record<string, unknown>) => { selectProps(props); return null; } }));

import { MillingTypeFilterSelect } from './MillingTypeFilterSelect';

/** The select takes the caption of a chosen value (tag and aria-live text) from the option with this value. */
const captionOfChosen = (options: { value: number; label: string }[] | undefined) => {
  renderToStaticMarkup(<MillingTypeFilterSelect value={[7341]} options={options} />);
  const props = selectProps.mock.calls[0][0] as { value: number[]; options: { value: number; label: string }[] };
  return props.options.find((option) => option.value === props.value[0])?.label;
};

describe('MillingTypeFilterSelect', () => {
  beforeEach(() => selectProps.mockReset());

  it('captions the chosen milling type with its name', () => {
    expect(captionOfChosen([{ value: 7341, label: 'Модерн' }])).toBe('Модерн');
  });

  it.each([['loading or failed', undefined], ['has no such row', []]])('a dash instead of the id when the reference is %s', (_case, options) => {
    expect(captionOfChosen(options)).toBe('—');
  });
});
