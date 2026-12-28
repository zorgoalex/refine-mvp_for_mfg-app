/** Pure helpers for the /cut page (unit-tested under vitest env=node, no jsdom). */

import { NAME_CONTROL_CHARACTERS } from '@shared/human-name';
import type { EligibleDetailDto } from '../../api/types/cutApi.types';
import { parseCutPieceDetailId } from './cutPreviewHelpers';

/**
 * Builds a filmTexture lookup map for SheetEditor.
 * For each piece in the working sheets, resolves the detail via job.items
 * to decide whether it has a textured film (grain-locked → no rotation).
 * Keyed by piece.item_id.
 */
export function buildFilmTextureMap(
  sheets: ReadonlyArray<{ placements: { pieces: ReadonlyArray<{ item_id: string; rotation_forbidden?: boolean }> } }>,
  items: ReadonlyArray<{ orderDetailId: number; detail: { filmTexture: boolean | null } | null }>,
): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const sheet of sheets) {
    for (const piece of sheet.placements.pieces) {
      if (map.has(piece.item_id)) continue;
      if (piece.rotation_forbidden !== undefined) {
        map.set(piece.item_id, piece.rotation_forbidden);
        continue;
      }
      const detailId = parseCutPieceDetailId(piece.item_id);
      if (detailId === null) {
        map.set(piece.item_id, false);
        continue;
      }
      const item = items.find((it) => it.orderDetailId === detailId);
      map.set(piece.item_id, Boolean(item?.detail?.filmTexture));
    }
  }
  return map;
}

/**
 * Drops sheets left empty after a cross-sheet move — empty sheets are not wanted
 * in a cut group. Preserves the real sheetIndex of surviving sheets (NO renumber,
 * so the moves still validate against the auto stock on save); mirrors the backend
 * reconstructManualSheets. Never returns an empty array: if every sheet is empty
 * (should not happen — a move always lands a piece somewhere) the input is returned
 * unchanged as a defensive fallback.
 */
export function pruneEmptySheets<T extends { placements: { pieces: ReadonlyArray<unknown> } }>(
  sheets: ReadonlyArray<T>,
): T[] {
  const pruned = sheets.filter((s) => s.placements.pieces.length > 0);
  return pruned.length > 0 ? pruned : [...sheets];
}

/**
 * Distinct sheet-material and (optionally) film names for the pieces on one sheet,
 * for the manual editor's per-sheet header. Materials are always collected; films
 * only when `showFilm` (the job splits by film, i.e. combineFilms is off — a sheet
 * then carries a single film). Order of first appearance is preserved; blanks and
 * duplicates are dropped.
 */
export function sheetMaterialFilmNames(
  pieces: ReadonlyArray<{ item_id: string }>,
  infoByItemId: ReadonlyMap<string, { materialName: string | null; filmName: string | null }>,
  showFilm: boolean,
): { materials: string[]; films: string[] } {
  const materials: string[] = [];
  const films: string[] = [];
  const seenMat = new Set<string>();
  const seenFilm = new Set<string>();
  for (const p of pieces) {
    const info = infoByItemId.get(p.item_id);
    const mat = info?.materialName?.trim();
    if (mat && !seenMat.has(mat)) {
      seenMat.add(mat);
      materials.push(mat);
    }
    if (showFilm) {
      const film = info?.filmName?.trim();
      if (film && !seenFilm.has(film)) {
        seenFilm.add(film);
        films.push(film);
      }
    }
  }
  return { materials, films };
}

/** Parse a `?job=<id>` deep-link param into a positive cut job id, or null. */
export function parseJobQueryParam(search: string): number | null {
  const raw = new URLSearchParams(search).get('job');
  if (raw === null) return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Parse a `?result=<number>` deep-link param into a positive job-local result number. */
export function parseResultQueryParam(search: string): number | null {
  const raw = new URLSearchParams(search).get('result');
  if (raw === null) return null;
  const resultNo = Number(raw);
  return Number.isInteger(resultNo) && resultNo > 0 ? resultNo : null;
}

/** Parse a CSV like "9, 10, x" into distinct positive integer ids. */
export function parseIdCsv(input: string): number[] {
  const ids = input
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(ids)];
}

/**
 * Operator-facing message surfaced prominently when details are blocked only
 * because their material has no sheet spec (plan §5, Critic MAJOR-4). Null when
 * nothing is blocked for that reason.
 */
export function noSheetSpecMessage(noSheetSpecCount: number): string | null {
  if (noSheetSpecCount <= 0) return null;
  return `${noSheetSpecCount} деталей без раскройной спецификации материала — задайте её в Конфигурации`;
}

/**
 * Distinct order ids of the details already reserved into a job, in first-seen
 * order. Used to prefill the eligible-load criteria on open so "Загрузить
 * подходящие детали" is scoped to the order(s) the job was actually built from,
 * instead of scanning every order (the stored selection_criteria is not exposed
 * on the job DTO, so the reserved items are the source of truth).
 */
export function distinctOrderIdsFromItems(items: ReadonlyArray<{ orderId: number }>): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of items) {
    if (Number.isInteger(item.orderId) && item.orderId > 0 && !seen.has(item.orderId)) {
      seen.add(item.orderId);
      out.push(item.orderId);
    }
  }
  return out;
}

/**
 * Fail-closed href sanitizer for operator-clickable detail links. Stored order
 * link_* fields are only `z.string().url()`-validated upstream, which accepts
 * `javascript:`/`data:` URIs — rendering those as live anchors on the cut screen
 * would be stored-link XSS. Returns the href only for absolute http(s) or
 * app-relative ("/...") links; everything else (any non-http scheme, protocol-
 * relative "//", bare/unknown forms) collapses to null so the caller renders
 * plain, non-clickable text instead.
 */
export function safeHttpHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.startsWith('//')) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null; // non-http scheme -> reject
  if (trimmed.startsWith('/')) return trimmed; // app-relative path
  return null; // unknown bare form -> fail closed
}

/** Detail ids that may be added to the basket (eligible only). */
export function selectableDetailIds(details: ReadonlyArray<{ orderDetailId: number; eligible: boolean }>): number[] {
  return details.filter((d) => d.eligible).map((d) => d.orderDetailId);
}

// POST /cut-jobs and PATCH /cut-jobs/:id/name both use humanName(200).
export const CUT_JOB_NAME_MAX = 200;
const nameControls = new RegExp(NAME_CONTROL_CHARACTERS, 'g');

function compactNames(names: string[], limit: number): string {
  const full = names.join(', ');
  if (full.length <= limit) return full;

  // Keep whole labels where possible. Count only the distinct labels omitted.
  let visible = '';
  for (const [index, name] of names.entries()) {
    const next = visible ? `${visible}, ${name}` : name;
    const left = names.length - index - 1;
    const suffix = left ? ` и ещё ${left}` : '';
    if (next.length + suffix.length > limit) {
      if (visible) return `${visible} и ещё ${left + 1}`;
      // One long label. The API counts UTF-16 units, so never split a surrogate pair.
      const short = name.slice(0, limit - suffix.length - 1).replace(/[\uD800-\uDBFF]$/u, '');
      return `${short.trimEnd()}…${suffix}`;
    }
    visible = next;
  }
  return visible;
}

export function buildSuggestedCutName(
  selected: ReadonlyArray<Pick<EligibleDetailDto, 'orderName' | 'filmName'>>,
  date: string,
): string {
  const labels = (key: 'orderName' | 'filmName', fallback: string) => {
    const names = new Set<string>();
    for (const row of selected) {
      const name = row[key]?.replace(nameControls, ' ').trim();
      if (name) names.add(name);
    }
    return names.size ? [...names] : [fallback];
  };
  const orders = labels('orderName', '—');
  const films = labels('filmName', 'без пленки');
  const available = CUT_JOB_NAME_MAX - `раскрой  -  - ${date}`.length;
  // Split space between the two lists, giving spare room to the longer one.
  const filmReserve = Math.min(films.join(', ').length, Math.floor(available / 2));
  const orderText = compactNames(orders, available - filmReserve);
  const filmText = compactNames(films, available - orderText.length);
  return `раскрой ${orderText} - ${filmText} - ${date}`;
}

/**
 * Reason-aware warning when nothing can be added to a cut job. Instead of a flat
 * "нет подходящих деталей", it explains WHY each candidate was rejected (notably
 * "уже в раскрое" for already-reserved details), counting per reason.
 */
export function buildCutAddWarning(
  candidates: ReadonlyArray<{ eligible: boolean; ineligibleReason: string | null }>,
): string {
  const ineligible = candidates.filter((c) => !c.eligible);
  const count = (reason: string) => ineligible.filter((c) => c.ineligibleReason === reason).length;
  const parts: string[] = [];
  const noSpec = count('no_sheet_spec');
  const wrongStatus = count('wrong_status');
  const deleted = count('deleted');
  if (noSpec) parts.push(`без раскройной спецификации материала: ${noSpec}`);
  if (wrongStatus) parts.push(`неподходящий статус: ${wrongStatus}`);
  if (deleted) parts.push(`удалены: ${deleted}`);
  if (parts.length === 0) return 'Нет подходящих деталей для раскроя';
  return `Нет деталей, готовых к раскрою (${parts.join(', ')})`;
}

/**
 * Informational note for the add-to-cut modal: where the chosen details are ALREADY
 * placed. Placement never blocks adding (multi-job allowed) — this only informs.
 * Active jobs are listed by #id + name; deleted placements collapse to one note.
 * Returns null when the details are not in any job.
 */
export function formatPlacementsMessage(
  placements: { jobs: ReadonlyArray<{ cutJobId: number; name: string }>; hasArchived: boolean },
): string | null {
  const segments: string[] = [];
  if (placements.jobs.length > 0) {
    const list = placements.jobs.map((j) => `#${j.cutJobId} ${j.name}`).join(', ');
    segments.push(`Эти детали уже есть в заданиях: ${list}.`);
  }
  if (placements.hasArchived) {
    segments.push('Часть деталей в удалённых заданиях.');
  }
  if (segments.length === 0) return null;
  segments.push('Добавление не ограничено — деталь может быть в нескольких заданиях.');
  return segments.join(' ');
}

type CutJobDisplayProfile = {
  cutParamProfileId: number;
  params?: { layout_mode?: unknown } | null;
};

type CutJobDisplayNumberSource = {
  cutJobId: number;
  paramProfileId: number | null;
  displayNumber?: string | null;
  isVacuum?: boolean | null;
  currentCutResult?: { cutNumber?: string | null } | null;
};

export function isVacuumCutJobDisplayNumber(
  job: CutJobDisplayNumberSource,
  profiles: ReadonlyArray<CutJobDisplayProfile>,
): boolean {
  const displayNumber = job.displayNumber?.trim();
  if (displayNumber?.startsWith('В-')) return true;
  if (job.isVacuum === true) return true;
  const currentCutNumber = job.currentCutResult?.cutNumber;
  if (typeof currentCutNumber === 'string' && currentCutNumber.trimStart().startsWith('В-')) {
    return true;
  }
  return profiles.some((profile) =>
    profile.cutParamProfileId === job.paramProfileId
    && profile.params?.layout_mode === 'vacuum_table',
  );
}

export function formatCutJobDisplayNumber(
  job: CutJobDisplayNumberSource,
  profiles: ReadonlyArray<CutJobDisplayProfile>,
): string {
  const displayNumber = job.displayNumber?.trim();
  if (displayNumber) {
    return displayNumber.startsWith('В-') || displayNumber.startsWith('#')
      ? displayNumber
      : `#${displayNumber}`;
  }
  return isVacuumCutJobDisplayNumber(job, profiles) ? `В-${job.cutJobId}` : `#${job.cutJobId}`;
}

/**
 * Detail-level "add to cut": keep only the operator-chosen detail ids that are
 * also eligible. Order follows `selectableEligible`; result is distinct.
 */
export function restrictDetailIds(selectableEligible: number[], chosen: number[]): number[] {
  const chosenSet = new Set(chosen);
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of selectableEligible) {
    if (chosenSet.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export type PdfFetchResult = { pending: true } | { pending: false; blob: Blob; fileName: string | null };

export interface PollPdfOptions {
  maxAttempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll an on-demand PDF endpoint that may answer 202 (`{ pending: true }`).
 * Retries up to `maxAttempts`, sleeping between tries, and resolves with the
 * ready result. The sleep is injectable so the polling loop is unit-testable
 * without timers. Throws if still pending after the cap.
 */
export async function pollPdf(
  fetchPdf: () => Promise<PdfFetchResult>,
  options: PollPdfOptions = {},
): Promise<Exclude<PdfFetchResult, { pending: true }>> {
  const maxAttempts = options.maxAttempts ?? 6;
  const delayMs = options.delayMs ?? 1500;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const result = await fetchPdf();
    if (result.pending === false) return result;
    if (attempt < maxAttempts - 1) await sleep(delayMs);
  }
  throw new Error('PDF готовится — попробуйте ещё раз через несколько секунд');
}

/** Trigger a browser download of a blob (DOM side-effect; not unit-tested). */
export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Russian labels for cut_job.status (chk_cut_job_status: draft/calculating/ready/failed/archived). */
export const CUT_JOB_STATUS_LABELS: Record<string, string> = {
  draft: 'Черновик',
  calculating: 'Расчёт',
  ready: 'Готов',
  failed: 'Ошибка',
  archived: 'Удалено',
};

/** Human label for a cut_job status; unknown codes are passed through verbatim. */
export function cutJobStatusLabel(status: string): string {
  return CUT_JOB_STATUS_LABELS[status] ?? status;
}

/** Russian labels for cut_job.source (chk_cut_job_source: manual/auto/api). */
export const CUT_JOB_SOURCE_LABELS: Record<string, string> = {
  manual: 'Ручной',
  auto: 'Авто',
  api: 'API',
};

/**
 * A job whose layout came ready from a machine file (CNC program / API import): its parameters say
 * «as imported», the cutting service cannot calculate it, and an attempt only breaks the job.
 */
export function isImportedCutJob(job: { source?: string | null } | null | undefined): boolean {
  return job?.source === 'api';
}

export const IMPORTED_CUT_JOB_CALC_HINT = 'Раскладка импортирована из файла станка — пересчёт недоступен';

/** Human label for a cut_job source; unknown codes are passed through verbatim. */
export function cutJobSourceLabel(source: string): string {
  return CUT_JOB_SOURCE_LABELS[source] ?? source;
}

/** Pseudo-status used by the list filter to mean "show everything". */
export const CUT_JOB_STATUS_FILTER_ALL = 'all';

/** Status filter options for the job list. Deleted jobs are exposed by a separate checkbox. */
export const CUT_JOB_STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: CUT_JOB_STATUS_FILTER_ALL, label: 'Все статусы' },
  { value: 'draft', label: CUT_JOB_STATUS_LABELS.draft },
  { value: 'calculating', label: CUT_JOB_STATUS_LABELS.calculating },
  { value: 'ready', label: CUT_JOB_STATUS_LABELS.ready },
  { value: 'failed', label: CUT_JOB_STATUS_LABELS.failed },
];

/** Filter a job list by status; `all` (or empty) returns the list unchanged. */
export function filterJobsByStatus<T extends { status: string }>(jobs: ReadonlyArray<T>, status: string): T[] {
  if (!status || status === CUT_JOB_STATUS_FILTER_ALL) return [...jobs];
  return jobs.filter((job) => job.status === status);
}

/** Select value used to filter jobs whose profile is the frozen create-time default. */
export const CUT_JOB_PROFILE_FILTER_DEFAULT = 'default';

export type CutJobProfileFilter = number | typeof CUT_JOB_PROFILE_FILTER_DEFAULT | undefined;

/** Filter jobs by the explicitly selected profile, including the null/default bucket. */
export function filterJobsByProfile<T extends { paramProfileId: number | null }>(
  jobs: ReadonlyArray<T>,
  profile: CutJobProfileFilter,
): T[] {
  if (profile === undefined) return [...jobs];
  if (profile === CUT_JOB_PROFILE_FILTER_DEFAULT) {
    return jobs.filter((job) => job.paramProfileId === null);
  }
  return jobs.filter((job) => job.paramProfileId === profile);
}

/** Item/group counts for a job-list row (items reserved, groups computed). */
export function cutJobCounts(job: { items?: unknown[]; groups?: unknown[] }): { items: number; groups: number } {
  return { items: job.items?.length ?? 0, groups: job.groups?.length ?? 0 };
}

/** Compact one-line freecut group summary for display. */
export function formatGroupSummary(summary: Record<string, unknown> | null): string {
  if (!summary) return '';
  const sheets = summary.used_stock_count;
  const waste = summary.waste_percent;
  const parts: string[] = [];
  if (sheets !== undefined && sheets !== null) parts.push(`листов: ${sheets}`);
  if (waste !== undefined && waste !== null) {
    const roundedWaste = Math.round(Number(waste));
    parts.push(`остаток: ${Number.isFinite(roundedWaste) ? roundedWaste : waste}%`);
  }
  return parts.join(', ');
}
