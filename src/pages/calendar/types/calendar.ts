/**
 * Типы данных для производственного календаря
 */

/**
 * Режимы отображения карточек заказов
 */
export enum ViewMode {
  STANDARD = 'standard',  // Стандартный вид (текущий)
  COMPACT = 'compact',    // Компактный вид
  BRIEF = 'brief',        // Краткий вид
}

/**
 * Настройки отображения календаря
 */
export interface CalendarViewSettings {
  viewMode: ViewMode;
}

/**
 * Деталь заказа для вычисления фрезеровки, материалов и статусов производства
 */
export interface CalendarOrderDetail {
  basis_project?: string | null;
  milling_type_id?: number;
  milling_type?: {
    milling_type_name: string;
  };
  material_id?: number;
  material?: {
    material_name: string;
  };
  production_status_id?: number;
  production_status_name?: string;
}

/**
 * Заказ для календаря (на основе orders_view + order_details)
 */
export interface CalendarOrder {
  order_id: number;
  order_name: string;
  order_date: string;
  planned_completion_date: string;
  version: number;
  parts_count: number;
  total_area: number;
  paid_amount: number;
  total_price?: number;

  // Поля из orders_view
  client_id?: number;
  client_name?: string;
  order_status_id?: number | null;
  order_status_name?: string;
  payment_status_id?: number | null;
  payment_status_name?: string;
  production_status_id?: number | null;
  production_status_name?: string;

  // Детали заказа для вычисления фрезеровки (добавляются в useCalendarData)
  order_details?: CalendarOrderDetail[];

  // Агрегированные данные по материалам
  materials?: string;
  edge_type?: string;
  film?: string;

  // Присадка (из order_doweling_links)
  doweling_order_name?: string;

  // Номера БАЗИС из backend aggregate и общее поле «Присадка / БАЗИС».
  basis_projects?: string[];
  basis_project_display?: string;

  // Letters shown on the card: the backend projection of passed stages
  passed_production_status_codes?: string[];
  passedProductionCodes?: string[];
  // Subset of the letters set by hand (shown in another colour)
  manual_production_status_codes?: string[];
  stage_production_status_codes?: string[];
  manualProductionCodes?: string[];

  // Дополнительные поля
  cad_files_status?: string;
  is_drawn?: boolean;
  is_issued?: boolean;

  // Метаданные
  created_at?: string;
  updated_at?: string;
  delete_flag?: boolean;
}

/**
 * Настройки отображения этапов производства (workflow-driven)
 */
export interface ProductionWorkflowDisplay {
  displayOrderCodes: string[];
  codeToLetter: Record<string, string>;
  codeToName: Record<string, string>;
}

/**
 * Данные дня календаря
 */
export interface DayData {
  date: Date;
  dateKey: string; // Формат DD.MM.YYYY
  orders: CalendarOrder[];
  totalArea: number; // Общая площадь заказов в этот день
}

/**
 * Элемент перетаскивания (Drag Item)
 */
export interface CalendarDragPreview {
  backgroundColor: string;
  borderColor: string;
  height: number;
  meta: string;
  orderLabel: string;
  subtitle: string;
  width: number;
}

export interface DragItem {
  order: CalendarOrder;
  preview?: CalendarDragPreview;
  sourceDate: string; // Исходная дата (DD.MM.YYYY)
}

/**
 * Состояние контекстного меню
 */
export interface ContextMenuState {
  isOpen: boolean;
  position: { x: number; y: number };
  order: CalendarOrder | null;
}

/**
 * Настройки отображения календаря
 */
export interface CalendarSettings {
  compactMode: boolean; // Компактный режим отображения
  showWeekends: boolean; // Показывать выходные
  showEmptyDays: boolean; // Показывать пустые дни
  visibleFields: {
    client: boolean;
    area: boolean;
    materials: boolean;
    statuses: boolean;
    payment: boolean;
  };
}

/**
 * Фильтры календаря
 */
export interface CalendarFilters {
  quickSearch?: string; // Верхний поиск по заказу или клиенту
  orderQuery?: string; // Фильтр по номеру/названию заказа
  clientQuery?: string; // Фильтр по клиенту
  materialName?: string; // Фильтр по материалу
  millingTypeName?: string; // Фильтр по фрезеровке
  paymentStatusName?: string; // Фильтр по статусу оплаты
  orderStatusNames?: string[]; // Фильтр по статусам заказа (любой из выбранных)
  productionStageCodes?: string[]; // Фильтр по буквам этапов в нижней плашке карточки (есть любая из выбранных)
  millingKinds?: CalendarMillingKind[]; // Фильтр по подписи фрезеровки на карточке (любая из выбранных)
}

/** Подпись фрезеровки на карточке календаря (см. getMillingDisplayValue). */
export type CalendarMillingKind = 'Модерн' | 'Фрезеровка' | 'Выборка' | 'Неоклассика';

export interface CalendarFilterOption {
  label: string;
  value: string;
}

/**
 * Статистика календаря
 */
export interface CalendarStats {
  totalOrders: number;
  totalArea: number;
  ordersByStatus: Record<string, number>;
  averageAreaPerDay: number;
}

/**
 * Пропсы компонента DayColumn
 */
export interface DayColumnProps {
  date: Date;
  orders: CalendarOrder[];
  columnWidth: number;
  viewMode?: ViewMode;
  cardScale?: number; // Масштаб карточек (от 0.7 до 1.0)
  productionWorkflowDisplay?: ProductionWorkflowDisplay;
  onDrop?: (item: DragItem, targetDate: Date, targetDateKey: string) => void;
  onOrderDrop?: (order: CalendarOrder, sourceDate: string, targetDate: string) => void;
  onOrderClick?: (order: CalendarOrder) => void;
  onPrintDay?: (date: Date, orders: CalendarOrder[]) => void;
  onContextMenu?: (e: React.MouseEvent, order: CalendarOrder) => void;
  /** Click / right click on the day header; absent = no day menu. */
  onDayContextMenu?: (e: React.MouseEvent, date: Date) => void;
  /** Header send icon («Отправить в чат»); absent = no icon. */
  onDaySend?: (date: Date) => void;
  /** A send for this day is in flight: the icon shows a spinner and ignores clicks. */
  daySending?: boolean;
  /** Send icon tooltip, e.g. «Отправить в чат «ЧПУ»». */
  daySendTitle?: string;
  /** The send icon tooltip opened: refresh the chat name. */
  onDaySendHover?: () => void;
  onCheckboxChange?: (order: CalendarOrder, isChecked: boolean) => void;
  showFinancials?: boolean;
}

/**
 * Пропсы компонента OrderCard
 */
export interface OrderCardProps {
  order: CalendarOrder;
  sourceDate: string;
  cardScale?: number; // Масштаб карточки (от 0.7 до 1.0)
  productionWorkflowDisplay?: ProductionWorkflowDisplay;
  onContextMenu?: (e: React.MouseEvent, order: CalendarOrder) => void;
  onCheckboxChange?: (order: CalendarOrder, isChecked: boolean) => void;
  isDragging?: boolean;
  showFinancials?: boolean;
}

/**
 * Группированные заказы по датам
 */
export type OrdersByDate = Record<string, CalendarOrder[]>;

/** Calendar consumers only require a message, not a native Error instance. */
export type CalendarError = Pick<Error, 'message'>;

/**
 * Тип результата хука useCalendarData
 */
export interface CalendarDataResult {
  ordersByDate: OrdersByDate;
  /** When the orders (and their stage-letter projection) were last read. */
  ordersUpdatedAt?: number;
  isLoading: boolean;
  refetch: () => void;
  productionWorkflowDisplay?: ProductionWorkflowDisplay;
  materialOptions: CalendarFilterOption[];
  millingTypeOptions: CalendarFilterOption[];
  error?: CalendarError;
}

/**
 * Тип результата хука useCalendarDays
 */
export interface CalendarDaysResult {
  days: Date[];
  startDate: Date;
  endDate: Date;
  setCenterDate: (date: Date) => void;
  goToToday: () => void;
  goForward: () => void;
  goBackward: () => void;
}
