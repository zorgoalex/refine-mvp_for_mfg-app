import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const selectProps = vi.fn();
vi.mock('antd', () => ({ Select: (props: Record<string, unknown>) => { selectProps(props); return null; } }));

import { DetailFilterSelect, NamedFilterSelect } from './DetailFilterSelect';

/** The select takes the caption of a chosen value (tag and aria-live text) from the option with this value. */
const captionOfChosen = (options: { value: number; label: string }[] | undefined) => {
  renderToStaticMarkup(<DetailFilterSelect value={[7341]} options={options} />);
  const props = selectProps.mock.calls[0][0] as { value: number[]; options: { value: number; label: string }[] };
  return props.options.find((option) => option.value === props.value[0])?.label;
};

describe('DetailFilterSelect', () => {
  beforeEach(() => selectProps.mockReset());

  it('captions the chosen milling type with its name', () => {
    expect(captionOfChosen([{ value: 7341, label: 'Модерн' }])).toBe('Модерн');
  });

  it.each([['loading or failed', undefined], ['has no such row', []]])('a dash instead of the id when the reference is %s', (_case, options) => {
    expect(captionOfChosen(options)).toBe('—');
  });

  it('single author chosen but not applied: a remounted panel with other search results shows a dash, not the id', () => {
    renderToStaticMarkup(<NamedFilterSelect value={7341} options={[{ value: 7, label: 'ivan' }]} />);
    const props = selectProps.mock.calls[0][0] as { mode?: string; options: { value: number; label: string }[] };
    expect(props.mode).toBeUndefined();
    expect(props.options).toEqual([{ value: 7, label: 'ivan' }, { value: 7341, label: '—' }]);
  });
});
