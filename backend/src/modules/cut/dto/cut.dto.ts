import type { IneligibleReason } from '../application/cut-eligibility';
import type { SheetPlacementsJson } from '../application/cut-freecut-mapping';

/** Filters that resolve a candidate detail set (snapshot onto the job). */
export interface CutSelectionCriteriaDto {
  /** Variant B: filter by sheet_material_type_id (replaces materialIds post-034). */
  sheetMaterialTypeIds?: number[];
  orderIds?: number[];
  filmIds?: number[];
  productionStatusIds?: number[];
  /** Inclusive filter by orders.order_date. */
  dateFrom?: string;
  /** Inclusive filter by orders.order_date. */
  dateTo?: string;
}

export interface CutFilmOptionDto {
  filmId: number;
  name: string;
}

export interface CreateCutJobRequestDto {
  name: string;
  criteria?: CutSelectionCriteriaDto;
  /** explicit detail ids to seed the job with (reserved on create) */
  detailIds?: number[];
  /** explicit calculated HDF detail ids to seed the job with */
  hdfDetailIds?: number[];
}

export interface AddCutItemsRequestDto {
  detailIds?: number[];
  hdfDetailIds?: number[];
}

/**
 * Full order-detail data for a reserved cut item, mirroring the order form's
 * detail fields with server-resolved dictionary names. Deliberately omits the
 * detail's price/sum (milling_cost_per_sqm, detail_cost) — the /cut surface is
 * production-facing, not financial. Fields are nullable because a reserved
 * detail may have been hard-deleted from its order after reservation.
 */
export interface CutDetailInfoDto {
  /** Raw order_details row values, keyed by DB column name, for operator tooltip. */
  detailFields: Record<string, unknown> | null;
  detailNumber: number | null;
  detailName: string | null;
  height: number | null;
  width: number | null;
  quantity: number | null;
  area: number | null;
  materialId: number | null;
  sheetMaterialTypeId: number | null;
  materialName: string | null;
  doweling: boolean | null;
  millingTypeId: number | null;
  millingTypeName: string | null;
  edgeTypeId: number | null;
  edgeTypeName: string | null;
  filmId: number | null;
  filmName: string | null;
  priority: number | null;
  productionStatusId: number | null;
  productionStatusName: string | null;
  jointOrderId: number | null;
  note: string | null;
  linkCuttingFile: string | null;
  linkCuttingImageFile: string | null;
  linkCadFile: string | null;
  linkPdfFile: string | null;
}

export interface CutJobItemDto {
  cutJobItemId: number;
  sourceType?: 'order_detail' | 'order_hdf_detail';
  itemId?: string;
  orderDetailId: number;
  orderHdfDetailId?: number | null;
  orderId: number;
  qty: number;
  cutGroupId: number | null;
  /** Resolved order-detail fields (null when the source detail no longer exists). */
  detail: CutDetailInfoDto | null;
  /** Order name from orders.order_name (present only on enriched single-job read). */
  orderName?: string | null;
  /** True when the referenced order is soft-deleted; historical links must be marked stale. */
  orderDeleted?: boolean;
}

export interface CutManualSheetDto {
  sheetIndex: number;
  placements: SheetPlacementsJson;
  viewTransform?: {
    rotationDeg: 0 | 90 | 180 | 270;
    mirrorHorizontal: boolean;
    mirrorVertical: boolean;
  };
  renderSnapshot?: CutSheetRenderSnapshotDto;
}

/** Contract v1: twelve finished views per sheet (all results saved before contract v2). */
export interface CutSheetRenderSnapshotV1Dto {
  contractVersion: 'cut_sheet_render_v1';
  views: Record<string, { svg: string; bathSvg: string }>;
  pdfMeta: unknown;
  pdfDetailRows: unknown[];
}

/**
 * Contract v2: the render model (every value the renderer needs beyond the sheet's coordinates)
 * plus the one unrotated label-free SVG the label-map projection copies; every view is drawn on
 * read from `placements` + `model`.
 */
export interface CutSheetRenderSnapshotV2Dto {
  contractVersion: 'cut_sheet_render_v2';
  views: Record<string, { svg: string }>;
  model: import('../render/frozen-sheet-render').FrozenSheetRenderModel;
  pdfMeta: unknown;
  pdfDetailRows: unknown[];
}

export type CutSheetRenderSnapshotDto = CutSheetRenderSnapshotV1Dto | CutSheetRenderSnapshotV2Dto;

export interface CutManualLayoutDto {
  groupKey: string;
  sheets: CutManualSheetDto[];
  isActive: boolean;
  isStale: boolean;
  version: number;
}

export interface CutEditorParamsDto {
  kerfMm: number;
  spacingMm: number;
}

export interface CutGroupSheetDto {
  cutGroupSheetId: number;
  sheetIndex: number;
  pngCacheKey: string | null;
  placements: SheetPlacementsJson;
  renderSnapshot?: CutSheetRenderSnapshotDto;
}

export interface CutGroupDto {
  cutGroupId: number;
  sheetMaterialTypeId: number | null;
  /** Resolved sheet material used by this cut group. Present on single-job reads. */
  sheetMaterialName?: string | null;
  sheetMaterialWidthMm?: number | null;
  sheetMaterialHeightMm?: number | null;
  filmId: number | null;
  status: string;
  /** Selected PDF template code for this group export. */
  pdfTemplate: string;
  summary: Record<string, unknown> | null;
  sheets: CutGroupSheetDto[];
  /** Stable group identity key (e.g. "m:5|f:3"). Populated only on single-job getJob; absent on list. */
  groupKey?: string | null;
  /** Populated only on single-job getJob; absent on list. */
  manualLayout?: CutManualLayoutDto | null;
  /** Opaque browser-cache token for render endpoints; absent on list. */
  renderToken?: string;
}

export interface CutFilmUsageDto {
  filmId: number | null;
  filmName: string | null;
  /** Linear film meters needed by vacuum-bath sheets for this film. */
  linearMeters: number;
  /** Number of layout sheets contributing to this film usage. */
  sheets: number;
}

export interface CutJobTotals {
  /** count of active cut_job_item rows (one row per reserved detail) */
  positions: number;
  /** SUM(order_details.quantity) over the job's active items */
  details: number;
  /** SUM(order_details.area * order_details.quantity), rounded to 2 dp */
  area: number;
  /** count of cut_group_sheet rows across the job's groups (0 unless ready) */
  sheets: number;
  /** count of RESOLVED sheet materials (override-aware): a per-job sheet override
   *  cuts every detail on one sheet → 1; otherwise DISTINCT non-null per-detail
   *  sheet materials. Matches what calculate groups by. */
  materialsCount: number;
  /** count of DISTINCT non-null films among the job's details */
  filmsCount: number;
  /** Vacuum-table 2800 mm bath film usage, grouped by film. Absent in old snapshots. */
  filmUsage?: CutFilmUsageDto[];
}

export type CutTextureDirection = 'vertical' | 'horizontal' | 'none';

export interface CutSheetFitWarningDto {
  orderDetailId: number;
  orderId: number;
  detailNumber: number | null;
  detailName: string | null;
  reason: 'dimensions' | 'orientation';
  rotationForbidden: boolean;
  widthMm: number;
  heightMm: number;
  sheetMaterialTypeId: number;
  sheetWidthMm: number;
  sheetHeightMm: number;
  usableWidthMm: number;
  usableHeightMm: number;
}

export interface CutJobDto {
  /** Details just added that are also in a «Базис раскрой» card (migration 282): added anyway, a warning. */
  warnings?: Array<{ code: 'DETAIL_ALSO_IN_BAZIS'; detailId: number; orderId: number; bazisCutSetIds: number[] }>;

  cutJobId: number;
  /** Operator-facing job number without result version. Vacuum-table jobs use "В-<scoped number>". */
  displayNumber?: string;
  /** True when the current job/profile is vacuum-table routed. */
  isVacuum?: boolean;
  name: string;
  status: string;
  source: string;
  /** cut_job.created_at — creation timestamp for list/card display. */
  createdAt: string;
  version: number;
  pdfPrewarmState: string;
  /** Stable failure code when status === 'failed' (else null). */
  failureCode: string | null;
  /** Operator-facing Russian explanation when status === 'failed' (else null). */
  failureReason: string | null;
  paramProfileId: number | null;
  /** null = no per-job override (per-detail sheet). Non-null = chosen sheet. */
  sheetMaterialTypeId: number | null;
  /** Selected PDF template code for whole-job export. */
  pdfTemplate: string;
  /** true = calculate groups details by sheet material only (films of the same
   *  material share sheets). false (default) = group by (material, film). */
  combineFilms: boolean;
  /** true (default) = split by material (different materials → separate groups;
   *  the sheet override only fills no-sheet details). false = all details in one
   *  group. */
  splitByMaterial: boolean;
  /** true (default) = calculation may rotate details 90° when profile/grain rules allow it. */
  rotationAllowed: boolean;
  /** Informational material/film texture direction for PDF maps; does not affect calculation. */
  textureDirection: CutTextureDirection;
  /** Unique detail material names in active job items. Uses per-detail sheet/material names, not job sheet override. */
  materialNames: string[];
  /** MDF board linkage, populated on list reads when CNC/MDF schema is available. */
  mdfBoardStatus?: CutJobMdfBoardStatusDto;
  totals: CutJobTotals;
  items: CutJobItemDto[];
  groups: CutGroupDto[];
  unplaced?: Array<{ itemId: string; instance: number; reason: string }>;
  /** Populated only on single-job getJob; absent on list. */
  editorParams?: CutEditorParamsDto | null;
  /** true when calc inputs changed since last calculate (Codex R4 BLOCKER #1). Absent on list. */
  requiresRecalc?: boolean;
  /** Geometry check of stored automatic sheets. Present on single-job GET when
   * frozen calculation params are available; invalid legacy layouts must be
   * recalculated before entering manual editing. */
  autoLayoutValidation?: { valid: boolean };
  /** Selected-sheet preflight, resolved with the same profile/grain/orientation
   * rules as calculate. Present on single-job GET; empty without an override. */
  sheetFitWarnings?: CutSheetFitWarningDto[];
  /** Opaque browser-cache token for render endpoints; absent on list. */
  renderToken?: string;
  /** Latest immutable completed cut result; absent on mixed-deploy old schema. */
  currentCutResult?: CutResultSummaryDto | null;
  /** Completed results newest-first; populated on single-job reads. */
  cutResults?: CutResultSummaryDto[];
}

export interface CutJobLinkedMdfPacketDto {
  packetId: string;
  externalPacketKey: string;
  workday: string;
  machine: string | null;
  programName: string | null;
  itemCount: number;
}

export type CutJobMdfBoardState = 'created' | 'hidden' | 'not_created' | 'unknown';
export type CutJobMdfBoardCardKind = 'machine_file' | 'bath';

export interface CutJobMdfBoardTargetDto {
  kind: CutJobMdfBoardCardKind;
  cardId: string;
  workday: string;
}

export interface CutJobMdfBoardStatusDto {
  state: CutJobMdfBoardState;
  cardKind: CutJobMdfBoardCardKind;
  /** Current cut result guarded by create/delete commands. */
  cutResultId: number | null;
  reason: string;
  activePacketCount: number;
  hiddenPacketCount: number;
  /** True when a single linked manual-SVG packet is missing the MDF-board marker and can be created safely. */
  canCreateCard?: boolean;
  /** True only for a visible current-result bath card that may be removed from the MDF board. */
  canDeleteCard?: boolean;
  packets: CutJobLinkedMdfPacketDto[];
  target: CutJobMdfBoardTargetDto | null;
}

export interface CutJobDeleteImpactDto {
  linkedMdfPackets: CutJobLinkedMdfPacketDto[];
  orderIds: number[];
  orderDetailIds: number[];
}

export type CutResultKind = 'auto' | 'manual' | 'legacy';

export interface CutResultSummaryDto {
  cutResultId: number;
  cutJobId: number;
  resultNo: number;
  cutNumber: string;
  resultKind: CutResultKind;
  sourceJobVersion: number;
  basedOnResultId: number | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  totals: CutJobTotals;
  isCurrent: boolean;
  isArchived: boolean;
  archivedAt: string | null;
  archivedBy: number | null;
}

export interface CutResultDto extends CutResultSummaryDto {
  /** Frozen whole-job read model. Historical mode never reads live geometry. */
  job: CutJobDto;
  renderToken: string;
}

/** A cut job a detail is placed in (informational, not exclusive). */
export interface CutJobRefDto {
  cutJobId: number;
  name: string;
  paramProfileId: number | null;
  profileName: string | null;
  profileIsActive: boolean | null;
  /** Effective layout mode (last calculation, profile, job); used by SVG warnings. */
  profileLayoutMode?: string | null;
}

export interface EligibleDetailDto {
  orderDetailId: number;
  orderId: number;
  /** orders.order_name — пользователи мыслят названиями, не ID. */
  orderName: string | null;
  /** clients.client_name — needed when preview spans many orders. */
  clientName: string | null;
  detailNumber: number | null;
  detailName: string | null;
  height: number | null;
  width: number | null;
  quantity: number;
  area: number | null;
  /** NULL post-034 (Variant B: material_id sunsetted on order_details). */
  materialId: number | null;
  sheetMaterialTypeId: number | null;
  materialName: string | null;
  millingTypeName: string | null;
  edgeTypeName: string | null;
  filmId: number | null;
  filmName: string | null;
  productionStatusName: string | null;
  priority: number | null;
  jointOrderId: number | null;
  note: string | null;
  linkCuttingFile: string | null;
  linkCuttingImageFile: string | null;
  linkCadFile: string | null;
  linkPdfFile: string | null;
  eligible: boolean;
  ineligibleReason: IneligibleReason | null;
  /** active (non-archived) cut jobs this detail is already placed in */
  activeJobs: CutJobRefDto[];
  /** archived cut jobs this detail is already placed in */
  archivedJobs: CutJobRefDto[];
  /** true when this detail also exists in at least one archived cut job */
  inArchivedJob: boolean;
}

export interface EligibleDetailsResponseDto {
  details: EligibleDetailDto[];
  /** count of details blocked only because their material has no sheet spec */
  noSheetSpecCount: number;
}

/** Where a set of details/orders are already placed (informational, multi-job). */
export interface CutDetailPlacementsResponseDto {
  /** distinct active (non-archived) jobs containing ANY of the requested details */
  jobs: CutJobRefDto[];
  /** true when ANY requested detail also exists in an archived job */
  hasArchived: boolean;
}

/** What changed in an order detail after a ready cut result was calculated from it. */
export type CutOrderIssueKind = 'deleted' | 'moved' | 'size_changed' | 'quantity_changed' | 'material_changed';

export interface CutOrderIssueDto {
  kind: CutOrderIssueKind;
  orderDetailId: number;
  detailNumber: number | null;
  /** Value the cut was calculated with (size «H×W», quantity), null when not applicable. */
  calculated: string | null;
  /** Current value in the order (for `moved` — the order the detail now belongs to), null when not applicable. */
  current: string | null;
}

/** A ready, non-archived cut job whose current result no longer matches the order's details. */
export interface CutOrderJobIssuesDto {
  cutJobId: number;
  cutNumber: string;
  name: string;
  /** Vacuum-table («Ванна») job. */
  isVacuum: boolean;
  /**
   * The job's calculation basis was cleared (e.g. a detail transfer between orders): its details' «Раскрой»/«Ванна»
   * columns no longer point at it until it is recalculated.
   */
  requiresRecalc: boolean;
  issues: CutOrderIssueDto[];
}

export interface CutOrderIssuesResponseDto {
  /** Jobs with at least one issue or awaiting recalculation; empty when every cut of the order is current. */
  jobs: CutOrderJobIssuesDto[];
}

interface CutOrderJobPlacementDto {
  cutJobId: number;
  resultNo: number;
  cutNumber: string | null;
  name: string;
  quantity: number;
  inBasket: boolean;
}

export interface CutOrderDistributionResponseDto {
  /** One entry per detail and current regular result, oldest job first for each detail. */
  placements: Array<CutOrderJobPlacementDto & { orderDetailId: number }>;
  hdfPlacements?: Array<CutOrderJobPlacementDto & { orderHdfDetailId: number; createdAtMs?: number }>;
}

/** One detail's latest-created ready (calculated) cut job. */
export interface CutDetailLastReadyJobRefDto {
  cutJobId: number;
  resultNo: number;
  cutNumber: string;
  name: string;
  paramProfileId: number | null;
  profileName: string | null;
  profileIsActive: boolean | null;
}

/** One detail's current ready cut refs, split by regular/vacuum-table profile. */
export interface CutDetailLastReadyRefDto {
  orderDetailId: number;
  cutJob: CutDetailLastReadyJobRefDto | null;
  bathCutJob: CutDetailLastReadyJobRefDto | null;
}

/** Per-detail latest-created ready cut job (only details that have one appear). */
export interface CutDetailLastReadyResponseDto {
  details: CutDetailLastReadyRefDto[];
}
