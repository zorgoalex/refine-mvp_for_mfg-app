import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFilmOnecLink } from './useFilmOnecLink';

const getOne = vi.hoisted(() => vi.fn());
const provider = vi.hoisted(() => () => ({ getOne }));
vi.mock('@refinedev/core', () => ({ useDataProvider: () => provider }));

let link: ReturnType<typeof useFilmOnecLink>;
const Probe: React.FC<{ filmId: number; loaded: string | null }> = ({ filmId, loaded }) => { link = useFilmOnecLink(filmId, loaded); return null; };
const mount = async (filmId: number, loaded: string | null) => {
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<Probe filmId={filmId} loaded={loaded} />); });
  return renderer;
};

describe('the 1C link on the film edit page', () => {
  beforeEach(() => getOne.mockReset());

  it('a manual link is shown at once, without reading the record of the form', async () => {
    await mount(7, null);
    await act(async () => { await link.refresh('ref-a'); });
    expect(link.ref).toBe('ref-a');
    expect(getOne).not.toHaveBeenCalled();
  });

  it('a creation finished by 1C is read apart from the form', async () => {
    getOne.mockResolvedValue({ data: { film_id: 7, ref_key_1c: 'ref-b' } });
    await mount(7, null);
    await act(async () => { await link.refresh(); });
    expect(getOne).toHaveBeenCalledWith(expect.objectContaining({ resource: 'films', id: 7 }));
    expect(link.ref).toBe('ref-b');
  });

  it('a manual link of the previous film that ends after the page moved on is not shown on the next one', async () => {
    const renderer = await mount(7, null);
    const ofPrevious = link.refresh; // the callback the pending «Связать» of film 7 holds
    await act(async () => { renderer.update(<Probe filmId={8} loaded={null} />); });
    await act(async () => { await ofPrevious('ref-7'); });
    expect(link.ref).toBeNull();
    await act(async () => { await link.refresh('ref-8'); });
    expect(link.ref).toBe('ref-8');
  });

  it('an answer about another film is dropped; a newly loaded record wins; a failed read keeps what is shown', async () => {
    let done!: (value: unknown) => void;
    getOne.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
    const renderer = await mount(7, null);
    const pending = link.refresh();
    await act(async () => { renderer.update(<Probe filmId={8} loaded="ref-8" />); });
    await act(async () => { done({ data: { ref_key_1c: 'ref-7' } }); await pending; });
    expect(link.ref).toBe('ref-8');
    getOne.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { await link.refresh(); });
    expect(link.ref).toBe('ref-8');
  });
});
