import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';
import type {
  AddCutItemsRequest,
  CreateCutJobRequest,
  CutFilmOption,
  CutDetailLastReadyResponse,
  CutDetailPlacements,
  CutOrderDistributionResponse,
  CutOrderIssuesResponse,
  CutJobDeleteImpact,
  CutJobDto,
  CutJobListFilters,
  CutResultDto,
  CutResultSummary,
  CutSelectionCriteria,
  CutSheetTypeOption,
  CutTextureDirection,
  EligibleDetailsResponse,
  SaveManualLayoutRequest,
} from './types/cutApi.types';

/**
 * Backend-owned cut-jobs command/read client (CLAUDE.md principle 2/3): every
 * read and write goes through `/api/v1/cut-jobs`; the /cut page never writes to
 * Hasura. Auth token is auto-attached by httpClient.
 */
export const cutApi = {
  list(filters: CutJobListFilters = {}): Promise<CutJobDto[]> {
    const query = buildCutJobListQuery(filters);
    const path = apiRoutes.cutJobs.list;
    return httpClient.get<CutJobDto[]>(query ? `${path}?${query}` : path);
  },

  async get(cutJobId: number): Promise<CutJobDto> {
    return httpClient.get<CutJobDto>(apiRoutes.cutJobs.byId(validateCutJobId(cutJobId)));
  },

  async listResults(cutJobId: number): Promise<CutResultSummary[]> {
    return httpClient.get<CutResultSummary[]>(apiRoutes.cutJobs.results(validateCutJobId(cutJobId)));
  },

  async getResult(cutJobId: number, resultNo: number): Promise<CutResultDto> {
    return httpClient.get<CutResultDto>(
      apiRoutes.cutJobs.result(validateCutJobId(cutJobId), validateCutJobId(resultNo)),
    );
  },

  /**
   * Make a completed cut result the job's active/current one. The backend
   * REQUIRES both fence headers whenever the change would move the job's
   * active MDF bath (428 MDF_BATH_FENCE_REQUIRED otherwise; a mismatched
   * jobVersion answers 409 CUT_JOB_STALE_VERSION) — so this call always
   * sends them: jobVersion is the version of the job currently displayed,
   * idempotencyKey a fresh UUID per user action (reuse on a same-action
   * retry after a network error).
   */
  async setCurrentResult(
    cutJobId: number,
    resultNo: number,
    jobVersion: number,
    idempotencyKey: string,
  ): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(
      apiRoutes.cutJobs.resultCurrent(validateCutJobId(cutJobId), validateCutJobId(resultNo)),
      {},
      { headers: buildMakeCurrentHeaders(jobVersion, idempotencyKey) },
    );
  },

  async archiveResult(cutJobId: number, resultNo: number): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(
      apiRoutes.cutJobs.resultArchive(validateCutJobId(cutJobId), validateCutJobId(resultNo)),
      {},
    );
  },

  async unarchiveResult(cutJobId: number, resultNo: number): Promise<CutJobDto> {
    return httpClient.delete<CutJobDto>(
      apiRoutes.cutJobs.resultArchive(validateCutJobId(cutJobId), validateCutJobId(resultNo)),
    );
  },

  create(request: CreateCutJobRequest): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(apiRoutes.cutJobs.list, request);
  },

  async addItems(cutJobId: number, request: AddCutItemsRequest): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(apiRoutes.cutJobs.items(validateCutJobId(cutJobId)), request);
  },

  async removeItem(cutJobId: number, itemId: number, version: number): Promise<CutJobDto> {
    return httpClient.delete<CutJobDto>(
      apiRoutes.cutJobs.item(validateCutJobId(cutJobId), validateCutJobId(itemId)),
      { body: JSON.stringify({ version }), headers: { 'Content-Type': 'application/json' } },
    );
  },

  async calculate(cutJobId: number, version: number, commandId: string): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(apiRoutes.cutJobs.calculate(validateCutJobId(cutJobId)), {
      version,
      commandId,
    });
  },

  async getDeleteImpact(cutJobId: number): Promise<CutJobDeleteImpact> {
    return httpClient.get<CutJobDeleteImpact>(apiRoutes.cutJobs.deleteImpact(validateCutJobId(cutJobId)));
  },

  async createMdfBoardCard(cutJobId: number, expectedCutResultId: number): Promise<CutJobDto> {
    return httpClient.post<CutJobDto>(apiRoutes.cutJobs.mdfBoardCard(validateCutJobId(cutJobId)), {
      expectedCutResultId: validateCutJobId(expectedCutResultId),
    });
  },

  async deleteMdfBoardCard(cutJobId: number, expectedCutResultId: number): Promise<CutJobDto> {
    return httpClient.delete<CutJobDto>(apiRoutes.cutJobs.mdfBoardCard(validateCutJobId(cutJobId)), {
      body: JSON.stringify({ expectedCutResultId: validateCutJobId(expectedCutResultId) }),
      headers: { 'Content-Type': 'application/json' },
    });
  },

  async archive(cutJobId: number, version: number, options: { deleteLinkedMdfPackets?: boolean } = {}): Promise<CutJobDto> {
    return httpClient.delete<CutJobDto>(apiRoutes.cutJobs.byId(validateCutJobId(cutJobId)), {
      body: JSON.stringify({ version, deleteLinkedMdfPackets: options.deleteLinkedMdfPackets === true }),
      headers: { 'Content-Type': 'application/json' },
    });
  },

  /**
   * Variant B Task 11: list active sheet types for the /cut filter.
   * Gated on cut.view only — no sheet_materials.view required.
   * Sources from GET /api/v1/cut-jobs/sheet-types (not catalog API, not Hasura).
   */
  listSheetTypes(): Promise<CutSheetTypeOption[]> {
    return httpClient.get<CutSheetTypeOption[]>(apiRoutes.cutJobs.sheetTypes);
  },

  listFilmOptions(criteria: CutSelectionCriteria): Promise<CutFilmOption[]> {
    const query = buildEligibleQuery(criteria);
    const path = apiRoutes.cutJobs.filmOptions;
    return httpClient.get<CutFilmOption[]>(query ? `${path}?${query}` : path);
  },

  /**
   * Where the given details/orders are already placed (informational, non-exclusive).
   * Pass detailIds (detail-level) or orderIds (whole order). No job id needed.
   */
  async listPlacements(params: { detailIds?: number[]; orderIds?: number[] }): Promise<CutDetailPlacements> {
    const query = new URLSearchParams();
    if (params.detailIds && params.detailIds.length > 0) query.append('detailIds', params.detailIds.join(','));
    if (params.orderIds && params.orderIds.length > 0) query.append('orderIds', params.orderIds.join(','));
    const qs = query.toString();
    return httpClient.get<CutDetailPlacements>(qs ? `${apiRoutes.cutJobs.placements}?${qs}` : apiRoutes.cutJobs.placements);
  },

  async listOrderDistribution(orderId: number, options: { signal?: AbortSignal } = {}): Promise<CutOrderDistributionResponse> {
    return httpClient.get<CutOrderDistributionResponse>(
      `${apiRoutes.cutJobs.orderDistribution}?orderId=${encodeURIComponent(String(orderId))}`,
      { signal: options.signal },
    );
  },

  /** Ready cut jobs of the order calculated from details that were deleted or changed since (order card warning). */
  async listOrderIssues(orderId: number): Promise<CutOrderIssuesResponse> {
    return httpClient.get<CutOrderIssuesResponse>(`${apiRoutes.cutJobs.orderIssues}?orderId=${encodeURIComponent(String(orderId))}`);
  },

  /** Per-detail latest-created ready (calculated) cut job, for the order-detail Раскрой column. */
  async listDetailLastReady(
    detailIds: number[],
    options: { signal?: AbortSignal } = {},
  ): Promise<CutDetailLastReadyResponse> {
    const ids = detailIds.filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return { details: [] };
    const query = new URLSearchParams({ detailIds: ids.join(',') });
    return httpClient.get<CutDetailLastReadyResponse>(
      `${apiRoutes.cutJobs.detailLastReady}?${query.toString()}`,
      { signal: options.signal },
    );
  },

  async listEligibleDetails(
    cutJobId: number,
    criteria: CutSelectionCriteria,
  ): Promise<EligibleDetailsResponse> {
    const query = buildEligibleQuery(criteria);
    const path = apiRoutes.cutJobs.eligibleDetails(validateCutJobId(cutJobId));
    return httpClient.get<EligibleDetailsResponse>(query ? `${path}?${query}` : path);
  },

  async listEligibleDetailsPreview(criteria: CutSelectionCriteria): Promise<EligibleDetailsResponse> {
    const query = buildEligibleQuery(criteria);
    const path = apiRoutes.cutJobs.eligibleDetailsPreview;
    return httpClient.get<EligibleDetailsResponse>(query ? `${path}?${query}` : path);
  },

  async fetchSheetPng(
    cutJobId: number,
    groupId: number,
    sheetIndex: number,
    preset: string = 'screen',
    landscape = false,
    variant?: 'auto' | 'manual' | 'active',
    renderToken?: string,
    originTopLeft = true,
    axisOrigin: 'top-left' | 'bottom-left' = 'top-left',
    resultNo?: number,
    pieceMetadata = false,
    showLabels = false,
    renderStyle?: string,
  ): Promise<Blob> {
    const path = resultNo === undefined
      ? apiRoutes.cutJobs.sheetPng(validateCutJobId(cutJobId), validateCutJobId(groupId), sheetIndex)
      : apiRoutes.cutJobs.resultSheetPng(validateCutJobId(cutJobId), validateCutJobId(resultNo), validateCutJobId(groupId), sheetIndex);
    const params = new URLSearchParams();
    params.append('preset', preset);
    // Most on-screen cut previews use no baked labels because the HTML overlay
    // is the label source. Imported SVG cards have no overlay, so callers can
    // request baked labels explicitly.
    params.append('labels', showLabels ? 'on' : 'off');
    if (landscape) params.append('orientation', 'landscape');
    // origin top-left (transpose) is the default; emit explicitly so the RAW
    // (legacy 90° CW) half is never silently dead and browser cache keys differ.
    params.append('origin', originTopLeft ? 'tl' : 'raw');
    params.append('axisOrigin', axisOrigin);
    if (variant) params.append('variant', variant);
    if (renderToken) params.append('renderVersion', renderToken);
    if (renderStyle) params.append('renderStyle', renderStyle);
    const { blob } = await httpClient.download(`${path}?${params.toString()}`);
    return blob;
  },

  async fetchSheetSvg(
    cutJobId: number,
    groupId: number,
    sheetIndex: number,
    landscape = false,
    variant?: 'auto' | 'manual' | 'active',
    renderToken?: string,
    originTopLeft = true,
    axisOrigin: 'top-left' | 'bottom-left' = 'top-left',
    resultNo?: number,
    pieceMetadata = false,
    renderStyle?: string,
  ): Promise<Blob> {
    const path = resultNo === undefined
      ? apiRoutes.cutJobs.sheetSvg(validateCutJobId(cutJobId), validateCutJobId(groupId), sheetIndex)
      : apiRoutes.cutJobs.resultSheetSvg(validateCutJobId(cutJobId), validateCutJobId(resultNo), validateCutJobId(groupId), sheetIndex);
    const params = new URLSearchParams();
    if (landscape) params.append('orientation', 'landscape');
    params.append('origin', originTopLeft ? 'tl' : 'raw');
    params.append('axisOrigin', axisOrigin);
    if (variant) params.append('variant', variant);
    if (renderToken) params.append('renderVersion', renderToken);
    if (pieceMetadata) params.append('pieceMetadata', 'on');
    if (renderStyle) params.append('renderStyle', renderStyle);
    const qs = params.toString();
    const { blob } = await httpClient.download(qs ? `${path}?${qs}` : path);
    return blob;
  },

  /**
   * Group PDF. Current-job exports are freshly rendered by the backend each
   * time; 202 is still accepted for older/result paths that may answer pending.
   */
  fetchGroupPdf(
    cutJobId: number,
    groupId: number,
    landscape = false,
    renderToken?: string,
    originTopLeft = true,
    pdfTemplate?: string,
    axisOrigin: 'top-left' | 'bottom-left' = 'top-left',
    resultNo?: number,
  ): Promise<CutPdfResult> {
    const path = resultNo === undefined
      ? apiRoutes.cutJobs.groupPdf(validateCutJobId(cutJobId), validateCutJobId(groupId))
      : apiRoutes.cutJobs.resultGroupPdf(validateCutJobId(cutJobId), validateCutJobId(resultNo), validateCutJobId(groupId));
    const params = new URLSearchParams();
    if (landscape) params.append('orientation', 'landscape');
    params.append('origin', originTopLeft ? 'tl' : 'raw');
    params.append('axisOrigin', axisOrigin);
    if (renderToken) {
      params.append('variant', 'active');
      params.append('renderVersion', renderToken);
    }
    if (pdfTemplate) params.append('template', pdfTemplate);
    const qs = params.toString();
    return downloadPdf(qs ? `${path}?${qs}` : path);
  },

  /**
   * Whole-job PDF. Current-job exports are freshly rendered by the backend each
   * time; 202 is still accepted for older/result paths that may answer pending.
   */
  fetchJobPdf(cutJobId: number, landscape = false, renderToken?: string, originTopLeft = true, pdfTemplate?: string, axisOrigin: 'top-left' | 'bottom-left' = 'top-left', resultNo?: number): Promise<CutPdfResult> {
    const path = resultNo === undefined
      ? apiRoutes.cutJobs.jobPdf(validateCutJobId(cutJobId))
      : apiRoutes.cutJobs.resultJobPdf(validateCutJobId(cutJobId), validateCutJobId(resultNo));
    const params = new URLSearchParams();
    if (landscape) params.append('orientation', 'landscape');
    params.append('origin', originTopLeft ? 'tl' : 'raw');
    params.append('axisOrigin', axisOrigin);
    if (renderToken) {
      params.append('variant', 'active');
      params.append('renderVersion', renderToken);
    }
    if (pdfTemplate) params.append('template', pdfTemplate);
    const qs = params.toString();
    return downloadPdf(qs ? `${path}?${qs}` : path);
  },

  /**
   * Save (or update) the manual placement layout for a cut group.
   * PATCH /cut-jobs/:cutJobId/groups/:groupId/manual-layout
   * Returns the full updated CutJobDto with the new renderToken.
   */
  async saveManualLayout(
    cutJobId: number,
    cutGroupId: number,
    body: SaveManualLayoutRequest,
  ): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(
      apiRoutes.cutJobs.manualLayout(validateCutJobId(cutJobId), validateCutJobId(cutGroupId)),
      body,
    );
  },

  async setProfile(cutJobId: number, paramProfileId: number | null, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.profile(validateCutJobId(cutJobId)), {
      paramProfileId,
      version,
    });
  },

  async setSheetMaterial(cutJobId: number, sheetMaterialTypeId: number | null, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.sheetMaterial(validateCutJobId(cutJobId)), {
      sheetMaterialTypeId,
      version,
    });
  },

  async setCombineFilms(cutJobId: number, combineFilms: boolean, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.combineFilms(validateCutJobId(cutJobId)), {
      combineFilms,
      version,
    });
  },

  async setSplitByMaterial(cutJobId: number, splitByMaterial: boolean, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.splitByMaterial(validateCutJobId(cutJobId)), {
      splitByMaterial,
      version,
    });
  },

  async setRotationAllowed(cutJobId: number, rotationAllowed: boolean, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.rotationAllowed(validateCutJobId(cutJobId)), {
      rotationAllowed,
      version,
    });
  },

  async setTextureDirection(cutJobId: number, textureDirection: CutTextureDirection, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.textureDirection(validateCutJobId(cutJobId)), {
      textureDirection,
      version,
    });
  },

  async setJobPdfTemplate(cutJobId: number, pdfTemplate: string): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.jobPdfTemplate(validateCutJobId(cutJobId)), {
      pdfTemplate,
    });
  },

  async setName(cutJobId: number, name: string, version: number): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(apiRoutes.cutJobs.name(validateCutJobId(cutJobId)), {
      name,
      version,
    });
  },

  async setGroupPdfTemplate(cutJobId: number, cutGroupId: number, pdfTemplate: string): Promise<CutJobDto> {
    return httpClient.patch<CutJobDto>(
      apiRoutes.cutJobs.groupPdfTemplate(validateCutJobId(cutJobId), validateCutJobId(cutGroupId)),
      { pdfTemplate },
    );
  },
};

export type CutPdfResult = { pending: true } | { pending: false; blob: Blob; fileName: string | null };

async function downloadPdf(path: string): Promise<CutPdfResult> {
  const { blob, fileName, status } = await httpClient.download(path);
  // 202: render in progress (the body is a pending JSON, not a PDF).
  if (status === 202) {
    return { pending: true };
  }
  return { pending: false, blob, fileName };
}

/** Pure CSV query builder (testable without a network call). */
export function buildEligibleQuery(criteria: CutSelectionCriteria): string {
  const params = new URLSearchParams();
  appendCsv(params, 'orderIds', criteria.orderIds);
  appendCsv(params, 'sheetMaterialTypeIds', criteria.sheetMaterialTypeIds);
  appendCsv(params, 'filmIds', criteria.filmIds);
  appendCsv(params, 'productionStatusIds', criteria.productionStatusIds);
  appendDate(params, 'dateFrom', criteria.dateFrom);
  appendDate(params, 'dateTo', criteria.dateTo);
  return params.toString();
}

export function buildCutJobListQuery(filters: CutJobListFilters): string {
  const params = new URLSearchParams();
  appendText(params, 'status', filters.status);
  if (filters.createdBy && Number.isInteger(filters.createdBy) && filters.createdBy > 0) {
    params.append('createdBy', String(filters.createdBy));
  }
  if (filters.includeArchived === true) {
    params.append('includeArchived', 'true');
  }
  appendText(params, 'orderSearch', filters.orderSearch);
  appendText(params, 'jobNumber', filters.jobNumber);
  appendDate(params, 'createdFrom', filters.createdFrom);
  appendDate(params, 'createdTo', filters.createdTo);
  return params.toString();
}

function appendCsv(params: URLSearchParams, key: string, values: number[] | undefined): void {
  if (values && values.length > 0) {
    params.append(key, values.join(','));
  }
}

function appendDate(params: URLSearchParams, key: string, value: string | undefined): void {
  if (value) {
    params.append(key, value);
  }
}

function appendText(params: URLSearchParams, key: string, value: string | undefined): void {
  const text = value?.trim();
  if (text) {
    params.append(key, text);
  }
}

/**
 * Pure header-builder for the make-current fence (If-Match + Idempotency-Key).
 * Kept separate from setCurrentResult so header shape is unit-testable
 * without a network call.
 */
export function buildMakeCurrentHeaders(jobVersion: number, idempotencyKey: string): Record<string, string> {
  return {
    'If-Match': String(jobVersion),
    'Idempotency-Key': idempotencyKey,
  };
}

export function validateCutJobId(cutJobId: number): number {
  if (!Number.isInteger(cutJobId) || cutJobId < 1) {
    throw new Error('Invalid cutJobId');
  }
  return cutJobId;
}
