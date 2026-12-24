import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataProvider } from '@refinedev/core';

/**
 * The 1C link of the film on the edit page, read apart from the form: refetching the record of the form resets every
 * unsaved field, while the link changes by its own command (or when 1C answers in the middle of the editing).
 */
export function useFilmOnecLink(filmId: number | null | undefined, loadedRef: string | null | undefined) {
  const dataProvider = useDataProvider();
  const [fresh, setFresh] = useState<{ filmId: number; ref: string | null } | null>(null);
  const current = useRef(filmId);
  current.current = filmId;
  // A record loaded anew (another film, a saved form) is newer than what was read here.
  useEffect(() => { setFresh(null); }, [filmId, loadedRef]);

  /**
   * `known` — the link the command has just made; without it the film is read again. An answer that comes after the page
   * has moved to another film says nothing about that film.
   */
  const refresh = useCallback(async (known?: string) => {
    if (!filmId) return;
    if (known) {
      if (current.current === filmId) setFresh({ filmId, ref: known });
      return;
    }
    try {
      const { data } = await dataProvider().getOne({ resource: 'films', id: filmId, meta: { idColumnName: 'film_id' } });
      if (current.current === filmId) setFresh({ filmId, ref: (data as { ref_key_1c?: string | null }).ref_key_1c ?? null });
    } catch {
      // The link is only shown here: the next opening of the page reads it.
    }
  }, [dataProvider, filmId]);

  return { ref: fresh && fresh.filmId === filmId ? fresh.ref : loadedRef ?? null, refresh };
}
