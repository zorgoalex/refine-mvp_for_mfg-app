import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cutApi } from '../../api/cutApi';
import type { CutDetailLastReadyJobRef } from '../../api/types/cutApi.types';
import {
  cutJobReadyAffects,
  subscribeCutJobReady,
} from '../cut/cutJobEvents';
import { useOrderLifecycleReadActive } from '../../query/orderLifecycleQueries';
import { useAuthCacheNamespace } from '../../query/authCacheNamespace';
import {
  recordAppActivityRefreshTrigger,
  useAppActivitySnapshot,
} from '../../performance/appActivityCoordinator';
import { areCutJobLinkMapsEqual, buildCutJobLinkMaps } from './cutColumnHelpers';
import { scheduleOrderRead } from '../../query/orderReadPriority';

interface UseCutDetailLastReadyArgs {
  enabled: boolean;
  active?: boolean;
  detailIds: readonly unknown[];
  embedded?: Pick<CutDetailLastReadyMaps, 'cutJobByDetailId' | 'bathCutJobByDetailId'>;
  orderId?: number | null;
  pollIntervalMs?: number | null;
}

export interface CutDetailLastReadyMaps {
  cutJobByDetailId: Map<number, CutDetailLastReadyJobRef>;
  bathCutJobByDetailId: Map<number, CutDetailLastReadyJobRef>;
  loaded: boolean;
  /** Dependent reads can still show quantities if the compact reference lookup failed. */
  initialReadFailed?: boolean;
  scopeKey: string;
}

const EMPTY_CUT_DETAIL_LAST_READY_MAPS: CutDetailLastReadyMaps = {
  cutJobByDetailId: new Map(),
  bathCutJobByDetailId: new Map(),
  loaded: false,
  scopeKey: '',
};

const LOADED_EMPTY_CUT_DETAIL_LAST_READY_MAPS: CutDetailLastReadyMaps = {
  cutJobByDetailId: new Map(),
  bathCutJobByDetailId: new Map(),
  loaded: true,
  scopeKey: '',
};

export function useCutDetailLastReady({
  enabled,
  active = true,
  detailIds,
  embedded,
  orderId,
  pollIntervalMs,
}: UseCutDetailLastReadyArgs): CutDetailLastReadyMaps {
  const lifecycleReadActive = useOrderLifecycleReadActive();
  const { activationRevision, documentVisible } = useAppActivitySnapshot();
  const authNamespace = useAuthCacheNamespace('cut-detail-last-ready');
  const effectiveActive = active && lifecycleReadActive;
  const effectiveReadActive = effectiveActive && documentVisible;
  const [cutJobMaps, setCutJobMaps] = useState<CutDetailLastReadyMaps>(
    () => EMPTY_CUT_DETAIL_LAST_READY_MAPS,
  );
  const normalizedDetailIds = useMemo(() => normalizeCutDetailIds(detailIds), [detailIds]);
  const detailIdsKey = normalizedDetailIds.join(',');
  const readScopeKey = `${authNamespace}|details:${detailIdsKey}`;
  const ownedReadKey = enabled && effectiveReadActive && normalizedDetailIds.length > 0
    ? readScopeKey
    : '';
  const detailIdsRef = useRef<number[]>(normalizedDetailIds);
  const readScopeKeyRef = useRef(readScopeKey);
  const ownedReadKeyRef = useRef(ownedReadKey);
  const readGenerationRef = useRef(0);
  const orderIdRef = useRef<number | null | undefined>(orderId);
  const enabledRef = useRef(enabled);
  const activeRef = useRef(effectiveActive);
  const requestsByDetailIdsRef = useRef(new Map<string, Promise<void>>());
  const trailingReadyRef = useRef<string | null>(null);
  const pendingEvents = useRef<Set<number> | null>(null);
  const inactiveRef = useRef(false);
  const controllersByRequestRef = useRef(new Map<string, AbortController>());
  const handledActivationRevisionRef = useRef(activationRevision);
  const lastSuccessfulAtRef = useRef(0);

  if (ownedReadKeyRef.current !== ownedReadKey) {
    ownedReadKeyRef.current = ownedReadKey;
    readGenerationRef.current += 1;
  }
  detailIdsRef.current = normalizedDetailIds;
  readScopeKeyRef.current = readScopeKey;
  orderIdRef.current = orderId;
  enabledRef.current = enabled;
  activeRef.current = effectiveReadActive;

  useEffect(() => () => {
    readGenerationRef.current += 1;
    abortOwnedCutReads(requestsByDetailIdsRef.current, controllersByRequestRef.current);
  }, [ownedReadKey]);

  const refresh = useCallback(async (ids: readonly number[] = detailIdsRef.current, afterReady = false): Promise<void> => {
    const detailKey = ids.join(',');
    const requestScopeKey = readScopeKeyRef.current;
    const requestGeneration = readGenerationRef.current;
    const requestKey = currentCutRequestKey(requestScopeKey, requestGeneration);
    if (!enabledRef.current || ids.length === 0) {
      const nextMaps = {
        ...LOADED_EMPTY_CUT_DETAIL_LAST_READY_MAPS,
        scopeKey: requestScopeKey,
      };
      setCutJobMaps((current) => (
        current.loaded
          && current.scopeKey === requestScopeKey
          && areCutJobLinkMapsEqual(current, nextMaps)
          ? current
          : nextMaps
      ));
      return;
    }
    if (!activeRef.current) return;
    const pendingRequest = requestsByDetailIdsRef.current.get(requestKey);
    if (pendingRequest) {
      // Several ready events can arrive during an older GET. Read once after it completes.
      if (afterReady) trailingReadyRef.current = requestKey;
      return pendingRequest;
    }

    const controller = new AbortController();
    const changed = new Set<number>();
    pendingEvents.current = changed;
    let request: Promise<void>;
    request = (async () => {
      try {
        const res = await cutApi.listDetailLastReady([...ids], { signal: controller.signal });
        if (pendingEvents.current === changed && changed.size && res.details.some(({ cutJob, bathCutJob }) =>
          (cutJob && changed.has(cutJob.cutJobId)) || (bathCutJob && changed.has(bathCutJob.cutJobId)))) {
          trailingReadyRef.current = requestKey;
        }
        if (
          controller.signal.aborted
          || trailingReadyRef.current === requestKey
          || !enabledRef.current
          || !activeRef.current
          || detailIdsRef.current.join(',') !== detailKey
          || readScopeKeyRef.current !== requestScopeKey
          || readGenerationRef.current !== requestGeneration
        ) return;
        lastSuccessfulAtRef.current = Date.now();
        const nextMaps = {
          ...buildCutJobLinkMaps(res.details),
          loaded: true,
          scopeKey: requestScopeKey,
        };
        setCutJobMaps((current) => (
          current.loaded
            && current.scopeKey === requestScopeKey
            && areCutJobLinkMapsEqual(current, nextMaps)
            ? current
            : nextMaps
        ));
      } catch (error) {
        if (isAbortError(error) || controller.signal.aborted || trailingReadyRef.current === requestKey || !activeRef.current
          || readScopeKeyRef.current !== requestScopeKey || readGenerationRef.current !== requestGeneration) return;
        // Keep last ready versions visible; focus/event/poll can recover.
        setCutJobMaps((current) => current.scopeKey === requestScopeKey && (current.loaded || current.initialReadFailed)
          ? current
          : { ...EMPTY_CUT_DETAIL_LAST_READY_MAPS, scopeKey: requestScopeKey, initialReadFailed: true });
      } finally {
        if (pendingEvents.current === changed) pendingEvents.current = null;
        if (requestsByDetailIdsRef.current.get(requestKey) === request) {
          requestsByDetailIdsRef.current.delete(requestKey);
        }
        if (controllersByRequestRef.current.get(requestKey) === controller) {
          controllersByRequestRef.current.delete(requestKey);
        }
        if (trailingReadyRef.current === requestKey) {
          trailingReadyRef.current = null;
          if (!controller.signal.aborted && activeRef.current && enabledRef.current
            && readScopeKeyRef.current === requestScopeKey && readGenerationRef.current === requestGeneration) {
            void refresh();
          }
        }
      }
    })();
    requestsByDetailIdsRef.current.set(requestKey, request);
    controllersByRequestRef.current.set(requestKey, controller);
    return request;
  }, []);

  useEffect(() => {
    if (!effectiveReadActive) {
      inactiveRef.current = true;
      return;
    }
    const resumed = inactiveRef.current;
    inactiveRef.current = false;
    if (cutJobMaps.scopeKey === readScopeKey && (cutJobMaps.loaded || cutJobMaps.initialReadFailed)) {
      // Edit has no interval to reconcile events missed while the tab was hidden.
      if (enabled && resumed && pollIntervalMs == null) void refresh();
      return;
    }
    return scheduleOrderRead('after-first-frame', () => {
      void refresh(detailIdsRef.current);
    });
  }, [cutJobMaps.loaded, cutJobMaps.initialReadFailed, cutJobMaps.scopeKey, effectiveReadActive, enabled, pollIntervalMs, readScopeKey, refresh]);

  // Match events against the same links the card displays, including after a failed first read.
  const displayedLinks = cutJobMaps.scopeKey === readScopeKey && cutJobMaps.loaded ? cutJobMaps : embedded;
  useEffect(() => {
    if (!enabled || !effectiveReadActive) return undefined;
    const knownJobs = new Set<number>();
    if (displayedLinks) {
      for (const ref of displayedLinks.cutJobByDetailId.values()) knownJobs.add(ref.cutJobId);
      for (const ref of displayedLinks.bathCutJobByDetailId.values()) knownJobs.add(ref.cutJobId);
    }
    const unsubscribe = subscribeCutJobReady((payload) => {
      pendingEvents.current?.add(payload.cutJobId);
      if (!knownJobs.has(payload.cutJobId) &&
          !cutJobReadyAffects(payload, { detailIds: detailIdsRef.current, orderId: orderIdRef.current })) return;
      void refresh(detailIdsRef.current, true);
    });
    return unsubscribe;
  }, [effectiveReadActive, enabled, refresh, displayedLinks]);

  useEffect(() => {
    if (handledActivationRevisionRef.current === activationRevision) return;
    handledActivationRevisionRef.current = activationRevision;
    if (!enabled || !effectiveReadActive || detailIdsRef.current.length === 0) return;
    const staleAfterMs = typeof pollIntervalMs === 'number' && Number.isFinite(pollIntervalMs)
      ? Math.max(1_000, pollIntervalMs)
      : 15_000;
    if (Date.now() - lastSuccessfulAtRef.current < staleAfterMs) return;
    if (requestsByDetailIdsRef.current.has(currentCutRequestKey(
      readScopeKeyRef.current,
      readGenerationRef.current,
    ))) return;
    recordAppActivityRefreshTrigger();
    void refresh(detailIdsRef.current);
  }, [activationRevision, effectiveReadActive, enabled, pollIntervalMs, refresh]);

  useEffect(() => {
    if (
      !enabled
      || !effectiveActive
      || typeof pollIntervalMs !== 'number'
      || !Number.isFinite(pollIntervalMs)
      || pollIntervalMs < 1_000
      || typeof window === 'undefined'
      || !documentVisible
    ) {
      return undefined;
    }

    const refreshWhenVisible = () => {
      if (requestsByDetailIdsRef.current.has(currentCutRequestKey(
        readScopeKeyRef.current,
        readGenerationRef.current,
      ))) return;
      recordAppActivityRefreshTrigger();
      void refresh(detailIdsRef.current);
    };
    const intervalId = window.setInterval(refreshWhenVisible, pollIntervalMs);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [documentVisible, effectiveActive, enabled, pollIntervalMs, refresh]);

  return cutJobMaps.scopeKey === readScopeKey
    ? cutJobMaps
    : EMPTY_CUT_DETAIL_LAST_READY_MAPS;
}

export function normalizeCutDetailIds(detailIds: readonly unknown[]): number[] {
  return Array.from(
    new Set(
      detailIds
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0),
    ),
  ).sort((left, right) => left - right);
}

function abortOwnedCutReads(
  requests: Map<string, Promise<void>>,
  controllers: Map<string, AbortController>,
): void {
  controllers.forEach((controller) => controller.abort());
  controllers.clear();
  requests.clear();
}

function currentCutRequestKey(scopeKey: string, generation: number): string {
  return `${scopeKey}|generation:${generation}`;
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'name' in error
    && error.name === 'AbortError';
}
