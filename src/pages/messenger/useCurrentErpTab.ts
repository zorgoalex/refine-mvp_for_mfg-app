import { useLocation } from 'react-router-dom';
import { useTabStore, type WorkspaceTab } from '../../stores/tabStore';
import { resolveTabLabel } from '../../utils/tabLabels';

/** The screen that is open now, also before it gets a tab of its own. */
export function useCurrentErpTab(): Pick<WorkspaceTab, 'key' | 'path' | 'label'> {
  const { pathname, search } = useLocation();
  const tab = useTabStore((state) => state.tabs.find(({ key }) => key === pathname));
  return tab ?? { key: pathname, path: `${pathname}${search}`, label: resolveTabLabel(pathname) };
}
