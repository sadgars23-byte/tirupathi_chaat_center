import type { MenuCategorySlug } from "@/config/initial-menu";
import type { DatabaseMode } from "@/lib/env";

export interface ShopAuthConfigRecord {
  id: number;
  pinHash: string;
  pinUpdatedAt: string;
  failedAttempts: number;
  lockedUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffSessionRecord {
  id: string;
  tokenHash: string;
  deviceLabel: string;
  isActive: boolean;
  lastActivityAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface OperationalSettingsRecord {
  id: number;
  inactivityTimeoutMinutes: number;
  soundAlertsEnabled: boolean;
  compactCardsEnabled: boolean;
  defaultChaatPricePaise: number;
  defaultCoolDrinkPricePaise: number;
  shopAddress: string;
  shopLogoDataUrl: string | null;
  contactPhone1: string;
  contactPhone2: string;
  updatedAt: string;
}

export type PriceSource = "catalog" | "controlled_default" | "dev_setup";

export interface MenuItemRecord {
  id: string;
  name: string;
  normalizedName: string;
  category: MenuCategorySlug;
  pricePaise: number;
  priceSource: PriceSource;
  isActive: boolean;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MenuSummaryCounts {
  totalItems: number;
  activeItems: number;
  inactiveItems: number;
  chaatTotal: number;
  chaatActive: number;
  chaatInactive: number;
  coolDrinksTotal: number;
  coolDrinksActive: number;
  coolDrinksInactive: number;
}

export interface CreateMenuItemInput {
  name: string;
  category: MenuCategorySlug;
  pricePaise?: number;
}

export interface UpdateMenuItemInput {
  name: string;
  category: MenuCategorySlug;
  pricePaise?: number;
}

export interface UpdateOperationalSettingsInput {
  soundAlertsEnabled?: boolean;
  compactCardsEnabled?: boolean;
  shopAddress?: string;
  shopLogoDataUrl?: string | null;
  contactPhone1?: string;
  contactPhone2?: string;
}

export interface DatabaseStatusInfo {
  mode: DatabaseMode;
  engineLabel: string;
  realtimeMode: string;
  supabaseConfigured: boolean;
  healthy: boolean;
}

// Phase 3: Cool Drinks Stock Management Types

export type StockMovementType =
  | "initial_stock"
  | "received_stock"
  | "stock_correction"
  | "order_reserved"
  | "order_released"
  | "order_sold"
  | "order_restored";

export type StockStatus = "available" | "out_of_stock";

export interface CoolDrinkStockRecord {
  menuItemId: string;
  name: string;
  pricePaise: number;
  isActive: boolean;
  quantityAvailable: number;
  quantityReserved: number;
  quantitySold: number;
  stockStatus: StockStatus;
  updatedAt: string;
}

export interface StockMovementRecord {
  id: string;
  menuItemId: string;
  itemNameSnapshot: string;
  movementType: StockMovementType;
  quantityChanged: number;
  previousAvailable: number;
  newAvailable: number;
  previousReserved: number;
  newReserved: number;
  previousSold: number;
  newSold: number;
  relatedOrderNumber: string | null;
  note: string | null;
  createdAt: string;
}

export interface ReceiveStockInput {
  menuItemId: string;
  quantityAdded: number;
  idempotencyKey: string;
  note?: string;
}

export interface CorrectStockInput {
  menuItemId: string;
  correctedAvailableQuantity: number;
  idempotencyKey: string;
  note?: string;
}

export interface StockMutationResult {
  replayed: boolean;
  stock: CoolDrinkStockRecord;
  movementId?: string;
  difference?: number;
}

export interface OrderStockLineInput {
  menuItemId: string;
  quantity: number;
}

export interface OrderStockTransitionResult {
  replayed: boolean;
  orderNumber: string;
  action: "reserve" | "release" | "complete" | "reopen";
  affectedDrinks: number;
}

export interface StockMovementFilters {
  menuItemId?: string;
  movementType?: StockMovementType;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

// Phase 4: New Order Management Types

export type OrderItemType = "dine_in" | "parcel";
export type OrderType = "dine_in" | "parcel" | "mixed";
export type OrderStatus = "pending" | "active" | "completed" | "cancelled";

export interface OrderableMenuItem {
  id: string;
  name: string;
  category: MenuCategorySlug;
  pricePaise: number;
  isActive: boolean;
  isFavorite: boolean;
  recentCompletedQty: number;
  stockAvailable: number | null;
}

export interface CreateOrderLineInput {
  menuItemId: string;
  quantity: number;
  orderType: OrderItemType;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  menuItemId: string;
  itemNameSnapshot: string;
  categorySnapshot: MenuCategorySlug;
  unitPricePaiseSnapshot: number;
  quantity: number;
  orderType: OrderItemType;
  parcelChargePaise: number;
  lineTotalPaise: number;
  createdAt: string;
}

export type OrderCancellationType = "manual" | "automatic";

export type PaymentMethod = "cash" | "phonepe" | "credit";

export interface CreditCustomerRecord {
  id: string;
  name: string;
  phone: string | null;
  totalCreditPaise: number;
  totalPaidPaise: number;
  balancePaise: number;
  creditOrderCount: number;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreditPaymentRecord {
  id: string;
  customerId: string;
  amountPaise: number;
  paymentMethod: "cash" | "phonepe";
  note: string | null;
  paidAt: string;
  createdAt: string;
}

export interface CreditCustomerDetail {
  customer: CreditCustomerRecord;
  orders: OrderRecord[];
  payments: CreditPaymentRecord[];
}

export interface CreditOverviewSummary {
  totalOutstandingPaise: number;
  customersWithBalanceCount: number;
  totalCustomersCount: number;
  collectedTodayPaise: number;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  activeQueueId?: number | null;
  status: OrderStatus;
  orderType: OrderType;
  paymentMethod: PaymentMethod;
  creditCustomerId?: string | null;
  creditCustomerName?: string | null;
  subtotalPaise: number;
  parcelChargePaise: number;
  totalPaise: number;
  cancellationType: OrderCancellationType | null;
  createdAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  reopenedAt: string | null;
  pendingDeadlineAt: string | null;
  items: OrderItemRecord[];
}

export interface CreatePendingOrderResult {
  replayed: boolean;
  order: OrderRecord;
}

export interface OrderLifecycleResult {
  replayed: boolean;
  order: OrderRecord;
}

export interface AutoCancelSweepResult {
  cancelledOrderCount: number;
  releasedDrinkLines: number;
}

export interface TopSellingItemSummary {
  menuItemId: string;
  itemName: string;
  category: MenuCategorySlug;
  quantitySold: number;
  revenuePaise: number;
}

export interface FrequentlyOrderedItemSummary {
  menuItemId: string;
  itemName: string;
  category: MenuCategorySlug;
  isFavorite: boolean;
  quantitySold30d: number;
}

export interface DashboardSummaryData {
  businessDateIst: string;
  todayCompletedSalesPaise: number;
  totalOrdersCreatedToday: number;
  completedOrdersToday: number;
  pendingOrdersActive: number;
  cancelledOrdersToday: number;
  averageCompletedOrderPaise: number;
  topSellingToday: TopSellingItemSummary[];
  frequentlyOrdered30d: FrequentlyOrderedItemSummary[];
  recentActiveOrders: OrderRecord[];
  recentCompletedOrders: OrderRecord[];
  recentCancelledOrders: OrderRecord[];
}

// Phase 8: Sales Reports & Order History Types

export type SalesReportPeriod = "daily" | "weekly" | "monthly" | "custom";

export interface SalesReportQuery {
  period: SalesReportPeriod;
  date?: string;
  month?: string;
  fromDate?: string;
  toDate?: string;
  nowIso?: string;
}

export interface SalesReportItemBreakdown {
  menuItemId: string;
  itemName: string;
  category: MenuCategorySlug;
  quantitySold: number;
  totalSalesPaise: number;
}

export interface SalesReportDailyBreakdown {
  dateIst: string;
  completedOrdersCount: number;
  totalSalesPaise: number;
}

export interface SalesComparisonMetrics {
  previousLabel: string;
  previousFromDate: string;
  previousToDate: string;
  currentSalesPaise: number;
  previousSalesPaise: number;
  differencePaise: number;
  percentageChange: number | null;
  percentageLabel: string;
  direction: "up" | "down" | "flat" | "new";
}

export interface SalesReportSummary {
  totalSalesPaise: number;
  completedOrdersCount: number;
  totalItemsSold: number;
  averageCompletedOrderPaise: number;
  chaatSalesPaise: number;
  coolDrinksSalesPaise: number;
  totalParcelChargePaise: number;
  cashSalesPaise?: number;
  phonePeSalesPaise?: number;
  cashChaatSalesPaise?: number;
  cashCoolDrinksSalesPaise?: number;
  phonePeChaatSalesPaise?: number;
  phonePeCoolDrinksSalesPaise?: number;
  creditCollectedPaise?: number;
}

export interface SalesReportData {
  period: SalesReportPeriod;
  label: string;
  fromDate: string;
  toDate: string;
  generatedAt: string;
  summary: SalesReportSummary;
  comparison: SalesComparisonMetrics | null;
  itemBreakdown: SalesReportItemBreakdown[];
  dailyBreakdown: SalesReportDailyBreakdown[];
}

export interface SalesCalendarDay {
  dateIst: string;
  completedOrdersCount: number;
  totalSalesPaise: number;
}

export interface SalesCalendarData {
  month: string;
  monthLabel: string;
  fromDate: string;
  toDate: string;
  totalCompletedOrders: number;
  totalSalesPaise: number;
  days: SalesCalendarDay[];
}

export interface OrderHistoryFilters {
  orderNumber?: string;
  status?: "all" | "pending" | "completed" | "cancelled";
  fromDate?: string;
  toDate?: string;
  page?: number;
  pageSize?: number;
}

export interface OrderHistoryStatusCounts {
  all: number;
  pending: number;
  completed: number;
  cancelled: number;
  completedSalesPaise: number;
}

export interface OrderHistoryResult {
  orders: OrderRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: OrderHistoryStatusCounts;
}

export interface DbRepository {
  getDatabaseStatus(): Promise<DatabaseStatusInfo>;

  // Auth & sessions
  getOrInitializeAuthConfig(initialPinHash: string): Promise<ShopAuthConfigRecord>;
  updateAuthFailureState(failedAttempts: number, lockedUntil: string | null): Promise<void>;
  updatePinHash(newPinHash: string): Promise<ShopAuthConfigRecord>;

  createStaffSession(input: {
    tokenHash: string;
    deviceLabel: string;
    expiresAt: string;
  }): Promise<StaffSessionRecord>;
  getStaffSessionByTokenHash(tokenHash: string): Promise<StaffSessionRecord | null>;
  touchStaffSession(sessionId: string, lastActivityAt: string, expiresAt: string): Promise<void>;
  revokeStaffSession(sessionId: string): Promise<void>;
  revokeOtherStaffSessions(keepSessionId: string): Promise<void>;
  countActiveStaffSessions(): Promise<number>;

  // Operational settings
  getOperationalSettings(): Promise<OperationalSettingsRecord>;
  updateOperationalSettings(input: UpdateOperationalSettingsInput): Promise<OperationalSettingsRecord>;

  // Menu management (Phase 2)
  listMenuItems(filters?: {
    category?: MenuCategorySlug;
    status?: "active" | "inactive" | "all";
    search?: string;
    orderableOnly?: boolean;
  }): Promise<MenuItemRecord[]>;
  getMenuItemById(id: string): Promise<MenuItemRecord | null>;
  getMenuSummaryCounts(): Promise<MenuSummaryCounts>;
  createMenuItem(input: CreateMenuItemInput): Promise<MenuItemRecord>;
  updateMenuItem(id: string, input: UpdateMenuItemInput): Promise<MenuItemRecord>;
  setMenuItemActiveStatus(id: string, isActive: boolean): Promise<MenuItemRecord>;
  assertMenuItemOrderable(id: string): Promise<MenuItemRecord>;

  // Cool Drinks Stock Management (Phase 3)
  listCoolDrinkStock(filters?: { search?: string }): Promise<CoolDrinkStockRecord[]>;
  getCoolDrinkStockByMenuItemId(menuItemId: string): Promise<CoolDrinkStockRecord | null>;
  receiveCoolDrinkStock(input: ReceiveStockInput): Promise<StockMutationResult>;
  correctCoolDrinkStock(input: CorrectStockInput): Promise<StockMutationResult>;
  listStockMovements(filters?: StockMovementFilters): Promise<StockMovementRecord[]>;

  // Backend Order-Stock Integration Operations (Phase 3 -> Phase 4)
  reserveStockForOrder(input: {
    orderNumber: string;
    items: OrderStockLineInput[];
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult>;
  releaseStockForCancelledOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult>;
  completeStockForOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult>;
  reopenStockForCompletedOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult>;
  releaseMidnightPendingOrdersStock(input: {
    businessDayStartIso: string;
    idempotencyKeyPrefix: string;
  }): Promise<{ cancelledOrderCount: number; releasedItemCount: number }>;

  // New Order Management & Favourites (Phase 4)
  setMenuItemFavorite(id: string, isFavorite: boolean): Promise<MenuItemRecord>;
  listOrderableMenuCatalog(): Promise<OrderableMenuItem[]>;
  createPendingOrder(input: {
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<CreatePendingOrderResult>;

  // Order Lifecycle Management (Phase 5)
  listOrdersByStatus(status: "pending" | "completed" | "cancelled"): Promise<OrderRecord[]>;
  getOrderById(orderId: string): Promise<OrderRecord | null>;
  editPendingOrder(input: {
    orderId: string;
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult>;
  completePendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    paymentMethod?: PaymentMethod;
    creditCustomerId?: string;
    newCreditCustomer?: { name: string; phone?: string };
  }): Promise<OrderLifecycleResult>;
  cancelPendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    cancellationType?: OrderCancellationType;
  }): Promise<OrderLifecycleResult>;
  reopenCompletedOrder(input: {
    orderId: string;
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult>;
  autoCancelExpiredPendingOrders(nowIso?: string): Promise<AutoCancelSweepResult>;

  // Dashboard Summary (Phase 6)
  getDashboardSummary(nowIso?: string): Promise<DashboardSummaryData>;

  // Sales Reports, Calendar & Order History (Phase 8)
  getSalesReport(query: SalesReportQuery): Promise<SalesReportData>;
  getSalesCalendar(monthYm?: string, nowIso?: string): Promise<SalesCalendarData>;
  searchOrderHistory(filters?: OrderHistoryFilters): Promise<OrderHistoryResult>;

  // Credit Customers & Pay-Later Ledger
  listCreditCustomers(search?: string): Promise<{
    customers: CreditCustomerRecord[];
    summary: CreditOverviewSummary;
  }>;
  getCreditCustomerDetail(customerId: string): Promise<CreditCustomerDetail>;
  createCreditCustomer(input: { name: string; phone?: string }): Promise<CreditCustomerRecord>;
  recordCreditPayment(input: {
    customerId: string;
    amountPaise: number;
    paymentMethod: "cash" | "phonepe";
    note?: string;
    idempotencyKey: string;
  }): Promise<{ replayed: boolean; payment: CreditPaymentRecord; customer: CreditCustomerRecord }>;
}
