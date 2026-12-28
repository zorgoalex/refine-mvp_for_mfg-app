import React from 'react';
import { Layout, Skeleton } from 'antd';
import { useLocation } from 'react-router-dom';
import { AppFooter } from '../../components/AppFooter';
import { GlobalTableTopScrollbars } from '../../components/GlobalTableTopScrollbars';
import { KeepAliveOutlet } from '../../components/workspace/KeepAliveOutlet';
import { CadViewportContext, useCadSidebar } from './cadViewport';
import { PersistentMdfBoardHost } from '../../components/workspace/PersistentMdfBoardHost';
import { FrontendVersionNotice } from '../../components/FrontendVersionNotice';
import { authSession } from '../../api/authSession';
import { featureFlags } from '../../config/featureFlags';
import {
  isTabletTier,
  SHORT_TABLET_LANDSCAPE_VIEWPORT_QUERY,
  useDeviceTier,
} from '../../hooks/useDeviceTier';
import { authStorage } from '../../utils/auth';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useSidebarCollapsedPreference } from '../../hooks/useSidebarCollapsedPreference';
import { useTabSync } from '../../hooks/useTabSync';
import { useWorkspaceTabNames } from '../../hooks/useWorkspaceTabNames';
import { useGlobalUnloadGuard } from '../../hooks/useTabDirty';
import { useUiVariant } from '../../ui-variant/UiVariantProvider';
import { EvolutionAirNavigation } from './EvolutionAirNavigation';
import { EvolutionHeader } from './EvolutionHeader';
import { EvolutionHeaderUtilities } from './EvolutionHeaderUtilities';
import { WorkbenchMobileTabBar } from './WorkbenchMobileTabBar';
import { WorkbenchKbarRecordSearch } from './WorkbenchKbarRecordSearch';
import { EvolutionMobileNavigation } from './EvolutionMobileNavigation';
import { EvolutionSider } from './EvolutionSider';
import { EvolutionTabletNavigation } from './EvolutionTabletNavigation';
import { EvolutionWorkspaceTabs } from './EvolutionWorkspaceTabs';
import { WorkbenchReferenceRail } from './WorkbenchReferenceRail';
import { nextTabletHeaderCompactState } from './tabletHeaderScroll';
import { resolveModernRouteFamily, resolveOperationalPageKind } from './tabletRouteFamily';
import '../styles/evolution.css';
import '../../ui-operational/operational.css';
import '../styles/tablet.css';
import '../styles/workbench.css';
import '../styles/workbench-orders.css';
import '../styles/workbench-calendar.css';
import '../styles/workbench-cut.css';
import '../styles/workbench-board.css';
import '../styles/workbench-procurement.css';
import '../styles/workbench-payments.css';
import '../styles/workbench-lists.css';
import '../styles/workbench-stock.css';
import '../styles/workbench-refs.css';
import '../styles/workbench-config.css';
import '../styles/workbench-bazis.css';
import '../styles/workbench-scan.css';
import '../styles/workbench-audit.css';
import '../styles/workbench-profile.css';
import '../styles/workbench-mobile.css';

const EvolutionRouteSkeleton: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    aria-label="Загрузка страницы"
    aria-busy="true"
    style={{ minHeight: 280, padding: 24 }}
  >
    <Skeleton
      active
      title={{ width: '32%' }}
      paragraph={{ rows: 3, width: ['78%', '62%', '48%'] }}
    />
    <div style={{ marginTop: 24 }}>
      <Skeleton
        active
        title={false}
        paragraph={{ rows: 6, width: ['100%', '100%', '94%', '100%', '88%', '72%'] }}
      />
    </div>
  </div>
);

export const EvolutionWorkspaceLayout: React.FC = () => {
  const currentUser = featureFlags.useBackendPermissions ? authSession.getUser() : authStorage.getUser();
  const currentUserId = currentUser?.id;
  const [isNavigationOpen, setIsNavigationOpen] = React.useState(false);
  const [tabletHeaderCompact, setTabletHeaderCompact] = React.useState(false);
  const tabletHeaderScrollTargetRef = React.useRef<HTMLElement | null>(null);
  const [collapsed, setCollapsed] = useSidebarCollapsedPreference(currentUserId, false);
  const deviceTier = useDeviceTier();
  const shortTabletLandscape = useMediaQuery(SHORT_TABLET_LANDSCAPE_VIEWPORT_QUERY);
  const isMobile = deviceTier === 'phone';
  const isTablet = isTabletTier(deviceTier);
  const isTabletLandscape = deviceTier === 'tablet-landscape';
  const isTabletPortrait = deviceTier === 'tablet';
  const { variant } = useUiVariant();
  const location = useLocation();
  const routeFamily = resolveModernRouteFamily(location.pathname);
  const pageKind = resolveOperationalPageKind(location.pathname);
  const forceTabletCompactHeader = isTablet && (
    routeFamily === 'status-board' ||
    routeFamily === 'calendar' ||
    shortTabletLandscape
  );
  const tabletHeaderIsCompact = isTablet && (
    forceTabletCompactHeader || tabletHeaderCompact
  );
  const isCadDesktop = !isMobile && !isTablet && (location.pathname === '/cad' || location.pathname.startsWith('/cad/orders/'));
  const isOperational = (variant === 'line' || variant === 'air') && !isCadDesktop;
  const isAirDesktop = variant === 'air' && !isMobile && !isTablet && !isCadDesktop;
  // «NewLine» on desktop: one top bar — workspace tabs on the left, utilities on the right.
  const isWorkbenchDesktop = variant === 'workbench' && !isMobile && !isTablet;
  const cadSidebar = useCadSidebar(isWorkbenchDesktop && isCadDesktop, collapsed, setCollapsed);
  const effectiveCollapsed = isOperational ? false : cadSidebar.collapsed;
  // «NewLine» on a phone: sections in a bottom tab bar, the full menu behind «Ещё».
  const isWorkbenchPhone = variant === 'workbench' && isMobile;

  // NewLine: the height of the top bar (utilities row + however many rows of tabs) as a CSS variable,
  // for full-height screens (boards) that must end exactly at the bottom of the window.
  const workbenchTopbarRef = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => {
    const root = document.documentElement;
    const bar = workbenchTopbarRef.current;
    if (!isWorkbenchDesktop || !bar) {
      root.style.removeProperty('--wb-chrome-height');
      return undefined;
    }
    const publish = () => root.style.setProperty('--wb-chrome-height', `${Math.round(bar.getBoundingClientRect().height)}px`);
    publish();
    if (typeof ResizeObserver === 'undefined') return () => root.style.removeProperty('--wb-chrome-height');
    const observer = new ResizeObserver(publish);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--wb-chrome-height');
    };
  }, [isWorkbenchDesktop]);

  useTabSync();
  useWorkspaceTabNames();
  useGlobalUnloadGuard();

  React.useEffect(() => {
    tabletHeaderScrollTargetRef.current = null;
    setTabletHeaderCompact(false);
  }, [location.pathname, location.search, deviceTier]);

  React.useEffect(() => {
    if (!isTablet || forceTabletCompactHeader) return undefined;
    const handleWindowScroll = () => {
      const target = document.documentElement;
      setTabletHeaderCompact((current) => {
        if (current && tabletHeaderScrollTargetRef.current !== null && tabletHeaderScrollTargetRef.current !== target) {
          return current;
        }
        const next = nextTabletHeaderCompactState(current, {
          scrollTop: window.scrollY,
          scrollHeight: target.scrollHeight,
          clientHeight: window.innerHeight,
        });
        if (!current && next) tabletHeaderScrollTargetRef.current = target;
        if (current && !next) tabletHeaderScrollTargetRef.current = null;
        return next;
      });
    };
    window.addEventListener('scroll', handleWindowScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleWindowScroll);
  }, [forceTabletCompactHeader, isTablet]);

  const handleTabletScrollCapture: React.UIEventHandler<HTMLElement> = (event) => {
    if (!isTablet || forceTabletCompactHeader || !(event.target instanceof HTMLElement)) return;
    const target = event.target;
    const horizontalOnly = target.matches([
      '.app-table-top-scrollbar',
      '.ant-table-content',
      '.status-board-scrollbar',
      '.status-board-viewport',
    ].join(','));
    if (horizontalOnly) return;
    setTabletHeaderCompact((current) => {
      const owner = tabletHeaderScrollTargetRef.current;
      if (current && owner !== null && owner !== target && owner.isConnected) {
        return current;
      }
      const next = nextTabletHeaderCompactState(current, {
        scrollTop: target.scrollTop,
        scrollHeight: target.scrollHeight,
        clientHeight: target.clientHeight,
      });
      if (!current && next) tabletHeaderScrollTargetRef.current = target;
      if (current && !next) tabletHeaderScrollTargetRef.current = null;
      return next;
    });
  };

  const shellClassName = [
    'evolution-shell',
    `evolution-shell--${variant}`,
    isOperational ? 'evolution-shell--operational' : '',
    effectiveCollapsed && !isAirDesktop ? 'evolution-shell--collapsed' : '',
    isAirDesktop ? 'evolution-shell--air-desktop' : '',
    isTablet ? 'evolution-shell--tablet' : '',
    isWorkbenchDesktop ? 'evolution-shell--topbar' : '',
    isWorkbenchPhone ? 'evolution-shell--wb-phone' : '',
  ].filter(Boolean).join(' ');

  return (
    <Layout
      className={shellClassName}
      data-device-tier={deviceTier}
      data-tablet-header-compact={tabletHeaderIsCompact ? 'true' : 'false'}
    >
      <a className="evolution-skip-link" href="#evolution-main-content">Перейти к содержимому</a>
      {isTabletLandscape ? (
        <EvolutionTabletNavigation onOpenDrawer={() => setIsNavigationOpen(true)} />
      ) : !isMobile && !isTabletPortrait ? (
        isAirDesktop ? (
          <EvolutionAirNavigation />
        ) : (
          <EvolutionSider
            collapsed={effectiveCollapsed}
            onCollapse={cadSidebar.collapse}
            operational={isOperational}
          />
        )
      ) : null}
      <Layout className="evolution-shell__main">
        {isWorkbenchDesktop ? (
          <div className="wb-topbar" ref={workbenchTopbarRef}>
            <EvolutionWorkspaceTabs />
            <div className="wb-topbar__actions">
              <EvolutionHeaderUtilities hideSearch />
            </div>
          </div>
        ) : !isAirDesktop && !isTabletLandscape ? (
          <EvolutionHeader
            onOpenSider={(isMobile && !isWorkbenchPhone) || isTabletPortrait ? () => setIsNavigationOpen(true) : undefined}
            operational={isOperational}
            tablet={isTabletPortrait}
          />
        ) : null}
        <FrontendVersionNotice />
        {variant === 'workbench' ? <WorkbenchKbarRecordSearch /> : null}
        {isWorkbenchDesktop ? null : (!isOperational ? <EvolutionWorkspaceTabs /> : null)}
        <Layout.Content
          className="evolution-shell__content"
          data-modern-route={routeFamily}
          data-operational-page-kind={pageKind}
          data-tablet-header-compact={tabletHeaderIsCompact ? 'true' : 'false'}
          id="evolution-main-content"
          onScrollCapture={handleTabletScrollCapture}
          tabIndex={-1}
        >
          <GlobalTableTopScrollbars />
          {isWorkbenchDesktop ? <WorkbenchReferenceRail /> : null}
          <div className="evolution-screen-frame" data-modern-route={routeFamily}>
            <React.Suspense fallback={<EvolutionRouteSkeleton />}>
              <CadViewportContext.Provider value={cadSidebar.register}>
                <KeepAliveOutlet />
              </CadViewportContext.Provider>
              <PersistentMdfBoardHost fallback={<EvolutionRouteSkeleton />} />
            </React.Suspense>
          </div>
        </Layout.Content>
        <AppFooter />
      </Layout>
      {isWorkbenchPhone ? (
        <WorkbenchMobileTabBar moreOpen={isNavigationOpen} onOpenMore={() => setIsNavigationOpen(true)} />
      ) : null}
      {isMobile || isTablet ? (
        <EvolutionMobileNavigation
          onClose={() => setIsNavigationOpen(false)}
          open={isNavigationOpen}
          tablet={isTablet}
        />
      ) : null}
    </Layout>
  );
};

export default EvolutionWorkspaceLayout;
