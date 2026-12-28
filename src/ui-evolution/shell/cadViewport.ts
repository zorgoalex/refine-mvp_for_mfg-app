import { createContext, useCallback, useState } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';

// Only the active planner registers. A cached tab can release only its own registration.
export const CadViewportContext = createContext<(() => () => void) | null>(null);

export function useCadSidebar(enabled: boolean, preference: boolean, save: (value: boolean) => void) {
  const narrow = useMediaQuery('(max-width: 1440px)');
  const [planner, setPlanner] = useState<{ owner: symbol; manual?: boolean }>();
  const register = useCallback(() => {
    const owner = Symbol();
    setPlanner({ owner });
    return () => setPlanner(current => current?.owner === owner ? undefined : current);
  }, []);
  const local = enabled && planner;
  return {
    register,
    collapsed: local ? local.manual ?? (narrow || preference) : preference,
    collapse(next: boolean) {
      if (local) setPlanner(current => current?.owner === local.owner ? { ...current, manual: next } : current);
      else save(next);
    },
  };
}
