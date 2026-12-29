// TypeScript types for Orders and related entities
// Based on PostgreSQL schema v11.6

import type { EntityGroupLink } from '../api/types/groupApi.types';
import type { CutDetailLastReadyJobRef } from '../api/types/cutApi.types';

// ============================================================================
// ORDERS (Header)
// ============================================================================

export interface Order {
  production_detail_count?: number;
  production_unassigned_count?: number;
  production_distinct_status_count?: number;
  order_id?: number;
  order_name: string;
  client_id: number;
  project_id?: number | null;
  project_code?: string | null;
  order_full_number?: string | null;
  client_name?: string | null;
  order_date: Date | string;
  priority: number;

  // Dates
  completion_date?: Date | string | null;
  planned_completion_date?: Date | string | null;
  issue_date?: Date | string | null;

  // Statuses
  order_status_id: number;
  order_status_name?: string | null;
  payment_status_id: number;
  payment_status_name?: string | null;
  production_status_id?: number | null;
  production_status_name?: string | null;
  production_status_from_details_enabled?: boolean;
  passed_production_status_codes?: string[];
  manual_production_status_codes?: string[];
  /** Real stage letters (the stage menu checks these); passed_production_status_codes are the shown ones. */
  stage_production_status_codes?: string[];
  /** «Переделка»: current production round (1 = original run) and the highest used. */
  production_round?: number;
  last_round_no?: number;

  // Financial fields
  total_amount?: number | null;
  final_amount?: number | null;
  discount: number;
  surcharge?: number | null;
  paid_amount: number;
  payment_date?: Date | string | null;

  // Aggregates (computed from order_details, read-only)
  parts_count?: number;
  total_area?: number;

  // Legacy fields (for compatibility)
  milling_type_id?: number | null;
  edge_type_id?: number | null;
  film_id?: number | null;
  hdf_min_threshold_mm?: number | null;
  material_id?: number | null;
  sheet_material_type_id?: number | null;
  // SP3: durable SP3-era marker (orders.sheet_eligible). Existing pre-SP3 orders
  // are false and can never gain sheet rows; orders created at/after migration 029
  // are true. Drives FE picker eligibility (Task 9).
  sheet_eligible?: boolean;
  // SP3: server-resolved header material name = COALESCE(sheet name, material name)
  // from orders_view. Used by the edit workspace in mixed read mode so it never
  // depends on a (hidden) shadow materials row.
  material_name_resolved?: string | null;

  // File links
  link_cutting_file?: string | null;
  link_cutting_image_file?: string | null;
  link_cad_file?: string | null;
  link_pdf_file?: string | null;

  // Notes
  notes?: string | null;

  // Delivery and the production start shift (ERP → 1C phase 1)
  delivery_method?: 'courier' | 'pickup' | null;
  delivery_address?: string | null;
  delivery_notes?: string | null;
  start_shift?: number | null;

  // Dowelling orders (присадки) - many-to-many через order_doweling_links
  // Для обратной совместимости оставляем старые поля (будут заполняться из первой связи)
  doweling_order_id?: number | null;
  doweling_order_name?: string | null;
  // View-only engineer fields from the linked doweling order, not orders columns.
  design_engineer_id?: number | null;
  design_engineer?: string | null;
  // Массив всех связанных присадок
  doweling_links?: OrderDowelingLink[];

  primary_group?: EntityGroupLink | null;
  groups?: EntityGroupLink[];

  // Management and audit
  manager_id?: number | null;
  /** Read-only: the manager's name from the order read (shown when he is not among the candidates). */
  manager_name?: string | null;
  delete_flag?: boolean;
  version?: number;
  ref_key_1c?: string | null;
  created_by?: number;
  created_by_label?: string | null;
  edited_by_label?: string | null;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;
}

export interface OrderHdfDetail {
  order_hdf_detail_id: number;
  order_id?: number;
  source_order_detail_id?: number | null;
  source_order_detail_id_snapshot: number;
  source_detail_number?: number | null;
  source_detail_name?: string | null;
  source_height_mm?: number | null;
  source_width_mm?: number | null;
  source_quantity?: number | null;
  milling_type_id?: number | null;
  milling_type_name?: string | null;
  edge_mm?: number | null;
  threshold_mm?: number | null;
  hdf_sheet_material_type_id?: number | null;
  hdf_sheet_material_name?: string | null;
  hdf_height_mm?: number | null;
  hdf_width_mm?: number | null;
  quantity?: number | null;
  area_m2: number;
  status: string;
  config_errors?: string[];
  config_revision?: number;
  is_stale?: boolean;
  production_status_id?: number | null;
  production_status_name?: string | null;
  production_status_locked?: boolean;
  version: number;
  cut_job?: CutDetailLastReadyJobRef | null;
  bazis_cut_sets?: Array<{ bazisCutSetId: number; name: string; quantity?: number; cutEnabled?: boolean; createdAtMs?: number }>;
}

// ============================================================================
// ORDER DETAILS
// ============================================================================

export interface OrderDetail {
  detail_id?: number;
  order_id?: number; // Will be set when saving
  detail_number: number;
  bazisNodeId?: number | null;

  // Dimensions
  height: number;
  width: number;
  quantity: number;
  area: number; // Auto-calculated: height × width

  // Materials and processing
  // Variant B: material_id is always NULL for order details (sheet_material_type_id is authoritative).
  material_id: number | null;
  sheet_material_type_id?: number | null;
  // SP3: server-resolved per-detail material name = COALESCE(sheet name, material
  // name) from order_details_view. Edit workspace reads this, not a materials map.
  material_name_resolved?: string | null;
  milling_type_id: number;
  hdf_parameter_override_mm?: number | null;
  edge_type_id: number;
  film_id?: number | null;

  // Costs
  milling_cost_per_sqm?: number | null;
  detail_cost?: number | null;

  // Additional
  note?: string | null;
  basis_project?: string | null;
  bazis_project_id?: number | null;
  basis_product?: string | null;
  basis_data?: string | null;
  basis_designation?: string | null;
  detail_name?: string | null;
  // Присадка: деталь требует присадки (auto-set при импорте Базис-PDF по слову в примечании).
  doweling?: boolean;
  priority: number;
  production_status_id?: number | null;
  production_status_name?: string | null;
  /** «Переделка»: current production round of the detail (read-only, backend read). */
  production_round?: number;
  joint_order_id?: number | null;

  // File links
  link_cutting_file?: string | null;
  link_cutting_image_file?: string | null;
  link_cad_file?: string | null;
  link_pdf_file?: string | null;
  cut_job?: CutDetailLastReadyJobRef | null;
  bath_cut_job?: CutDetailLastReadyJobRef | null;
  bazis_cut_sets?: Array<{ bazisCutSetId: number; name: string }>;
  bazis_projects?: Array<{
    bazisProjectId: number;
    bazisRevisionId: number;
    revisionNo: number;
    name: string;
  }>;

  // Management
  delete_flag?: boolean;
  version?: number;
  ref_key_1c?: string | null;
  created_by?: number;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;

  // Client-side only (for new records)
  temp_id?: number;
  /** UI-only empty grid row; never persisted or included in business totals. */
  is_placeholder?: boolean;
  /** UI-only: the «Цена за м²» the form put in by default (not a user entry while unchanged). */
  prefilled_milling_cost_per_sqm?: number | null;
}

// ============================================================================
// PAYMENTS
// ============================================================================

export interface Payment {
  payment_id?: number;
  order_id?: number; // Will be set when saving
  type_paid_id: number;
  amount: number;
  payment_date: Date | string;
  notes?: string | null;
  ref_key_1c?: string | null;
  created_by?: number;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;

  // Client-side only
  temp_id?: number;
}

// ============================================================================
// ORDER WORKSHOPS
// ============================================================================

export interface OrderWorkshop {
  order_workshop_id?: number;
  order_id?: number; // Will be set when saving
  workshop_id: number;
  production_status_id: number;

  // Dates
  received_date?: Date | string | null;
  started_date?: Date | string | null;
  completed_date?: Date | string | null;
  planned_completion_date?: Date | string | null;

  sequence_order?: number | null;
  notes?: string | null;
  responsible_employee_id?: number | null;
  delete_flag?: boolean;
  ref_key_1c?: string | null;
  created_by?: number;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;

  // Client-side only
  temp_id?: number;
}

// ============================================================================
// ORDER RESOURCE REQUIREMENTS
// ============================================================================

export interface OrderResourceRequirement {
  requirement_id?: number;
  order_id?: number; // Will be set when saving
  resource_type: 'material' | 'film' | 'edge' | string;

  // Resource IDs (depends on resource_type)
  material_id?: number | null;
  film_id?: number | null;
  edge_type_id?: number | null;

  // Quantities
  required_quantity: number;
  unit_id: number;
  waste_percentage?: number | null;
  final_quantity?: number | null;

  // Status and supplier
  requirement_status_id: number;
  supplier_id?: number | null;
  purchase_price?: number | null;

  // Relations
  requisition_id?: number | null;
  warehouse_id?: number | null;

  // Timestamps
  reserved_at?: Date | string | null;
  consumed_at?: Date | string | null;

  notes?: string | null;
  calculation_details?: string | null;
  is_active?: boolean;
  ref_key_1c?: string | null;
  created_by?: number;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;

  // Client-side only
  temp_id?: number;
}

// ============================================================================
// ORDER DOWELING LINKS (Many-to-Many связь заказов и присадок)
// ============================================================================

export interface OrderDowelingLink {
  order_doweling_link_id?: number;
  order_id: number;
  doweling_order_id: number;

  // Данные присадки (из join)
  doweling_order?: {
    doweling_order_id: number;
    doweling_order_name: string;
    design_engineer_id?: number | null;
    design_engineer?: string | null;
  };

  // Management and audit
  delete_flag?: boolean;
  version?: number;
  ref_key_1c?: string | null;
  created_by?: number;
  edited_by?: number | null;
  created_at?: Date | string;
  updated_at?: Date | string;

  // Client-side only
  temp_id?: number;
}

// ============================================================================
// FORM VALUES (Combined type for the entire order form)
// ============================================================================

export interface OrderFormValues {
  catalogLines?: import('../utils/orderCatalogLines').OrderCatalogLine[];
  deletedCatalogLineIds?: number[];
  // Header
  header: Order;

  // Child tables
  details: OrderDetail[];
  hdfDetails?: OrderHdfDetail[];
  dirtyHdfDetailIds?: number[];
  payments: Payment[];
  workshops: OrderWorkshop[];
  requirements: OrderResourceRequirement[];
  dowelingLinks: OrderDowelingLink[];

  // Transient command intent: only rows added by PDF Basis import.
  // Deliberately excluded from persisted draft storage and server responses.
  pdfImportCandidateTempIds?: number[];

  // Deleted items (track for deletion on server)
  deletedDetails?: number[];
  deletedHdfDetails?: number[];
  deletedPayments?: number[];
  deletedWorkshops?: number[];
  deletedRequirements?: number[];
  deletedDowelingLinks?: number[];

  // Form metadata
  isDirty?: boolean;
  version?: number;
  idempotencyKey?: string;
}

// ============================================================================
// COMPUTED TOTALS
// ============================================================================

export interface OrderTotals {
  positions_count: number; // Количество позиций (записей деталей)
  parts_count: number; // Количество деталей (сумма quantity)
  total_area: number;
  total_paid: number;
  total_amount: number; // Сумма всех detail_cost
}

// ============================================================================
// FORM MODE
// ============================================================================

export type OrderFormMode = 'create' | 'edit';

// ============================================================================
// VALIDATION ERROR
// ============================================================================

export interface OrderValidationError {
  field: string;
  message: string;
  section?: 'header' | 'details' | 'payments' | 'workshops' | 'requirements';
  index?: number; // For array items
}

// ============================================================================
// PRODUCTION STATUS
// ============================================================================

export interface ProductionStatus {
  production_status_id: number;
  production_status_name: string;
  production_status_code: string;
  sort_order: number;
  color?: string | null;
  description?: string | null;
  is_active: boolean;
}

// ============================================================================
// PRODUCTION STATUS EVENTS (Журнал прохождения этапов производства)
// ============================================================================

export interface ProductionStatusEvent {
  event_id: number;
  order_id?: number | null;
  detail_id?: number | null;
  production_status_id: number;
  event_at: Date | string;
  event_by?: number | null;
  note?: string | null;
  payload?: Record<string, unknown>;
  /** «Переделка»: production round of the mark (migration 274; absent before it = 1). */
  round_no?: number | null;
}

// ============================================================================
// PRODUCTION STATUS CODE TO LETTER MAPPING
// ============================================================================

export const PRODUCTION_STATUS_CODE_LETTERS: Record<string, string> = {
  new: 'Н',
  drawn: 'О',
  saw: 'Б',
  film_purchase: 'П',
  cut: 'Р',
  drilled: 'С',
  sanded: 'Ш',
  stocked: 'К',
  laminated: 'З',
  packed: 'У',
  issued: 'В',
};

// Порядок отображения букв (по sort_order)
export const PRODUCTION_STATUS_DISPLAY_ORDER = [
  'new',
  'drawn',
  'saw',
  'film_purchase',
  'cut',
  'drilled',
  'sanded',
  'stocked',
  'laminated',
  'packed',
  'issued',
];
