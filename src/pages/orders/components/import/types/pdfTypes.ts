// Types for PDF Import functionality

// ============================================================================
// PDF TEXT EXTRACTION TYPES
// ============================================================================

export interface PdfTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName?: string;
}

export interface PdfTextLine {
  y: number;
  items: PdfTextItem[];
  text: string; // concatenated text
}

export interface PdfPage {
  pageNumber: number;
  lines: PdfTextLine[];
}

// ============================================================================
// PDF DOCUMENT METADATA
// ============================================================================

export interface PdfOrderMetadata {
  orderNumber: string;       // e.g., "1057" - this is doweling number
  orderName: string;         // e.g., "Кухня"
  productName?: string;      // e.g., value from "Изделие:Кухня"
  material: string;          // e.g., "МДФ 16 мм"
  company?: string;          // e.g., "Zhihaz Best"
  printDate?: string;        // e.g., "18.12.2025"
  totalCount?: number;       // e.g., 44 from "Общ. кол. 44" (обычно это сумма по колонке "Кол-во", а не количество позиций)
  /** «Разработал: Тапен Ж.К» — конструктор Базис-проекта, как он подписан в шапке. */
  designerName?: string;
  /** Шапка каждой страницы («Заказ: № 1762 / моика»): в одном PDF бывает несколько изделий одного проекта. */
  pageHeaders?: Array<{ projectNumber: string | null; productName: string | null }>;
}

// ============================================================================
// PARSED DETAIL TYPES
// ============================================================================

export interface PdfDetailRaw {
  projectReference?: string;  // "Обозн. проект" or "№ Заказа"
  projectReferenceSource?: 'project_designation' | 'order_number';
  designation: string;       // "Обозн." - e.g., "11.02", "36", "01.04"
  name: string;              // "Наименование" - e.g., "Бок L", "Фасад Лапша"
  position: number;          // position number in PDF (1, 2, 3...)
  quantity: number;          // "Кол-во"
  length: number;            // first size value (height/length in mm)
  width: number;             // second size value (width in mm)
  material?: string;         // "Материал" for the table section, e.g. "МДФ 16 мм"
  milling?: string;          // "Фрезировка" - e.g., "Модерн", "Средняя лапша"
  film?: string;             // "Пленка" - full value, e.g., "AL 17 Айвори софт Алер"
  note?: string;             // "Примечание" - e.g., "Присадка:"
  pageNumber?: number;       // страница PDF (1…): шапка страницы — номер Базис-проекта и изделие
}

export interface PdfParseStats {
  positionsCount: number;   // кол-во строк/позиций (№ в таблице)
  totalQuantity: number;    // сумма по колонке "Кол-во" (физических деталей)
}

export interface PdfParsedResult {
  metadata: PdfOrderMetadata;
  stats: PdfParseStats;
  details: PdfDetailRaw[];
  pages: number;
  parseErrors: string[];
}

// ============================================================================
// IMPORT ROW (for validation step - compatible with Excel import)
// ============================================================================

export interface PdfImportRow {
  sourceRowIndex: number;
  height: number;
  width: number;
  quantity: number;
  materialName?: string | null;
  millingTypeName?: string | null;
  filmName?: string | null;
  note?: string | null;
  basisProject?: string | null;
  basisProduct?: string | null;
  basisData?: string | null;
  basisDesignation?: string | null;  // "Обозн." — Basis designation
  detailName: string;                // "Наименование" — detail name only
  doweling?: boolean;                // true когда "Примечание" содержит слово "присадка"
}

// ============================================================================
// PARSER STATE
// ============================================================================

export interface PdfParserState {
  isLoading: boolean;
  error: string | null;
  result: PdfParsedResult | null;
}

// ============================================================================
// CONSTANTS
// ============================================================================

// Y-coordinate tolerance for grouping text items into lines
export const LINE_Y_TOLERANCE = 5;

// Patterns for detecting header/footer lines to skip
export const HEADER_FOOTER_PATTERNS = [
  /^Заказ:/,
  /^Компания:/,
  /^Разработал:/,
  /^Конструктор:/,
  /^Дата печати:/,
  /^Спецификация/,
  /^№\s+Обозн\./,
  /^Обозн\./,
  /^Наименование/,
  /^Кол-во/,
  /^Размер/,
  /^Фрезировка/,
  /^Материал:/,
  /^Пленка/,
  /^Примечание/,
  /^Изделие:/,
  /^Стр\.\s*\d+/,
];

// Pattern for detecting designation (start of detail block)
// Matches: "11.02", "01.04", "36", "159" but NOT single digits like "1", "2".
// Designation is either: dot-separated digits (01.04, 17.01.02) OR 2-3 digits (35, 159).
// Single digits are intentionally excluded to avoid matching position numbers.
export const DESIGNATION_PATTERN = /^(\d+(?:\.\d+)+|\d{2,3})$/;

// Typical sheet constraints for parts (mm). Used as a heuristic for parsing.
export const MAX_PART_LONG_SIDE_MM = 2800;
export const MAX_PART_SHORT_SIDE_MM = 2070;

// Pattern for extracting order number and name from header
export const ORDER_HEADER_PATTERN = /№\s*(\d+)\s*[\/\\]\s*(.+)/;

// Pattern for extracting material info
export const MATERIAL_PATTERN = /Материал:\s*(.+)/;

// Pattern for extracting total count
export const TOTAL_COUNT_PATTERN = /Общ\.\s*кол\.\s*(\d+)/;
