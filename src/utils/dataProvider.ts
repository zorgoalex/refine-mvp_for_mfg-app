import { humanNameError, REFERENCE_NAME_LIMITS } from '@shared/human-name';
// Minimal Hasura GraphQL data provider for Refine (MVP)
// Implements: getList, getOne, create, update, deleteOne

import { authStorage, isTokenExpired, refreshAccessToken } from './auth';
import { authSession } from '../api/authSession';
import { logGraphQLError } from './notificationLogger';
import { clientPhonesApi } from '../api/clientPhonesApi';
import { ordersApi } from '../api/ordersApi';
import { paymentsApi } from '../api/paymentsApi';
import { usersApi } from '../api/usersApi';
import { isApiError } from '../api/apiError';
import { notifyOrderFormReferencesChanged } from '../api/orderFormReferenceEvents';
import type { ClientPhoneDto } from '../api/types/clientPhoneApi.types';
import type { PaymentDto } from '../api/types/paymentApi.types';
import type { UserDto, UserListQuery } from '../api/types/userApi.types';
import type { UserRole } from '../api/types/authApi.types';
import { featureFlags } from '../config/featureFlags';
import { getRuntimeHasuraUrl } from '../config/runtimeConfig';
import {
  getBackendOrderOneIfEnabled,
  getBackendOrdersListIfEnabled,
} from '../query/orderPrimaryBootstrap';
import { filterIdsOf, ORDER_DETAIL_FILTERS, ORDER_FILM_FILTER_FIELD, ORDER_MY_ORDERS_FILTER_FIELD } from '../query/orderMillingFilter';
import { canMutateHasuraResource, canQueryHasuraResource, type HasuraWriteOperation } from './resourcePermissions';
import { getCurrentUserRoleKey } from './resourceVisibility';
import { financialFieldPath, flattenFinancialRows, flattenFinancials, selectionWithFinancials } from './hasuraFinancials';

type AnyObject = Record<string, any>;

/** Strip the backend-owned settlement kind of a payment type (migration 314; written only by the 1C write mappings). */
export function stripPaymentTypeBackendOwnedFields(value: AnyObject): AnyObject {
  const { settlement_kind: _settlementKind, ...rest } = value;
  return rest;
}

function stripPaymentTypeOwned(resource: string, value: AnyObject): AnyObject {
  return resource === "payment_types" ? stripPaymentTypeBackendOwnedFields(value) : value;
}

/** Strip columns whose values can only be written by catalog-import backend commands. */
export function stripFilmCatalogOwnedFields(value: AnyObject): AnyObject {
  const { canonical_film_id: _canonicalFilmId, catalog_key: _catalogKey, ref_key_1c: _refKey1c, ...rest } = value;
  return rest;
}

interface HasuraRequestOptions {
  cache?: RequestCache;
}

const HASURA_NOT_CONFIGURED_ERROR = {
  message: 'Не настроен адрес Hasura (GraphQL)',
  statusCode: 503,
};

function normalizeHasuraUrl(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function getConfiguredHasuraUrl(): string | null {
  return (
    normalizeHasuraUrl(getRuntimeHasuraUrl()) ??
    normalizeHasuraUrl((import.meta as any).env?.VITE_HASURA_GRAPHQL_URL) ??
    normalizeHasuraUrl(
      (globalThis as { process?: { env?: Record<string, unknown> } }).process?.env
        ?.VITE_HASURA_GRAPHQL_URL,
    )
  );
}

function hasHasuraUrl(): boolean {
  return getConfiguredHasuraUrl() !== null;
}

function getHasuraUrl(): string {
  const hasuraUrl = getConfiguredHasuraUrl();
  if (!hasuraUrl) {
    throw HASURA_NOT_CONFIGURED_ERROR;
  }
  return hasuraUrl;
}

const ID_COLUMNS: Record<string, string> = {
  orders_view: "order_id",
  orders: "order_id",
  order_details_view: "detail_id",
  doweling_orders_view: "doweling_order_id",
  doweling_orders: "doweling_order_id",
  order_doweling_links: "order_doweling_link_id",
  clients_analytics_view: "client_id",
  payments_view: "payment_id",
  materials: "material_id",
  material_types: "material_type_id",
  vendors: "vendor_id",
  suppliers: "supplier_id",
  milling_types: "milling_type_id",
  films: "film_id",
  clients: "client_id",
  film_types: "film_type_id",
  edge_types: "edge_type_id",
  order_statuses: "order_status_id",
  payment_statuses: "payment_status_id",
  payment_types: "type_paid_id",
  // New resources from schema v11.4:
  units: "unit_id",
  roles: "role_id",
  employees: "employee_id",
  users: "user_id",
  workshops: "workshop_id",
  work_centers: "workcenter_id",
  requisition_statuses: "requisition_status_id",
  movements_statuses: "movement_status_id",
  material_transaction_types: "transaction_type_id",
  transaction_direction: "direction_type_id",
  production_statuses: "production_status_id",
  production_status_events: "event_id",
  resource_requirements_statuses: "requirement_status_id",
  order_workshops: "order_workshop_id",
  order_resource_requirements: "requirement_id",
  order_details: "detail_id",
  payments: "payment_id",
  client_phones: "phone_id",
  app_settings: "setting_id",
  // VLM configuration tables
  vlm_providers: "provider_id",
  vlm_provider_models: "provider_model_id",
  vlm_prompts: "prompt_id",
  sheet_material_types: "sheet_material_type_id",
};

// Resources with is_active field - automatically filter by is_active = true in getList
const ACTIVE_FILTERED_RESOURCES = [
  // Reference tables (справочники)
  // NOTE: "units" does NOT have is_active field in schema v11.5
  "clients",
  "edge_types",
  "film_types",
  "films",
  "materials",
  "material_types",
  "vendors",
  "suppliers",
  "milling_types",
  "payment_types",
  "payment_statuses",
  "order_statuses",
  // Logistics & statuses (логистика и статусы)
  "requisition_statuses",
  "movements_statuses",
  "material_transaction_types",
  "transaction_direction",
  // Production resources (производственные ресурсы)
  "employees",
  "users",
  "workshops",
  "work_centers",
  "production_statuses",
  "resource_requirements_statuses",
  "app_settings",
  // VLM configuration tables
  "vlm_providers",
  "vlm_provider_models",
  "vlm_prompts",
  "sheet_material_types",
];

const RESOURCE_FIELDS: Record<string, string[]> = {
  // Read-only aggregate view
  orders_view: [
    "order_id",
    "order_name",
    "order_name_numeric",
    "client_id",
    "project_id",
    "project_code",
    "order_full_number",
    "client_name",
    "order_date",
    "priority",
    "doweling_order_id",
    "doweling_order_name",
    "design_engineer",
    "completion_date",
    "planned_completion_date",
    "order_status_name",
    "payment_status_name",
    "production_status_name",
    "production_detail_count",
    "production_unassigned_count",
    "production_distinct_status_count",
    "issue_date",
    "total_amount",
    "final_amount",
    "discount",
    "surcharge",
    "paid_amount",
    "payment_date",
    "parts_count",
    "total_area",
    "milling_type_name",
    "edge_type_name",
    "film_name",
    "material_name",
    "sheet_material_type_id",
    "link_cutting_file",
    "link_cutting_image_file",
    "notes",
    "order_ref_key_1c",
    "client_ref_key_1c",
    "manager_id",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
    "version",
  ],
  // Base orders table (for edit)
  orders: [
    "order_id",
    "order_name",
    "order_date",
    "client_id",
    "manager_id",
    "order_status_id",
    "payment_status_id",
    "priority",
    "planned_completion_date",
    "completion_date",
    "issue_date",
    "total_amount",
    "discount",
    "surcharge",
    "final_amount",
    "paid_amount",
    "payment_date",
    "parts_count",
    "total_area",
    // Legacy fields
    "material_id",
    // SP3: order-header sheet material + durable SP3-era marker
    "sheet_material_type_id",
    "sheet_eligible",
    "milling_type_id",
    "edge_type_id",
    "film_id",
    // File links
    "link_cutting_file",
    "link_cutting_image_file",
    "link_cad_file",
    "link_pdf_file",
    // Notes
    "notes",
    // Reference key
    "ref_key_1c",
    // Audit fields
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
    "version",
    // Relationship: doweling links (many-to-many)
    "order_doweling_links(where: { delete_flag: { _eq: false } }) { order_doweling_link_id order_id doweling_order_id doweling_order { doweling_order_id doweling_order_name design_engineer_id } }",
  ],
  materials: [
    "material_id",
    "material_name",
    "sort_order",
    "unit_id",
    "unit { unit_id unit_code unit_name unit_symbol }",
    "material_type_id",
    "material_type { material_type_id material_type_name }",
    "vendor_id",
    "vendor { vendor_id vendor_name }",
    "default_supplier_id",
    "default_supplier { supplier_id supplier_name }",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  material_types: [
    "material_type_id",
    "material_type_name",
    "sort_order",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  
  milling_types: [
    "milling_type_id",
    "milling_type_name",
    "cost_per_sqm",
    "min_width_mm",
    "min_height_mm",
    "hdf_enabled",
    "hdf_edge_mm",
    "sort_order",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  films: [
    "film_id",
    "film_name",
    "sort_order",
    "film_type_id",
    "vendor_id",
    "film_texture",
    "is_active",
    "ref_key_1c",
    "canonical_film_id",
    "nomenclature_type",
    "nomenclature_category",
    "note",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  clients: [
    "client_id",
    "client_name",
    "person_type",
    "sort_order",
    "ref_key_1c",
    "is_active",
    "notes",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  client_phones: [
    "phone_id",
    "client_id",
    "phone_number",
    "phone_type",
    "is_primary",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  app_settings: [
    "setting_id",
    "setting_key",
    "value_json",
    "description",
    "is_active",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  // VLM configuration tables
  vlm_providers: [
    "provider_id",
    "sort_order",
    "name",
    "priority",
    "is_active",
    "is_default",
    "notes",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  vlm_provider_models: [
    "provider_model_id",
    "provider_id",
    "sort_order",
    "name",
    "priority",
    "is_active",
    "is_default",
    "thinking",
    "total_context",
    "max_output",
    "input_price",
    "output_price",
    "cache_read",
    "cache_write",
    "sys_prompt",
    "input_modalities",
    "output_modalities",
    "notes",
    "vlm_provider { provider_id name is_active is_default }",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  vlm_prompts: [
    "prompt_id",
    "namespace",
    "name",
    "version",
    "lang",
    "tags",
    "priority",
    "is_active",
    "is_default",
    "notes",
    "prompt_id_deno",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  sheet_material_types: [
    "sheet_material_type_id", "name",
    "sort_order",
    "material_type_id", "material_type { material_type_id material_type_name }",
    "unit_id", "unit { unit_id unit_code unit_name unit_symbol }",
    "supplier_id", "supplier { supplier_id supplier_name }",
    "vendor_id", "vendor { vendor_id vendor_name }",
    "supplier_article", "texture", "color",
    "conversion_key",
    "thickness_mm", "width_mm", "height_mm",
    "is_active", "is_cuttable", "version", "ref_key_1c",
    "created_by", "edited_by", "created_at", "updated_at",
  ],
  film_types: [
    "film_type_id",
    "film_type_name",
    "sort_order",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  edge_types: [
    "edge_type_id",
    "edge_type_name",
    "sort_order",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  vendors: [
    "vendor_id",
    "vendor_name",
    "sort_order",
    "contact_info",
    "material_type_id",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  suppliers: [
    "supplier_id",
    "supplier_name",
    "sort_order",
    "address",
    "contact_person",
    "phone",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  order_statuses: [
    "order_status_id",
    "order_status_name",
    "order_status_code",
    "sort_order",
    "color",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  payment_statuses: [
    "payment_status_id",
    "payment_status_name",
    "sort_order",
    "color",
    "description",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  payment_types: [
    "type_paid_id",
    "type_paid_name",
    "sort_order",
    "is_active",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  // New resources from schema v11.4:
  units: [
    "unit_id",
    "unit_code",
    "unit_name",
    "unit_symbol",
    "sort_order",
    "decimals",
    "ref_key_1c",
  ],
  roles: [
    "role_id",
    "role_name",
    "role_description",
    "is_active",
    "ref_key_1c",
  ],
  employees: [
    "employee_id",
    "position",
    "full_name",
    "note",
    "is_active",
    "ref_key_1c",
  ],
  users: [
    "user_id",
    "username",
    "role_id",
    "role { role_id role_name }",
    "employee_id",
    "employee { employee_id full_name }",
    "is_active",
    "last_login_at",
    "ref_key_1c",
  ],
  workshops: [
    "workshop_id",
    "workshop_name",
    "sort_order",
    "address",
    "responsible_employee_id",
    "employee { employee_id full_name }",
    "is_active",
    "ref_key_1c",
  ],
  work_centers: [
    "workcenter_id",
    "workcenter_code",
    "workcenter_name",
    "sort_order",
    "workshop_id",
    "workshop { workshop_id workshop_name }",
    "is_active",
    "ref_key_1c",
  ],
  requisition_statuses: [
    "requisition_status_id",
    "requisition_status_name",
    "sort_order",
    "is_active",
    "description",
  ],
  movements_statuses: [
    "movement_status_id",
    "movement_status_code",
    "movement_status_name",
    "sort_order",
    "is_active",
    "description",
  ],
  material_transaction_types: [
    "transaction_type_id",
    "transaction_type_name",
    "direction_type_id",
    "direction { direction_type_id direction_code direction_name }",
    "affects_stock",
    "requires_document",
    "sort_order",
    "is_active",
    "description",
  ],
  transaction_direction: [
    "direction_type_id",
    "direction_code",
    "direction_name",
    "sort_order",
    "description",
    "is_active",
  ],
  production_statuses: [
    "production_status_id",
    "production_status_name",
    "production_status_code",
    "sort_order",
    "color",
    "description",
    "is_active",
    "ref_key_1c",
  ],
  production_status_events: [
    "event_id",
    "order_id",
    "detail_id",
    "production_status_id",
    "event_at",
    "event_by",
    "note",
    "payload",
    "round_no",
  ],
  resource_requirements_statuses: [
    "requirement_status_id",
    "requirement_status_code",
    "requirement_status_name",
    "sort_order",
    "is_active",
    "description",
    "ref_key_1c",
  ],
  order_workshops: [
    "order_workshop_id",
    "order_id",
    "workshop_id",
    "production_status_id",
    "received_date",
    "started_date",
    "completed_date",
    "planned_completion_date",
    "sequence_order",
    "notes",
    "responsible_employee_id",
    "delete_flag",
    "ref_key_1c",
  ],
  order_resource_requirements: [
    "requirement_id",
    "order_id",
    "resource_type",
    "material_id",
    "film_id",
    "edge_type_id",
    "required_quantity",
    "unit_id",
    "waste_percentage",
    "final_quantity",
    "requirement_status_id",
    "supplier_id",
    "purchase_price",
    "requisition_id",
    "warehouse_id",
    "reserved_at",
    "consumed_at",
    "notes",
    "calculation_details",
    "is_active",
    "ref_key_1c",
  ],
  order_details: [
    "detail_id",
    "order_id",
    "detail_number",
    "height",
    "width",
    "quantity",
    "area",
    "material_id",
    "sheet_material_type_id",
    "milling_type_id",
    "edge_type_id",
    "film_id",
    "milling_cost_per_sqm",
    "detail_cost",
    "note",
    "basis_project",
    "basis_product",
    "basis_data",
    "basis_designation",
    "doweling",
    "detail_name",
    "priority",
    "production_status_id",
    "joint_order_id",
    "link_cutting_file",
    "link_cutting_image_file",
    "link_cad_file",
    "link_pdf_file",
    "delete_flag",
    "version",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  // SP3 read-only view: per-detail server-resolved material_name =
  // COALESCE(sheet name, material name). Display reads from here so it never
  // needs sheet_materials.view nor a (hidden) shadow materials row.
  order_details_view: [
    "detail_id",
    "order_id",
    "detail_number",
    "detail_name",
    "height",
    "width",
    "quantity",
    "area",
    "material_id",
    "sheet_material_type_id",
    "material_name",
    "milling_type_id",
    "edge_type_id",
    "film_id",
    "milling_cost_per_sqm",
    "detail_cost",
    "priority",
    "production_status_id",
    "joint_order_id",
    "note",
    "basis_project",
    "basis_product",
    "basis_data",
    "basis_designation",
    "doweling",
    "link_cutting_file",
    "link_cutting_image_file",
    "link_cad_file",
    "link_pdf_file",
    "ref_key_1c",
  ],
  payments: [
    "payment_id",
    "order_id",
    "type_paid_id",
    "amount",
    "payment_date",
    "notes",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  // Doweling orders (присадка)
  doweling_orders_view: [
    "doweling_order_id",
    "doweling_order_name",
    "order_id",
    "order_name",
    "client_id",
    "client_name",
    "doweling_order_date",
    "payment_status_name",
    "production_status_name",
    "issue_date",
    "total_amount",
    "final_amount",
    "discount",
    "surcharge",
    "paid_amount",
    "payment_date",
    "parts_count",
    "milling_type_name",
    "edge_type_name",
    "material_name",
    "design_engineer_id",
    "design_engineer",
    "operator_id",
    "operator",
    "link_cad_file",
    "link_pdf_file",
    "version",
    "order_ref_key_1c",
    "client_ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
    "delete_flag",
    "client_source",
    "bazis_xml_count",
  ],
  doweling_orders: [
    "doweling_order_id",
    "doweling_order_name",
    "client_id",
    "client_source",
    "doweling_order_date",
    "order_id",
    "payment_status_id",
    "production_status_id",
    "issue_date",
    "total_amount",
    "final_amount",
    "discount",
    "surcharge",
    "paid_amount",
    "payment_date",
    "parts_count",
    "design_engineer_id",
    "operator_id",
    "link_cad_file",
    "link_pdf_file",
    "delete_flag",
    "version",
    "ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  order_doweling_links: [
    "order_doweling_link_id",
    "order_id",
    "doweling_order_id",
    "delete_flag",
    "version",
    "doweling_order { doweling_order_id doweling_order_name design_engineer_id operator_id production_status_id doweling_order_date parts_count issue_date }",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
  ],
  // Clients analytics view (агрегированные данные по клиентам)
  clients_analytics_view: [
    "client_id",
    "client_name",
    "primary_phone",
    "all_phones",
    "is_active",
    "notes",
    "orders_total_count",
    "orders_in_progress_count",
    "orders_completed_count",
    "first_order_date",
    "last_order_date",
    "total_amount_sum",
    "final_amount_sum",
    "discount_sum",
    "surcharge_sum",
    "paid_amount_sum",
    "debt_sum",
    "parts_count_sum",
    "total_area_sum",
    "payments_count",
    "payments_total",
    "last_payment_date",
    "last_order_id",
    "last_order_name",
    "last_order_date_exact",
    "last_order_status_name",
    "last_payment_status_name",
    "last_order_total_amount",
    "last_order_final_amount",
    "last_order_paid_amount",
    "has_debt",
    "days_since_last_order",
    "created_at",
    "updated_at",
    "ref_key_1c",
    "created_by",
    "edited_by",
  ],
  // Payments analytics view (агрегированные данные по платежам)
  payments_view: [
    "payment_id",
    "order_id",
    "amount",
    "payment_date",
    "type_paid_id",
    "type_paid_name",
    "notes",
    "order_name",
    "order_date",
    "priority",
    "completion_date",
    "planned_completion_date",
    "issue_date",
    "client_id",
    "client_name",
    "total_amount",
    "final_amount",
    "discount",
    "surcharge",
    "order_paid_amount_field",
    "order_effective_final_amount",
    "total_payments_for_order",
    "cumulative_payment_for_order",
    "payment_sequence_number",
    "order_balance_total",
    "order_balance_after_this_payment",
    "paid_amount_mismatch",
    "order_status_id",
    "order_status_name",
    "payment_status_id",
    "payment_status_name",
    "production_status_id",
    "production_status_name",
    "production_detail_count",
    "production_unassigned_count",
    "production_distinct_status_count",
    "delete_flag",
    "version",
    "payment_ref_key_1c",
    "created_by",
    "edited_by",
    "created_at",
    "updated_at",
    "order_ref_key_1c",
    "client_ref_key_1c",
  ],
};

const REQUIRED_FIELDS: Record<string, string[]> = {
  film_vendors: ["film_vendor_name"],
  film_types: ["film_type_name"],
  doweling_orders: ["doweling_order_name", "payment_status_id", "design_engineer_id", "operator_id"],
  material_types: ["material_type_name"],
  vendors: ["vendor_name"],
  edge_types: ["edge_type_name"],
  order_statuses: ["order_status_name"],
  payment_statuses: ["payment_status_name"],
  payment_types: ["type_paid_name"],
  suppliers: ["supplier_name"],
  // New resources from schema v11.4:
  units: ["unit_code", "unit_name"],
  employees: ["position", "full_name"],
  users: ["username"],
  order_details: ["order_id", "detail_number", "height", "width", "quantity", "area", "material_id", "milling_type_id", "edge_type_id"],
  payments: ["order_id", "type_paid_id", "amount", "payment_date"],
  workshops: ["workshop_name"],
  work_centers: ["workcenter_code", "workcenter_name"],
  requisition_statuses: ["requisition_status_name"],
  movements_statuses: ["movement_status_code", "movement_status_name"],
  material_transaction_types: ["transaction_type_name"],
  transaction_direction: ["direction_code", "direction_name"],
  production_statuses: ["production_status_name"],
  resource_requirements_statuses: ["requirement_status_code", "requirement_status_name"],
  order_workshops: ["order_id", "workshop_id", "production_status_id"],
  order_resource_requirements: ["order_id", "resource_type", "required_quantity", "unit_id", "requirement_status_id"],
};

// Temporary workaround for tables where PK has NOT NULL without default/identity in the actual DB
// Generates a BIGINT ID on the client if not provided
// NOTE: schema v11.4 has IDENTITY for all tables, so this is no longer needed
const FORCE_PK_ON_INSERT: Record<string, boolean> = {
  // film_vendors: true,  // REMOVED: now has IDENTITY in schema v11.4
};

/**
 * Создает заголовки для GraphQL запросов
 * Автоматически добавляет JWT токен из localStorage
 * Обновляет токен если он истек
 */
const headers = async () => {
  let token = authStorage.getAccessToken();

  // Проверить и обновить токен если истек
  if (token && isTokenExpired(token)) {
    const newToken = await refreshAccessToken();
    token = newToken || token;
  }

  return {
    "Content-Type": "application/json",
    ...(token && { "Authorization": `Bearer ${token}` }),
  };
};

// Helper to parse error messages into user-friendly text
const parsePostgresError = (message: string): string => {
  // Authentication errors from Hasura
  if (message.includes('Missing') && message.includes('Authorization')) {
    return 'Сессия истекла. Пожалуйста, войдите в систему заново.';
  }
  if (message.includes('JWT') && message.includes('authentication')) {
    return 'Сессия истекла. Пожалуйста, войдите в систему заново.';
  }
  if (message.includes('Could not verify JWT')) {
    return 'Ошибка авторизации. Пожалуйста, войдите в систему заново.';
  }

  // Unique constraint violations
  if (message.includes('duplicate key value violates unique constraint')) {
    const constraintMatch = message.match(/constraint "(.+?)"/);
    const constraint = constraintMatch ? constraintMatch[1] : 'unique constraint';

    // Parse constraint name to field name
    if (constraint.includes('_name')) {
      return 'Это название уже существует. Пожалуйста, используйте другое.';
    }
    if (constraint.includes('_code')) {
      return 'Этот код уже существует. Пожалуйста, используйте другой.';
    }
    if (constraint.includes('sort_order')) {
      return 'Порядок сортировки должен быть уникальным. Это значение уже используется.';
    }
    return `Значение должно быть уникальным (${constraint})`;
  }

  // NOT NULL violations
  if (message.includes('null value in column') && message.includes('violates not-null constraint')) {
    const columnMatch = message.match(/column "(.+?)"/);
    const column = columnMatch ? columnMatch[1] : 'поле';
    return `Поле "${column}" обязательно для заполнения`;
  }

  // Foreign key violations
  if (message.includes('violates foreign key constraint')) {
    return 'Невозможно удалить запись, так как она используется в других таблицах';
  }

  // Check constraint violations
  if (message.includes('violates check constraint')) {
    const constraintMatch = message.match(/constraint "(.+?)"/);
    const constraint = constraintMatch ? constraintMatch[1] : '';
    if (constraint.includes('positive') || constraint.includes('non_negative')) {
      return 'Значение должно быть положительным числом';
    }
    return 'Значение не соответствует требованиям валидации';
  }

  // Default: return original message
  return message;
};

const gqlRequest = async (
  query: string,
  variables?: AnyObject,
  options: HasuraRequestOptions = {},
): Promise<any> => {
  const hasuraUrl = getHasuraUrl();
  const res = await fetch(hasuraUrl, {
    method: "POST",
    ...(options.cache ? { cache: options.cache } : {}),
    headers: await headers(),
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
  const json = await res.json();

  if (!res.ok || json.errors) {
    const rawMessage = json?.errors?.[0]?.message || res.statusText;
    const message = parsePostgresError(rawMessage);
    const statusCode = !res.ok ? res.status : 400;

    // Логируем ошибку в систему уведомлений
    logGraphQLError({ message, statusCode }, 'GraphQL запрос');

    throw { message, statusCode };
  }

  return json.data;
};

function hasuraRequestOptionsFromMeta(meta: unknown): HasuraRequestOptions {
  if (!meta || typeof meta !== 'object') return {};
  const candidate = meta as {
    cache?: unknown;
    fetchOptions?: { cache?: unknown };
  };
  const cache = candidate.fetchOptions?.cache ?? candidate.cache;
  return isRequestCacheValue(cache) ? { cache } : {};
}

function isRequestCacheValue(value: unknown): value is RequestCache {
  return (
    value === 'default'
    || value === 'force-cache'
    || value === 'no-cache'
    || value === 'no-store'
    || value === 'only-if-cached'
    || value === 'reload'
  );
}

const escapeValue = (v: any) => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // ISO for Date
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  return JSON.stringify(v);
};

const sanitizeVariables = (input: AnyObject, resource?: string) => {
  const out: AnyObject = {};

  // Keys that should be treated as numeric even if provided as strings
  // (explicit whitelist to avoid breaking string fields like order_name/unit_code)
  const NUMERIC_FIELDS = new Set([
    // common numbers
    "quantity",
    "height",
    "width",
    "area",
    "priority",
    "discount",
    "final_amount",
    "total_amount",
    "paid_amount",
    "amount",
    "payment_amount",
    "milling_cost_per_sqm",
    "detail_cost",
    "purchase_price",
    "required_quantity",
    "waste_percentage",
    "final_quantity",
    "sequence_order",
    "sort_order",
    "decimals",
    "version",
  ]);

  // Keys that should remain strings even if they look numeric
  const FORCE_STRING_FIELDS = new Set([
    "password_hash",
    "ref_key_1c",
    "order_name",
    "unit_code",
    "unit_name",
    "direction_code",
  ]);

  // Heuristics for string-like keys
  const isStringLikeKey = (key: string) =>
    /(_name|_code|^link_|notes?$|description|address|contact|_file|_ref)/i.test(key) ||
    FORCE_STRING_FIELDS.has(key);

  // Heuristics for numeric-like keys
  const isNumericLikeKey = (key: string) => key.endsWith("_id") || NUMERIC_FIELDS.has(key);

  const isNumericString = (val: string) => /^\d+(?:\.\d+)?$/.test(val);

  for (const [k, v] of Object.entries(input || {})) {
    if (v === "") {
      out[k] = null;
      continue;
    }

    if (typeof v === "string") {
      const nameLimits = k === 'full_name' && resource === 'users' ? [0, 255] : REFERENCE_NAME_LIMITS[k];
      if (nameLimits) {
        const error = humanNameError(v, nameLimits[1], nameLimits[0]);
        if (error) throw new Error(error);
        out[k] = v.trim();
        continue;
      }
      if (isStringLikeKey(k)) {
        out[k] = v; // keep as string
        continue;
      }
      if (isNumericLikeKey(k) && isNumericString(v)) {
        out[k] = Number(v);
        continue;
      }
      out[k] = v; // default: keep as string
      continue;
    }

    out[k] = v;
  }
  return out;
};

const GRAPHQL_FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const scalarFieldsFor = (resource: string): Set<string> | null => {
  const fields = RESOURCE_FIELDS[resource];
  if (!fields) return null;
  return new Set(fields.filter((field) => GRAPHQL_FIELD_NAME.test(field)));
};

const filterValidResourceFields = (resource: string, items?: any[]) => {
  if (!items || items.length === 0) return [];
  const fields = scalarFieldsFor(resource);
  return items.filter((item) => {
    const field = item?.field;
    if (typeof field !== "string" || !GRAPHQL_FIELD_NAME.test(field)) return false;
    return fields ? fields.has(field) : true;
  });
};

// A money field (access groups «финансы») is sorted / filtered through the `financials` relationship, or dropped for
// a user without orders.view_financials (hasuraFinancials.ts).
const nestFinancial = (resource: string, field: string, inner: string): string | null => {
  const path = financialFieldPath(resource, field, authSession.getUser());
  if (path === null) return null;
  return path ? `{ ${path}: { ${field}: ${inner} } }` : `{ ${field}: ${inner} }`;
};

const buildOrderBy = (resource: string, sorters?: any[]) => {
  const safeSorters = filterValidResourceFields(resource, sorters);
  const parts = safeSorters
    .map((s) => nestFinancial(resource, s.field, s.order === "desc" ? "desc" : "asc"))
    .filter((part): part is string => part !== null);
  if (parts.length === 0) return "";
  return `, order_by: [${parts.join(", ")}]`;
};

/** Reference lists whose URL-synced filters are typed back (see `referenceUrlScalar`). */
const REFERENCE_URL_SCALAR_RESOURCES: ReadonlySet<string> = new Set([
  'materials', 'sheet_material_types', 'film_types', 'material_types', 'edge_types', 'milling_types',
  'extra_resources', 'vendors', 'film_vendors', 'units', 'catalog_items', 'workshops', 'work_centers',
  'order_workshops', 'production_statuses', 'order_statuses', 'payment_statuses', 'requisition_statuses',
  'resource_requirements_statuses', 'movements_statuses', 'material_transaction_types', 'transaction_direction',
  'payment_types', 'employees', 'suppliers',
]);

/** Boolean columns of the reference lists whose names do not start with `is_` (filters «Да / Нет»). */
const REFERENCE_BOOLEAN_FIELDS: ReadonlySet<string> = new Set(['affects_stock', 'requires_document', 'texture']);

/** Number columns of the reference lists (column header filters keep their values in the URL as text). */
const REFERENCE_NUMBER_FIELDS: ReadonlySet<string> = new Set([
  'thickness_mm', 'width_mm', 'height_mm', 'decimals', 'cost_per_sqm', 'min_width_mm', 'sequence_order',
]);

/** `is_*` and the boolean columns above → boolean; `*_id`, `sort_order`, the number columns above and range bounds → number, when the string is exactly that. */
export function referenceUrlScalar(field: unknown, operator: unknown, value: unknown): unknown {
  if (typeof value !== 'string' || typeof field !== 'string') return value;
  if (field.startsWith('is_') || REFERENCE_BOOLEAN_FIELDS.has(field)) return value === 'true' ? true : value === 'false' ? false : value;
  const numeric = value.trim() !== '' && Number.isFinite(Number(value));
  if (numeric && (field.endsWith('_id') || field === 'sort_order' || REFERENCE_NUMBER_FIELDS.has(field) || operator === 'gte' || operator === 'lte')) return Number(value);
  return value;
}

const mapOperator = (op: string) => {
  switch (op) {
    case "eq":
      return "_eq";
    case "ne":
      return "_neq";
    case "lt":
      return "_lt";
    case "lte":
      return "_lte";
    case "gt":
      return "_gt";
    case "gte":
      return "_gte";
    case "contains":
      return "_ilike";
    case "startswith":
      return "_ilike";
    case "endswith":
      return "_ilike";
    case "in":
      return "_in";
    case "null":
      return "_is_null";
    default:
      return "_eq";
  }
};

const normalizeContains = (op: string, value: any) => {
  if (op === "contains") return `%${value}%`;
  if (op === "startswith") return `${value}%`;
  if (op === "endswith") return `%${value}`;
  return value;
};

/**
 * «Фрезеровка» of the orders list when the other filters need Hasura (amounts, Базис-проект, another author):
 * orders_view has no relation to the details, so the orders with such a detail are found first and narrow the list by id.
 */
const resolveOrderDetailFilters = async (filters: any[]): Promise<any[]> => {
  let result = filters;
  for (const { field, column } of ORDER_DETAIL_FILTERS) {
    let ids = filters.filter((filter) => filter?.field === field).flatMap((filter) => filterIdsOf(filter.value));
    result = result.filter((filter) => filter?.field !== field);
    if (ids.length === 0) continue;
    if (column === 'sheet_material_type_id' && !featureFlags.sheetMaterialsReads) {
      throw new Error('Фильтр по материалу недоступен');
    }
    if (field === ORDER_FILM_FILTER_FIELD) {
      // Old details keep the merged duplicates of a film: the chosen film stands for them too (as in the backend).
      // A saved link may hold a film merged since: its canonical film stands for the whole set.
      type FilmRow = { film_id: number; canonical_film_id: number | null };
      const chosen: { films?: FilmRow[] } = await gqlRequest(`query { films(where: { film_id: { _in: [${ids.join(', ')}] } }) { film_id canonical_film_id } }`);
      ids = [...new Set([...ids, ...(chosen.films ?? []).map((row) => row.canonical_film_id ?? row.film_id)])];
      const merged: { films?: FilmRow[] } = await gqlRequest(`query { films(where: { canonical_film_id: { _in: [${ids.join(', ')}] } }) { film_id } }`);
      ids = [...new Set([...ids, ...(merged.films ?? []).map((row) => row.film_id)])];
    }
    const data = await gqlRequest(`
    query {
      order_details(
        distinct_on: [order_id], order_by: [{ order_id: asc }],
        where: { delete_flag: { _eq: false }, ${column}: { _in: [${ids.join(', ')}] } }
      ) { order_id }
    }
  `);
    const orderIds = (data.order_details ?? []).map((row: { order_id: number }) => row.order_id);
    result = [...result, { field: 'order_id', operator: 'in', value: orderIds }];
  }
  return result;
};

const buildWhere = (resource: string, filters?: any[]) => {
  const safeFilters = filterValidResourceFields(resource, filters);
  if (safeFilters.length === 0) return "";
  const andParts = safeFilters.map((f) => {
    const op = mapOperator(f.operator);
    let val = normalizeContains(f.operator, f.value);
    // URL-synced Refine filters arrive as strings; GraphQL requires typed film scalars.
    if (resource === "films") {
      const scalar = (value: unknown) => {
        if (["is_active", "film_texture"].includes(f.field)) return parseBooleanFilter(value) ?? value;
        if (["film_id", "film_type_id", "vendor_id", "sort_order"].includes(f.field)
          && typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
        return value;
      };
      val = Array.isArray(val) ? val.map(scalar) : scalar(val);
    } else if (REFERENCE_URL_SCALAR_RESOURCES.has(resource)) {
      // Reference list filters (search, «Показывать неактивные», the «Фильтры» spoiler) are synced with the URL
      // and come back as strings after a reload: booleans and numbers get their GraphQL types again.
      val = Array.isArray(val)
        ? val.map((item: unknown) => referenceUrlScalar(f.field, f.operator, item))
        : referenceUrlScalar(f.field, f.operator, val);
    }
    // Drop null/undefined from `_in` arrays — Hasura rejects `_in: [null]` for
    // non-null typed columns ("unexpected null value for type 'smallint'").
    if (op === "_in" && Array.isArray(val)) {
      val = val.filter((v) => v !== null && v !== undefined);
    }
    return nestFinancial(resource, f.field, `{ ${op}: ${escapeValue(val)} }`);
  }).filter((part): part is string => part !== null);
  if (andParts.length === 0) return "";
  return `, where: { _and: [${andParts.join(", ")}] }`;
};

// A column value must be passed as a GraphQL `$variable` (not inlined into the
// query text) when it is a JSON object — or an array containing objects —
// because its keys may not be valid GraphQL names (e.g. "cut-jobs" with a
// hyphen). Inlining such a value forces the object-literal keys to be unquoted,
// producing an invalid GraphQL document ("not a valid graphql query"). Scalars
// and scalar-only arrays inline safely and keep the legacy path (no regression
// for genuine Postgres array columns).
const columnNeedsGqlVariable = (v: any): boolean => {
  if (v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) {
    return v.some((el) => el !== null && typeof el === "object");
  }
  return true;
};

// Build a GraphQL input object (`_set` / insert `object`) from a flat column
// map. Scalar columns are inlined; jsonb/object columns are emitted as typed
// `$variables` so arbitrary JSON keys survive intact.
export const buildGqlInput = (obj: AnyObject) => {
  const inlineParts: string[] = [];
  const varDefs: string[] = [];
  const varValues: AnyObject = {};
  let i = 0;
  for (const [key, value] of Object.entries(obj)) {
    if (columnNeedsGqlVariable(value)) {
      const varName = `v${i++}`;
      varDefs.push(`$${varName}: jsonb`);
      varValues[varName] = value;
      inlineParts.push(`${key}: $${varName}`);
    } else {
      inlineParts.push(`${key}: ${escapeValue(value)}`);
    }
  }
  return {
    literal: `{ ${inlineParts.join(", ")} }`,
    varHeader: varDefs.length ? `(${varDefs.join(", ")})` : "",
    varValues,
  };
};

const USER_ROLE_ID_MAP: Record<number, UserRole> = {
  1: 'admin',
  2: 'superadmin',
  10: 'manager',
  11: 'operator',
  15: 'top_manager',
  20: 'worker',
  30: 'packer',
  32: 'onec_operator',
  100: 'viewer',
};

const USER_ROLE_LABELS: Record<UserRole, string> = {
  superadmin: 'Суперадминистратор',
  admin: 'Администратор',
  top_manager: 'Топ-менеджер',
  manager: 'Менеджер',
  operator: 'Оператор',
  worker: 'Работник',
  packer: 'Упаковщик',
  viewer: 'Наблюдатель',
  onec_operator: 'Оператор интеграции 1С',
};

function mapUsersQueryToBackend(
  pagination?: AnyObject,
  filters?: AnyObject[],
): UserListQuery {
  const query: UserListQuery = {
    page: pagination?.current ?? 1,
    pageSize: pagination?.pageSize ?? 10,
  };

  for (const filter of filters ?? []) {
    const field = filter.field;
    const value = filter.value;
    if (value === null || value === undefined || value === '') continue;

    switch (field) {
      case 'username':
      case 'email':
      case 'full_name':
        query.search = String(value);
        break;
      case 'role':
        if (isUserRole(value)) {
          query.role = value;
        }
        break;
      case 'role_id': {
        const role = USER_ROLE_ID_MAP[Number(value)];
        if (role) {
          query.role = role;
        }
        break;
      }
      case 'is_active':
        query.isActive = parseBooleanFilter(value);
        break;
      default:
        break;
    }
  }

  return query;
}

async function getBackendUsersListIfEnabled(
  resource: string,
  pagination?: AnyObject,
  filters?: AnyObject[],
) {
  if (!featureFlags.useBackendUsers || resource !== 'users') {
    return null;
  }

  const response = await usersApi.list(mapUsersQueryToBackend(pagination, filters));
  return {
    data: response.data.map(mapBackendUserToLegacyRow),
    total: response.pagination.total,
  };
}

async function getBackendUserOneIfEnabled(resource: string, id: number | string) {
  if (!featureFlags.useBackendUsers || resource !== 'users') {
    return null;
  }

  const user = await usersApi.getById(Number(id));
  return {
    data: mapBackendUserToLegacyRow(user),
  };
}

async function getBackendUsersManyIfEnabled(resource: string, ids: Array<number | string>) {
  if (!featureFlags.useBackendUsers || resource !== 'users') {
    return null;
  }

  const users = await Promise.all(ids.map(async (id) => {
    try {
      return await usersApi.getById(Number(id));
    } catch (error) {
      // Service accounts are intentionally hidden by the users API. Like a
      // GraphQL _in lookup, omit unavailable rows without failing other labels.
      if (isApiError(error, 'USER_NOT_FOUND') && error.status === 404) {
        return null;
      }
      throw error;
    }
  }));
  return {
    data: users.filter((user): user is UserDto => user !== null).map(mapBackendUserToLegacyRow),
  };
}

async function createBackendPaymentIfEnabled(resource: string, variables?: AnyObject, _meta?: AnyObject) {
  if (!shouldUseBackendPaymentMutation(resource)) {
    return null;
  }

  const payment = await paymentsApi.create(mapLegacyPaymentCreateVariablesToBackend(variables));
  return { data: mapBackendPaymentToLegacyRow(payment) };
}

async function createBackendClientPhoneIfEnabled(resource: string, variables?: AnyObject) {
  if (!shouldUseBackendClientPhoneMutation(resource)) {
    return null;
  }

  const phone = await clientPhonesApi.create(mapLegacyClientPhoneCreateVariablesToBackend(variables));
  return { data: mapBackendClientPhoneToLegacyRow(phone) };
}

async function updateBackendClientPhoneIfEnabled(
  resource: string,
  id: number | string,
  variables?: AnyObject,
) {
  if (!shouldUseBackendClientPhoneMutation(resource)) {
    return null;
  }

  const phone = await clientPhonesApi.update(
    Number(id),
    mapLegacyClientPhoneUpdateVariablesToBackend(variables),
  );
  return { data: mapBackendClientPhoneToLegacyRow(phone) };
}

async function deleteBackendClientPhoneIfEnabled(resource: string, id: number | string, meta?: AnyObject) {
  if (!shouldUseBackendClientPhoneMutation(resource)) {
    return null;
  }

  const clientId = Number(meta?.clientId);
  const response = await clientPhonesApi.delete(Number(id), Number.isSafeInteger(clientId) && clientId > 0 ? clientId : undefined);
  return { data: { phone_id: response.phoneId } };
}

async function updateBackendPaymentIfEnabled(
  resource: string,
  id: number | string,
  variables?: AnyObject,
  _meta?: AnyObject,
) {
  if (!shouldUseBackendPaymentMutation(resource)) {
    return null;
  }

  const payment = await paymentsApi.update(Number(id), mapLegacyPaymentUpdateVariablesToBackend(variables));
  return { data: mapBackendPaymentToLegacyRow(payment) };
}

async function deleteBackendPaymentIfEnabled(resource: string, id: number | string, _meta?: AnyObject) {
  if (!shouldUseBackendPaymentMutation(resource)) {
    return null;
  }

  const response = await paymentsApi.delete(Number(id));
  return { data: { payment_id: response.paymentId } };
}

async function deleteBackendOrderIfEnabled(resource: string, id: number | string, meta?: AnyObject) {
  if (!shouldUseBackendOrderMutation(resource)) {
    return null;
  }

  const response = await ordersApi.delete(Number(id), {
    version: requireOrderDeleteVersion(meta),
    idempotencyKey: optionalString(meta?.idempotencyKey),
  });
  return { data: { order_id: response.orderId } };
}

function shouldUseBackendOrderMutation(resource: string): boolean {
  return featureFlags.useBackendOrdersWrite && resource === 'orders';
}

function shouldUseBackendPaymentMutation(resource: string): boolean {
  return featureFlags.useBackendPayments && resource === 'payments';
}

function shouldUseBackendClientPhoneMutation(resource: string): boolean {
  return featureFlags.useBackendClientPhones && resource === 'client_phones';
}

// Resources whose writes are owned exclusively by the backend command API. The
// generic Hasura mutation path must never be reachable for these (defense in
// depth on top of Hasura select-only perms): all writes go through the dedicated
// backend client (e.g. sheetMaterialsApi -> /api/v1/sheet-material-types), which
// enforces RBAC, audit, optimistic version and the feature flag.
const BACKEND_ONLY_WRITE_RESOURCES = new Set<string>(['sheet_material_types']);
const RBAC_BACKEND_OWNED_WRITE_RESOURCES = new Set<string>(['orders', 'payments']);

function assertNotBackendOnlyWrite(resource: string): void {
  if (BACKEND_ONLY_WRITE_RESOURCES.has(resource)) {
    throw {
      message: `${resource} is written only through the backend API; Hasura writes are disabled`,
      statusCode: 403,
    };
  }
}

function assertNotRbacBackendOwnedWrite(resource: string): void {
  if (featureFlags.useBackendPermissions && RBAC_BACKEND_OWNED_WRITE_RESOURCES.has(resource)) {
    throw {
      message: `${resource} is written only through the backend API; Hasura writes are disabled`,
      statusCode: 403,
    };
  }
}

function hasHasuraReadAccess(resource: string): boolean {
  return canQueryHasuraResource(resource, authSession.getUser());
}

export function assertHasuraRowChanged(row: unknown, resource: string): void {
  if (row !== null && row !== undefined) return;
  throw {
    message: `Запись недоступна для изменения или уже удалена (${resource})`,
    statusCode: 403,
  };
}

function assertHasuraWriteAccess(resource: string, operation: HasuraWriteOperation): void {
  if (canMutateHasuraResource(resource, authSession.getUser(), operation)) return;
  throw {
    message: `Нет прав для изменения ресурса ${resource}`,
    statusCode: 403,
  };
}

function requireOrderDeleteVersion(meta?: AnyObject): number {
  const version = meta?.version ?? meta?.orderVersion;

  if (!Number.isInteger(version) || version < 0) {
    throw { message: 'Не удалось удалить заказ: неизвестна версия заказа, обновите страницу', statusCode: 400 };
  }

  return version;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function mapBackendUserToLegacyRow(user: UserDto): AnyObject {
  return {
    id: user.id,
    user_id: user.id,
    username: user.username,
    email: user.email ?? null,
    full_name: user.fullName ?? null,
    role: user.role,
    role_name: USER_ROLE_LABELS[user.role] ?? user.role,
    role_code: user.role,
    employee_id: user.employeeId ?? null,
    is_active: user.isActive,
    permissions: user.permissions,
    last_login_at: null,
    created_at: user.createdAt,
    updated_at: user.updatedAt ?? null,
    row_version: user.rowVersion ?? null,
  };
}

function mapLegacyPaymentCreateVariablesToBackend(variables: AnyObject = {}) {
  return {
    orderId: Number(variables.order_id),
    typePaidId: Number(variables.type_paid_id),
    amount: Number(variables.amount),
    paymentDate: normalizePaymentDate(variables.payment_date),
    notes: normalizeNullableString(variables.notes),
    refKey1c: normalizeNullableString(variables.ref_key_1c),
  };
}

function mapLegacyClientPhoneCreateVariablesToBackend(variables: AnyObject = {}) {
  return {
    clientId: Number(variables.client_id),
    phoneNumber: String(variables.phone_number ?? '').trim(),
    phoneType: variables.phone_type ?? 'mobile',
    isPrimary: variables.is_primary === true,
    refKey1c: normalizeNullableString(variables.ref_key_1c),
  };
}

function mapLegacyClientPhoneUpdateVariablesToBackend(variables: AnyObject = {}) {
  const dto: AnyObject = {};

  if (Object.prototype.hasOwnProperty.call(variables, 'client_id')) {
    dto.clientId = Number(variables.client_id);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'phone_number')) {
    dto.phoneNumber = String(variables.phone_number ?? '').trim();
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'phone_type')) {
    dto.phoneType = variables.phone_type;
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'is_primary')) {
    dto.isPrimary = variables.is_primary === true;
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'ref_key_1c')) {
    dto.refKey1c = normalizeNullableString(variables.ref_key_1c);
  }

  return dto;
}

function mapBackendClientPhoneToLegacyRow(phone: ClientPhoneDto): AnyObject {
  return {
    phone_id: phone.phoneId,
    client_id: phone.clientId,
    phone_number: phone.phoneNumber,
    phone_type: phone.phoneType,
    is_primary: phone.isPrimary,
    ref_key_1c: phone.refKey1c,
    created_by: phone.createdBy,
    edited_by: phone.editedBy,
    created_at: phone.createdAt,
    updated_at: phone.updatedAt,
  };
}

function mapLegacyPaymentUpdateVariablesToBackend(variables: AnyObject = {}) {
  const dto: AnyObject = {};

  if (Object.prototype.hasOwnProperty.call(variables, 'order_id')) {
    dto.orderId = Number(variables.order_id);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'type_paid_id')) {
    dto.typePaidId = Number(variables.type_paid_id);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'amount')) {
    dto.amount = Number(variables.amount);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'payment_date')) {
    dto.paymentDate = normalizePaymentDate(variables.payment_date);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'notes')) {
    dto.notes = normalizeNullableString(variables.notes);
  }
  if (Object.prototype.hasOwnProperty.call(variables, 'ref_key_1c')) {
    dto.refKey1c = normalizeNullableString(variables.ref_key_1c);
  }

  return dto;
}

function mapBackendPaymentToLegacyRow(payment: PaymentDto): AnyObject {
  return {
    payment_id: payment.paymentId,
    order_id: payment.orderId,
    type_paid_id: payment.typePaidId,
    amount: payment.amount,
    payment_date: payment.paymentDate,
    notes: payment.notes,
    ref_key_1c: payment.refKey1c,
    created_by: payment.createdBy,
    edited_by: payment.editedBy,
    created_at: payment.createdAt,
    updated_at: payment.updatedAt,
  };
}

function normalizePaymentDate(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }

  if (value && typeof value === 'object' && 'format' in value) {
    const formatter = (value as { format?: (format: string) => string }).format;
    if (typeof formatter === 'function') {
      return formatter.call(value, 'YYYY-MM-DD');
    }
  }

  const raw = String(value ?? '').trim();
  return raw.includes('T') ? raw.slice(0, 10) : raw;
}

function normalizeNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
}

function parseBooleanFilter(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function isUserRole(value: unknown): value is UserRole {
  return (
    value === 'superadmin' ||
    value === 'admin' ||
    value === 'top_manager' ||
    value === 'manager' ||
    value === 'operator' ||
    value === 'worker' ||
    value === 'viewer'
  );
}

// SP3: columns that only exist once migration 029 Hasura metadata is applied.
// When sheetMaterialsReads is off, they must NOT be selected, or legacy Hasura
// reads of these resources fail with "field not found in type".
const SHEET_SCHEMA_FIELDS: Record<string, string[]> = {
  orders: ["sheet_material_type_id", "sheet_eligible"],
  orders_view: ["sheet_material_type_id"],
  order_details: ["sheet_material_type_id"],
};

// Projects: columns that only exist once migration 056 Hasura metadata is
// applied. Same failure mode as SHEET_SCHEMA_FIELDS — selecting them against
// legacy Hasura fails with "field not found in type".
const PROJECT_SCHEMA_FIELDS: Record<string, string[]> = {
  orders_view: ["project_id", "project_code", "order_full_number"],
};

// Packer only needs read-only stage markers in order header. Keep GraphQL
// selection aligned with narrow Hasura column grants for these resources.
const PACKER_RESOURCE_FIELDS: Record<string, string[]> = {
  production_statuses: [
    'production_status_id',
    'production_status_name',
    'production_status_code',
    'sort_order',
    'color',
    'is_active',
  ],
  production_status_events: [
    'event_id',
    'order_id',
    'production_status_id',
    'event_at',
    'round_no',
  ],
};

const fieldsFor = (resource: string, meta?: AnyObject) => {
  const roleKey = getCurrentUserRoleKey(authSession.getUser());
  const fields = roleKey === 'packer'
    ? PACKER_RESOURCE_FIELDS[resource] ?? RESOURCE_FIELDS[resource]
    : RESOURCE_FIELDS[resource];
  if (!fields) return "";
  const hidden = new Set<string>();
  if (!featureFlags.sheetMaterialsReads) {
    for (const field of SHEET_SCHEMA_FIELDS[resource] ?? []) hidden.add(field);
  }
  if (!featureFlags.projects) {
    for (const field of PROJECT_SCHEMA_FIELDS[resource] ?? []) hidden.add(field);
  }
  const visible = hidden.size === 0 ? fields : fields.filter((f) => !hidden.has(f));
  return selectionWithFinancials(resource, visible, authSession.getUser(), meta).join(" \n");
};

export const dataProvider = (_apiUrl: string) => {
  return {
    getApiUrl: () => getConfiguredHasuraUrl() ?? '',

    getList: async ({ resource, pagination, sorters, filters, meta }: AnyObject) => {
      const backendOrdersList = await getBackendOrdersListIfEnabled(
        resource,
        pagination,
        sorters,
        filters,
      );
      if (backendOrdersList) {
        return backendOrdersList;
      }

      const backendUsersList = await getBackendUsersListIfEnabled(resource, pagination, filters);
      if (backendUsersList) {
        return backendUsersList;
      }

      if (!hasHasuraReadAccess(resource)) {
        return { data: [], total: 0 };
      }

      if (!hasHasuraUrl()) {
        throw HASURA_NOT_CONFIGURED_ERROR;
      }

      // Handle pagination: mode 'off' means no limit/offset; mode 'client' too — the table pages and sorts the whole
      // list itself (Refine passes the page size for its own pager, not for the query)
      const paginationMode = pagination?.mode;
      const limit = paginationMode === 'off' || paginationMode === 'client' ? null : (pagination?.pageSize ?? 10);
      const page = pagination?.current ?? 1;
      const offset = limit !== null ? (page - 1) * limit : 0;

      // Build limit/offset clause for GraphQL
      const limitClause = limit !== null ? `limit: ${limit}, offset: ${offset}` : '';

      const orderBy = buildOrderBy(resource, sorters);

      // Auto-add is_active filter for reference tables (unless explicitly overridden)
      let enhancedFilters = filters || [];
      // Films looked up by explicit id(s) show historical references: merged duplicates are
      // inactive after the 1C catalog import but old orders still point at them.
      const isFilmIdLookup = resource === "films"
        && enhancedFilters.some((f: any) => f.field === "film_id" && (f.operator === "eq" || f.operator === "in"));
      if (ACTIVE_FILTERED_RESOURCES.includes(resource) && !isFilmIdLookup) {
        const hasIsActiveFilter = enhancedFilters.some((f: any) => f.field === "is_active");
        if (!hasIsActiveFilter) {
          enhancedFilters = [...enhancedFilters, { field: "is_active", operator: "eq", value: true }];
        }
      }

      // SP3 Task 10b: hide synthetic sheet-shadow materials from user-facing reads
      // (the /materials catalog AND every useSelect({resource:'materials'}) picker),
      // mirroring the is_active pattern. Internal callers may opt in by passing an
      // explicit is_sheet_shadow filter. Save/read/export internals query materials
      // directly by material_id (getOne / filtered IN), not via this default list.
      if (resource === "materials" && featureFlags.sheetMaterialsReads) {
        const hasShadowFilter = enhancedFilters.some((f: any) => f.field === "is_sheet_shadow");
        if (!hasShadowFilter) {
          enhancedFilters = [...enhancedFilters, { field: "is_sheet_shadow", operator: "eq", value: false }];
        }
      }

      if (resource === 'orders_view') {
        enhancedFilters = await resolveOrderDetailFilters(enhancedFilters.map((filter: any) => (
          filter?.field === ORDER_MY_ORDERS_FILTER_FIELD && String(filter.value) === 'true'
            ? { field: 'manager_id', operator: 'eq', value: Number(authSession.getUser()?.id ?? 0) }
            : filter
        )));
      }

      const where = buildWhere(resource, enhancedFilters);

      // Header filters of the reference lists: the distinct values of one scalar column under the other filters
      // (`meta.distinctOn`; the caller sets the limit and treats `limit` rows as «too many»).
      const distinctOn = typeof meta?.distinctOn === "string" ? meta.distinctOn : null;
      if (distinctOn !== null) {
        if (!GRAPHQL_FIELD_NAME.test(distinctOn) || !scalarFieldsFor(resource)?.has(distinctOn)) {
          throw new Error(`Нельзя получить значения поля ${distinctOn}`);
        }
        const distinctLimit = limit ?? 101;
        const distinctQuery = `
          query {
            ${resource}(distinct_on: [${distinctOn}], order_by: [{ ${distinctOn}: asc }], limit: ${distinctLimit}${where}) {
              ${distinctOn}
            }
          }
        `;
        const distinctData = await gqlRequest(distinctQuery, undefined, hasuraRequestOptionsFromMeta(meta));
        const rows = distinctData[resource] ?? [];
        return { data: rows, total: rows.length };
      }

      const selection = fieldsFor(resource, meta);
      // For aggregate, remove leading comma from where clause
      const aggregateWhere = where ? `(${where.replace(/^,\s*/, '')})` : '';

      // Build query arguments string
      // limitClause is like "limit: 10, offset: 0" or ""
      // orderBy is like ", order_by: [...]" or ""
      // where is like ", where: {...}" or ""
      const queryArgsStr = limitClause || orderBy || where
        ? `(${limitClause}${orderBy}${where})`
        : '';

      const query = `
        query {
          ${resource}${queryArgsStr} {
            ${selection}
          }
          ${resource}_aggregate${aggregateWhere} { aggregate { count } }
        }
      `;
      const data = await gqlRequest(query, undefined, hasuraRequestOptionsFromMeta(meta));
      return {
        data: flattenFinancialRows(resource, data[resource]),
        total: data[`${resource}_aggregate`]?.aggregate?.count ?? 0,
      };
    },

    getOne: async ({ resource, id, meta }: AnyObject) => {
      const backendOrder = await getBackendOrderOneIfEnabled(resource, id);
      if (backendOrder) {
        return backendOrder;
      }

      const backendUser = await getBackendUserOneIfEnabled(resource, id);
      if (backendUser) {
        return backendUser;
      }

      if (!hasHasuraReadAccess(resource)) {
        return { data: null };
      }

      if (!hasHasuraUrl()) {
        throw HASURA_NOT_CONFIGURED_ERROR;
      }

      const idCol = ID_COLUMNS[resource] ?? "id";
      const selection = fieldsFor(resource, meta);
      const query = `
        query {
          ${resource}(limit: 1, where: { ${idCol}: { _eq: ${escapeValue(id)} } }) {
            ${selection}
          }
        }
      `;
      const data = await gqlRequest(query);
      const record = data[resource]?.[0];
      if (!record) throw { message: "Запись не найдена", statusCode: 404 };
      return { data: flattenFinancials(resource, record) };
    },

    create: async ({ resource, variables, meta }: AnyObject) => {
      assertNotBackendOnlyWrite(resource);
      const backendPayment = await createBackendPaymentIfEnabled(resource, variables, meta);
      if (backendPayment) {
        return backendPayment;
      }

      const backendClientPhone = await createBackendClientPhoneIfEnabled(resource, variables);
      if (backendClientPhone) {
        return backendClientPhone;
      }

      if (resource === "orders_view") {
        throw { message: "Список заказов только для чтения: изменяйте заказ в его карточке", statusCode: 400 };
      }
      assertNotRbacBackendOwnedWrite(resource);
      assertHasuraWriteAccess(resource, 'insert');
      getHasuraUrl();
      const selection = fieldsFor(resource);
      const idCol = ID_COLUMNS[resource] ?? "id";

      // console.log(`[dataProvider.create] resource: ${resource}, idCol: ${idCol}`);
      // console.log('[dataProvider.create] incoming variables:', variables);

      // Omit PK from insert to let identity/defaults generate value
      const {
        [idCol]: _omitId,
        created_by: _createdBy,
        edited_by: _editedBy,
        created_at: _createdAt,
        updated_at: _updatedAt,
        // SP3 Task 10b: backend-owned control columns must never be set through a
        // legacy Hasura write (sheet write is backend-only, new-only). Stripped here
        // like audit fields — defense-in-depth with the Hasura write-isolation perms.
        sheet_eligible: _sheetEligible,
        sheet_material_type_id: _sheetMaterialTypeId,
        is_sheet_shadow: _isSheetShadow,
        shadow_of_sheet_material_type_id: _shadowOf,
        ...restVars
      } = variables || {};
      // console.log('[dataProvider.create] after omitting PK:', restVars);

      // Sanitize and drop null/undefined to avoid NOT NULL violations on inserts
      const sanitized: AnyObject = sanitizeVariables(
        stripPaymentTypeOwned(resource, resource === "films" ? stripFilmCatalogOwnedFields(restVars) : restVars),
        resource,
      );
      // console.log('[dataProvider.create] after sanitize:', sanitized);

      const cleaned: AnyObject = {};
      for (const [k, v] of Object.entries(sanitized)) {
        if (v === null || v === undefined) continue;
        cleaned[k] = v;
      }
      // console.log('[dataProvider.create] after cleaning null/undefined:', cleaned);

      // Validate required fields (simple guard to avoid NOT NULL violations)
      const required = REQUIRED_FIELDS[resource] || [];
      for (const key of required) {
        const val = cleaned[key];
        if (typeof val === "string") {
          if (val.trim().length === 0) {
            throw { message: `Не заполнено обязательное поле «${key}»`, statusCode: 400 };
          }
        }
        if (val === undefined) {
          throw { message: `Не заполнено обязательное поле «${key}»`, statusCode: 400 };
        }
      }

      // Fallback: if PK is required by DB (no default) ensure we send a generated value
      if (FORCE_PK_ON_INSERT[resource]) {
        if (cleaned[idCol] === undefined) {
          // Use epoch ms as BIGINT; unique enough for MVP
          cleaned[idCol] = Date.now();
        }
      }
      const { literal: objectLiteral, varHeader, varValues } = buildGqlInput(cleaned);
      const query = `
        mutation${varHeader} {
          insert_${resource}_one(object: ${objectLiteral}) {
            ${selection}
          }
        }
      `;
      // console.log('[dataProvider.create] GraphQL query:', query);
      const data = await gqlRequest(query, varHeader ? varValues : undefined);
      notifyOrderFormReferencesChanged(resource);
      return { data: data[`insert_${resource}_one`] };
    },

    update: async ({ resource, id, variables, meta }: AnyObject) => {
      assertNotBackendOnlyWrite(resource);
      const backendPayment = await updateBackendPaymentIfEnabled(resource, id, variables, meta);
      if (backendPayment) {
        return backendPayment;
      }

      const backendClientPhone = await updateBackendClientPhoneIfEnabled(resource, id, variables);
      if (backendClientPhone) {
        return backendClientPhone;
      }

      if (resource === "orders_view") {
        throw { message: "Список заказов только для чтения: изменяйте заказ в его карточке", statusCode: 400 };
      }
      assertNotRbacBackendOwnedWrite(resource);
      assertHasuraWriteAccess(resource, 'update');
      getHasuraUrl();
      const idCol = ID_COLUMNS[resource] ?? "id";
      // Do not send id, audit fields, or timestamps in _set
      // Audit fields (created_by, edited_by) are auto-managed by Hasura permissions via column presets
      const {
        [idCol]: _omit,
        created_by,
        edited_by,
        created_at,
        updated_at,
        // SP3 Task 10b: backend-owned control columns are never set via a legacy
        // Hasura write (sheet write is backend-only). Stripped like audit fields.
        sheet_eligible: _sheetEligibleU,
        sheet_material_type_id: _sheetMaterialTypeIdU,
        is_sheet_shadow: _isSheetShadowU,
        shadow_of_sheet_material_type_id: _shadowOfU,
        ...rest
      } = variables || {};
      const payloadForUpdate = stripPaymentTypeOwned(resource, resource === "films" ? stripFilmCatalogOwnedFields(rest) : rest);
      const { literal: setLiteral, varHeader, varValues } = buildGqlInput(
        sanitizeVariables(payloadForUpdate, resource),
      );
      const query = `
        mutation${varHeader} {
          update_${resource}_by_pk(pk_columns: { ${idCol}: ${escapeValue(id)} }, _set: ${setLiteral}) {
            ${fieldsFor(resource)}
          }
        }
      `;
      const data = await gqlRequest(query, varHeader ? varValues : undefined);
      const updated = data[`update_${resource}_by_pk`];
      // Hasura answers null when its permission filter excludes the row (e.g. a doweling order of another manager's
      // order, access groups 0Б) or the row is gone: that is a refusal, not a save.
      assertHasuraRowChanged(updated, resource);
      notifyOrderFormReferencesChanged(resource);
      return { data: updated };
    },

    deleteOne: async ({ resource, id, meta }: AnyObject) => {
      assertNotBackendOnlyWrite(resource);
      const backendOrder = await deleteBackendOrderIfEnabled(resource, id, meta);
      if (backendOrder) {
        return backendOrder;
      }

      const backendPayment = await deleteBackendPaymentIfEnabled(resource, id, meta);
      if (backendPayment) {
        return backendPayment;
      }

      const backendClientPhone = await deleteBackendClientPhoneIfEnabled(resource, id, meta);
      if (backendClientPhone) {
        return backendClientPhone;
      }

      if (resource === "orders_view") {
        throw { message: "Список заказов только для чтения: изменяйте заказ в его карточке", statusCode: 400 };
      }
      assertNotRbacBackendOwnedWrite(resource);
      assertHasuraWriteAccess(resource, 'delete');
      getHasuraUrl();
      const idCol = ID_COLUMNS[resource] ?? "id";
      const query = `
        mutation {
          delete_${resource}_by_pk(${idCol}: ${escapeValue(id)}) {
            ${idCol}
          }
        }
      `;
      const data = await gqlRequest(query);
      const deleted = data[`delete_${resource}_by_pk`];
      assertHasuraRowChanged(deleted, resource);
      notifyOrderFormReferencesChanged(resource);
      return { data: deleted };
    },

    // Minimal stubs for unused methods in MVP
    getMany: async ({ resource, ids, meta }: AnyObject) => {
      const backendUsers = await getBackendUsersManyIfEnabled(resource, ids);
      if (backendUsers) {
        return backendUsers;
      }

      if (!hasHasuraReadAccess(resource)) {
        return { data: [] };
      }

      if (!hasHasuraUrl()) {
        throw HASURA_NOT_CONFIGURED_ERROR;
      }

      const idCol = ID_COLUMNS[resource] ?? "id";
      const selection = fieldsFor(resource, meta);
      // Strip null/undefined ids: an `_in: [null]` is rejected by Hasura for non-null
      // typed columns ("unexpected null value for type 'smallint'"). Callers may pass a
      // null id (e.g. a sheet-shadow material's null default_supplier_id/vendor_id).
      const cleanIds = ((ids as unknown[]) ?? []).filter(
        (v) => v !== null && v !== undefined,
      );
      if (cleanIds.length === 0) {
        return { data: [] };
      }
      const query = `
        query {
          ${resource}(where: { ${idCol}: { _in: [${cleanIds.map(escapeValue).join(",")}] } }) {
            ${selection}
          }
        }
      `;
      const data = await gqlRequest(query);
      return { data: flattenFinancialRows(resource, data[resource]) };
    },

    getManyReference: async (params: AnyObject) => {
      // Fallback to getList logic for MVP
      // @ts-ignore
      return (await (this as any).getList(params));
    },
  } as AnyObject;
};
