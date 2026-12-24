import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useStoredChoice } from './useStoredChoice';

type Size = 'normal' | 'large';
const SIZES: Array<{ value: Size }> = [{ value: 'normal' }, { value: 'large' }];

let choice: Size | null = null;
let update: (value: Size) => void = () => undefined;

function Probe(props: { userId?: string }) {
  [choice, update] = useStoredChoice<Size>('erp.test.size', props.userId, SIZES, 'normal');
  return null;
}

describe('useStoredChoice', () => {
  const stored = new Map<string, string>();
  let renderer: ReactTestRenderer | null = null;

  const show = (userId?: string) => act(() => {
    if (renderer) renderer.update(<Probe userId={userId} />);
    else renderer = create(<Probe userId={userId} />);
  });

  const stubStorage = (localStorage: Pick<Storage, 'getItem' | 'setItem'>) =>
    vi.stubGlobal('window', { localStorage });

  beforeEach(() => {
    stubStorage({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, value); },
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    stored.clear();
    vi.unstubAllGlobals();
  });

  it('reads and writes the choice under the key of the user', () => {
    stored.set('erp.test.size.7', 'large');
    show('7');
    expect(choice).toBe('large');

    act(() => update('normal'));
    expect(choice).toBe('normal');
    expect([...stored]).toEqual([['erp.test.size.7', 'normal']]);
  });

  it('reads again when the user changes', () => {
    stored.set('erp.test.size.7', 'large');
    show('7');
    show('8');
    expect(choice).toBe('normal');

    show('7');
    expect(choice).toBe('large');
  });

  it('uses the anonymous key without a user and ignores an unknown stored value', () => {
    stored.set('erp.test.size.anonymous', 'huge');
    show();
    expect(choice).toBe('normal');

    act(() => update('large'));
    expect(stored.get('erp.test.size.anonymous')).toBe('large');
  });

  it('keeps the choice in memory when the browser storage is blocked', () => {
    const blocked = () => { throw new Error('storage is blocked'); };
    stubStorage({ getItem: blocked, setItem: blocked });
    show('7');
    expect(choice).toBe('normal');

    act(() => update('large'));
    expect(choice).toBe('large');
  });
});
