import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  cleanMenuItemName,
  normalizeMenuItemName,
  type MenuCategorySlug,
} from "@/config/initial-menu";
import type { ServerConfig } from "@/lib/env";
import { AppError } from "@/lib/errors";
import type {
  AutoCancelSweepResult,
  CoolDrinkStockRecord,
  CorrectStockInput,
  CreateMenuItemInput,
  CreateOrderLineInput,
  CreatePendingOrderResult,
  CreditCustomerDetail,
  CreditCustomerRecord,
  CreditOverviewSummary,
  CreditPaymentRecord,
  DashboardSummaryData,
  DatabaseStatusInfo,
  DbRepository,
  MenuItemRecord,
  MenuSummaryCounts,
  OperationalSettingsRecord,
  OrderCancellationType,
  OrderHistoryFilters,
  OrderHistoryResult,
  OrderItemRecord,
  OrderItemType,
  OrderLifecycleResult,
  OrderRecord,
  OrderStatus,
  OrderStockLineInput,
  OrderStockTransitionResult,
  OrderType,
  OrderableMenuItem,
  PaymentMethod,
  PriceSource,
  ReceiveStockInput,
  SalesCalendarData,
  SalesReportData,
  SalesReportQuery,
  ShopAuthConfigRecord,
  StaffSessionRecord,
  StockMovementFilters,
  StockMovementRecord,
  StockMovementType,
  StockMutationResult,
  UpdateMenuItemInput,
  UpdateOperationalSettingsInput,
} from "@/lib/db/types";
import {
  formatIstMonthLabel,
  getIstDateString,
  getIstMonthBounds,
  isValidIstDateString,
  isValidIstMonthString,
  istRangeToUtcBounds,
} from "@/lib/date/ist";
import { computeSalesComparison, resolveSalesReportPeriod } from "@/lib/reports/periods";

interface PgAuthConfigRow {
  id: number;
  pin_hash: string;
  pin_updated_at: string;
  failed_attempts: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
}

interface PgSessionRow {
  id: string;
  token_hash: string;
  device_label: string;
  is_active: boolean;
  last_activity_at: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

interface PgSettingsRow {
  id: number;
  inactivity_timeout_minutes: number;
  sound_alerts_enabled: boolean;
  compact_cards_enabled: boolean;
  default_chaat_price_paise: number;
  default_cool_drink_price_paise: number;
  shop_address?: string;
  shop_logo_data_url?: string | null;
  contact_phone_1?: string;
  contact_phone_2?: string;
  updated_at: string;
}

interface PgMenuItemRow {
  id: string;
  name: string;
  normalized_name: string;
  category: MenuCategorySlug;
  price_paise: number;
  price_source: PriceSource;
  is_active: boolean;
  is_favorite?: boolean;
  created_at: string;
  updated_at: string;
}

export class SupabaseRepository implements DbRepository {
  private readonly client: SupabaseClient;
  private readonly config: ServerConfig;
  private salesPopularityCache: { map: Map<string, number>; expiresAt: number } | null = null;
  private lastQueueCleanupIstDate: string | null = null;

  constructor(config: ServerConfig) {
    if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
      throw new Error("Supabase URL and Service Role Key are required for SupabaseRepository.");
    }
    this.config = config;
    this.client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  private throwOnError(error: { message: string; code?: string } | null, context: string): never | void {
    if (!error) return;
    if (error.code === "23505") {
      throw new AppError("A matching record already exists.", 409, "DUPLICATE_ENTRY");
    }
    const msg = error.message;
    if (msg.startsWith("INVALID_QUANTITY:") || msg.startsWith("NON_DRINK_ITEM:") || msg.startsWith("NO_STOCK_CHANGE:") || msg.startsWith("INVALID_ORDER:") || msg.startsWith("INVALID_ACTION:") || msg.startsWith("EMPTY_ORDER:") || msg.startsWith("INVALID_ORDER_TYPE:") || msg.startsWith("INVALID_IDEMPOTENCY_KEY:")) {
      throw new AppError(msg.split(":").slice(1).join(":").trim(), 400, msg.split(":")[0]);
    }
    if (msg.startsWith("NOT_FOUND:")) {
      throw new AppError(msg.split(":").slice(1).join(":").trim(), 404, "NOT_FOUND");
    }
    if (msg.startsWith("INSUFFICIENT_STOCK:") || msg.startsWith("ALREADY_RESERVED:") || msg.startsWith("INVALID_ORDER_TRANSITION:")) {
      throw new AppError(msg.split(":").slice(1).join(":").trim(), 409, msg.split(":")[0]);
    }
    if (msg.startsWith("ITEM_INACTIVE:")) {
      throw new AppError(msg.split(":").slice(1).join(":").trim(), 422, "ITEM_INACTIVE");
    }
    throw new AppError(`Database error during ${context}: ${error.message}`, 500, "DB_ERROR");
  }

  private mapAuthRow(row: PgAuthConfigRow): ShopAuthConfigRecord {
    return {
      id: row.id,
      pinHash: row.pin_hash,
      pinUpdatedAt: row.pin_updated_at,
      failedAttempts: row.failed_attempts,
      lockedUntil: row.locked_until,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapSessionRow(row: PgSessionRow): StaffSessionRecord {
    return {
      id: row.id,
      tokenHash: row.token_hash,
      deviceLabel: row.device_label,
      isActive: row.is_active,
      lastActivityAt: row.last_activity_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  private mapSettingsRow(row: PgSettingsRow): OperationalSettingsRecord {
    return {
      id: row.id,
      inactivityTimeoutMinutes: row.inactivity_timeout_minutes,
      soundAlertsEnabled: row.sound_alerts_enabled,
      compactCardsEnabled: row.compact_cards_enabled,
      defaultChaatPricePaise: row.default_chaat_price_paise,
      defaultCoolDrinkPricePaise: row.default_cool_drink_price_paise,
      shopAddress: row.shop_address ?? "",
      shopLogoDataUrl: row.shop_logo_data_url ?? null,
      contactPhone1: row.contact_phone_1 ?? "",
      contactPhone2: row.contact_phone_2 ?? "",
      updatedAt: row.updated_at,
    };
  }

  private mapMenuItemRow(row: PgMenuItemRow): MenuItemRecord {
    return {
      id: row.id,
      name: row.name,
      normalizedName: row.normalized_name,
      category: row.category,
      pricePaise: row.price_paise,
      priceSource: row.price_source,
      isActive: row.is_active,
      isFavorite: Boolean(row.is_favorite),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getDatabaseStatus(): Promise<DatabaseStatusInfo> {
    const { error } = await this.client.from("menu_categories").select("slug").limit(1);
    return {
      mode: "supabase",
      engineLabel: "Supabase Cloud PostgreSQL",
      realtimeMode: this.config.supabaseAnonKey
        ? "Supabase Realtime + Server-Sent Events"
        : "Server-Sent Events (SSE)",
      supabaseConfigured: true,
      healthy: !error,
    };
  }

  async getOrInitializeAuthConfig(initialPinHash: string): Promise<ShopAuthConfigRecord> {
    const { data: existing, error: selectErr } = await this.client
      .from("shop_auth_config")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    this.throwOnError(selectErr, "fetching auth config");
    if (existing) {
      return this.mapAuthRow(existing as PgAuthConfigRow);
    }

    const { data: inserted, error: insertErr } = await this.client
      .from("shop_auth_config")
      .upsert(
        {
          id: 1,
          pin_hash: initialPinHash,
          failed_attempts: 0,
          locked_until: null,
        },
        { onConflict: "id", ignoreDuplicates: true }
      )
      .select("*")
      .eq("id", 1)
      .single();

    this.throwOnError(insertErr, "initializing auth config");
    return this.mapAuthRow(inserted as PgAuthConfigRow);
  }

  async updateAuthFailureState(failedAttempts: number, lockedUntil: string | null): Promise<void> {
    const { error } = await this.client
      .from("shop_auth_config")
      .update({ failed_attempts: failedAttempts, locked_until: lockedUntil })
      .eq("id", 1);
    this.throwOnError(error, "updating auth lockout state");
  }

  async updatePinHash(newPinHash: string): Promise<ShopAuthConfigRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from("shop_auth_config")
      .update({
        pin_hash: newPinHash,
        pin_updated_at: now,
        failed_attempts: 0,
        locked_until: null,
      })
      .eq("id", 1)
      .select("*")
      .single();

    this.throwOnError(error, "updating shop PIN");
    return this.mapAuthRow(data as PgAuthConfigRow);
  }

  async createStaffSession(input: {
    tokenHash: string;
    deviceLabel: string;
    expiresAt: string;
  }): Promise<StaffSessionRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from("staff_sessions")
      .insert({
        token_hash: input.tokenHash,
        device_label: input.deviceLabel,
        is_active: true,
        last_activity_at: now,
        expires_at: input.expiresAt,
      })
      .select("*")
      .single();

    this.throwOnError(error, "creating staff session");
    return this.mapSessionRow(data as PgSessionRow);
  }

  async getStaffSessionByTokenHash(tokenHash: string): Promise<StaffSessionRecord | null> {
    const { data, error } = await this.client
      .from("staff_sessions")
      .select("*")
      .eq("token_hash", tokenHash)
      .maybeSingle();

    this.throwOnError(error, "fetching staff session");
    return data ? this.mapSessionRow(data as PgSessionRow) : null;
  }

  async touchStaffSession(sessionId: string, lastActivityAt: string, expiresAt: string): Promise<void> {
    const { error } = await this.client
      .from("staff_sessions")
      .update({ last_activity_at: lastActivityAt, expires_at: expiresAt })
      .eq("id", sessionId)
      .eq("is_active", true);
    this.throwOnError(error, "updating session activity");
  }

  async revokeStaffSession(sessionId: string): Promise<void> {
    const { error } = await this.client
      .from("staff_sessions")
      .update({ is_active: false, revoked_at: new Date().toISOString() })
      .eq("id", sessionId);
    this.throwOnError(error, "revoking staff session");
  }

  async revokeOtherStaffSessions(keepSessionId: string): Promise<void> {
    const { error } = await this.client
      .from("staff_sessions")
      .update({ is_active: false, revoked_at: new Date().toISOString() })
      .neq("id", keepSessionId)
      .eq("is_active", true);
    this.throwOnError(error, "revoking other sessions");
  }

  async countActiveStaffSessions(): Promise<number> {
    const { count, error } = await this.client
      .from("staff_sessions")
      .select("id", { count: "exact", head: true })
      .eq("is_active", true)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString());
    this.throwOnError(error, "counting active sessions");
    return count ?? 0;
  }

  async getOperationalSettings(): Promise<OperationalSettingsRecord> {
    const { data, error } = await this.client
      .from("operational_settings")
      .select("*")
      .eq("id", 1)
      .maybeSingle();

    this.throwOnError(error, "fetching operational settings");
    if (data) {
      return this.mapSettingsRow(data as PgSettingsRow);
    }

    const { data: inserted, error: insertErr } = await this.client
      .from("operational_settings")
      .upsert(
        {
          id: 1,
          inactivity_timeout_minutes: 30,
          sound_alerts_enabled: true,
          compact_cards_enabled: false,
          default_chaat_price_paise: this.config.defaultChaatPricePaise,
          default_cool_drink_price_paise: this.config.defaultCoolDrinkPricePaise,
        },
        { onConflict: "id" }
      )
      .select("*")
      .single();

    this.throwOnError(insertErr, "initializing operational settings");
    return this.mapSettingsRow(inserted as PgSettingsRow);
  }

  async updateOperationalSettings(input: UpdateOperationalSettingsInput): Promise<OperationalSettingsRecord> {
    const patch: Record<string, unknown> = {};
    if (typeof input.soundAlertsEnabled === "boolean") {
      patch.sound_alerts_enabled = input.soundAlertsEnabled;
    }
    if (typeof input.compactCardsEnabled === "boolean") {
      patch.compact_cards_enabled = input.compactCardsEnabled;
    }
    if (typeof input.shopAddress === "string") patch.shop_address = input.shopAddress;
    if (input.shopLogoDataUrl !== undefined) patch.shop_logo_data_url = input.shopLogoDataUrl;
    if (typeof input.contactPhone1 === "string") patch.contact_phone_1 = input.contactPhone1;
    if (typeof input.contactPhone2 === "string") patch.contact_phone_2 = input.contactPhone2;

    if (Object.keys(patch).length === 0) {
      return this.getOperationalSettings();
    }

    const { data, error } = await this.client
      .from("operational_settings")
      .update(patch)
      .eq("id", 1)
      .select("*")
      .single();

    this.throwOnError(error, "updating operational settings");
    return this.mapSettingsRow(data as PgSettingsRow);
  }

  async listMenuItems(filters?: {
    category?: MenuCategorySlug;
    status?: "active" | "inactive" | "all";
    search?: string;
    orderableOnly?: boolean;
  }): Promise<MenuItemRecord[]> {
    let query = this.client.from("menu_items").select("*").order("category").order("name");

    if (filters?.category) {
      query = query.eq("category", filters.category);
    }
    if (filters?.orderableOnly || filters?.status === "active") {
      query = query.eq("is_active", true);
    } else if (filters?.status === "inactive") {
      query = query.eq("is_active", false);
    }
    if (filters?.search && filters.search.trim().length > 0) {
      query = query.ilike("normalized_name", `%${normalizeMenuItemName(filters.search)}%`);
    }

    const { data, error } = await query;
    this.throwOnError(error, "listing menu items");
    const items = ((data ?? []) as PgMenuItemRow[]).map((row) => this.mapMenuItemRow(row));

    if (!filters?.orderableOnly) {
      return items;
    }

    const { data: stockRows, error: stockErr } = await this.client
      .from("stock_items")
      .select("menu_item_id, quantity_available");
    this.throwOnError(stockErr, "checking stock for orderable menu items");

    const availMap = new Map<string, number>();
    for (const r of (stockRows ?? []) as Array<{ menu_item_id: string; quantity_available: number }>) {
      availMap.set(r.menu_item_id, r.quantity_available);
    }

    return items.filter(
      (item) => item.category === "chaat_center" || (availMap.get(item.id) ?? 0) > 0
    );
  }

  async getMenuItemById(id: string): Promise<MenuItemRecord | null> {
    const { data, error } = await this.client
      .from("menu_items")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    this.throwOnError(error, "fetching menu item");
    return data ? this.mapMenuItemRow(data as PgMenuItemRow) : null;
  }

  async getMenuSummaryCounts(): Promise<MenuSummaryCounts> {
    const { data, error } = await this.client.from("menu_items").select("category, is_active");
    this.throwOnError(error, "counting menu items");

    const counts: MenuSummaryCounts = {
      totalItems: 0,
      activeItems: 0,
      inactiveItems: 0,
      chaatTotal: 0,
      chaatActive: 0,
      chaatInactive: 0,
      coolDrinksTotal: 0,
      coolDrinksActive: 0,
      coolDrinksInactive: 0,
    };

    for (const row of (data ?? []) as { category: MenuCategorySlug; is_active: boolean }[]) {
      counts.totalItems += 1;
      if (row.is_active) counts.activeItems += 1;
      else counts.inactiveItems += 1;

      if (row.category === "chaat_center") {
        counts.chaatTotal += 1;
        if (row.is_active) counts.chaatActive += 1;
        else counts.chaatInactive += 1;
      } else if (row.category === "cool_drinks") {
        counts.coolDrinksTotal += 1;
        if (row.is_active) counts.coolDrinksActive += 1;
        else counts.coolDrinksInactive += 1;
      }
    }

    return counts;
  }

  async createMenuItem(input: CreateMenuItemInput): Promise<MenuItemRecord> {
    const cleanName = cleanMenuItemName(input.name);
    const normalizedName = normalizeMenuItemName(input.name);

    const { data: existing, error: dupErr } = await this.client
      .from("menu_items")
      .select("id, is_active")
      .eq("category", input.category)
      .eq("normalized_name", normalizedName)
      .maybeSingle();

    this.throwOnError(dupErr, "checking duplicate menu item");
    if (existing) {
      const stateText = existing.is_active
        ? "already exists"
        : "already exists as an inactive item (you can reactivate it)";
      throw new AppError(`"${cleanName}" ${stateText} in this category.`, 409, "DUPLICATE_MENU_ITEM");
    }

    const { data: catalogMatch, error: catalogErr } = await this.client
      .from("controlled_price_catalog")
      .select("price_paise")
      .eq("category", input.category)
      .eq("normalized_name", normalizedName)
      .maybeSingle();

    this.throwOnError(catalogErr, "looking up controlled price");
    const settings = await this.getOperationalSettings();
    const hasCustomPrice =
      typeof input.pricePaise === "number" &&
      Number.isInteger(input.pricePaise) &&
      input.pricePaise > 0 &&
      input.pricePaise <= 1_000_000;
    const pricePaise = hasCustomPrice
      ? input.pricePaise!
      : ((catalogMatch as { price_paise: number } | null)?.price_paise ??
        (input.category === "chaat_center"
          ? settings.defaultChaatPricePaise
          : settings.defaultCoolDrinkPricePaise));
    const priceSource: PriceSource = hasCustomPrice
      ? "dev_setup"
      : catalogMatch
        ? "catalog"
        : "controlled_default";

    const { data, error } = await this.client
      .from("menu_items")
      .insert({
        name: cleanName,
        normalized_name: normalizedName,
        category: input.category,
        price_paise: pricePaise,
        price_source: priceSource,
        is_active: true,
      })
      .select("*")
      .single();

    this.throwOnError(error, "creating menu item");
    const created = this.mapMenuItemRow(data as PgMenuItemRow);
    if (created.category === "cool_drinks") {
      await this.ensurePgCoolDrinkInitialized(created.id, created.name);
    }
    return created;
  }

  private async ensurePgCoolDrinkInitialized(menuItemId: string, itemName: string): Promise<void> {
    await this.client
      .from("stock_items")
      .upsert(
        { menu_item_id: menuItemId, quantity_available: 0, quantity_reserved: 0, quantity_sold: 0 },
        { onConflict: "menu_item_id", ignoreDuplicates: true }
      );
    await this.client.from("stock_movements").upsert(
      {
        menu_item_id: menuItemId,
        item_name_snapshot: itemName,
        movement_type: "initial_stock",
        quantity_changed: 0,
        previous_available: 0,
        new_available: 0,
        previous_reserved: 0,
        new_reserved: 0,
        previous_sold: 0,
        new_sold: 0,
        note: "Initial stock ledger entry",
        idempotency_key: `initial_stock:${menuItemId}`,
      },
      { onConflict: "idempotency_key", ignoreDuplicates: true }
    );
  }

  async updateMenuItem(id: string, input: UpdateMenuItemInput): Promise<MenuItemRecord> {
    const existing = await this.getMenuItemById(id);
    if (!existing) {
      throw new AppError("Menu item not found.", 404, "NOT_FOUND");
    }

    if (existing.category === "cool_drinks" && input.category !== "cool_drinks") {
      const stock = await this.getCoolDrinkStockByMenuItemId(id);
      if (stock && stock.quantityReserved > 0) {
        throw new AppError(
          `Cannot move "${existing.name}" out of Cool Drinks while ${stock.quantityReserved} unit(s) are reserved in pending orders.`,
          409,
          "RESERVED_STOCK_EXISTS"
        );
      }
    }

    const cleanName = cleanMenuItemName(input.name);
    const normalizedName = normalizeMenuItemName(input.name);

    const { data: collision, error: dupErr } = await this.client
      .from("menu_items")
      .select("id")
      .eq("category", input.category)
      .eq("normalized_name", normalizedName)
      .neq("id", id)
      .maybeSingle();

    this.throwOnError(dupErr, "checking duplicate menu item on edit");
    if (collision) {
      throw new AppError(
        `Another item named "${cleanName}" already exists in the selected category.`,
        409,
        "DUPLICATE_MENU_ITEM"
      );
    }

    const nextPricePaise =
      typeof input.pricePaise === "number" &&
      Number.isInteger(input.pricePaise) &&
      input.pricePaise > 0 &&
      input.pricePaise <= 1_000_000
        ? input.pricePaise
        : existing.pricePaise;

    const { data, error } = await this.client
      .from("menu_items")
      .update({
        name: cleanName,
        normalized_name: normalizedName,
        category: input.category,
        price_paise: nextPricePaise,
      })
      .eq("id", id)
      .select("*")
      .single();

    this.throwOnError(error, "updating menu item");
    const updated = this.mapMenuItemRow(data as PgMenuItemRow);
    if (updated.category === "cool_drinks") {
      await this.ensurePgCoolDrinkInitialized(updated.id, updated.name);
    }
    return updated;
  }

  async setMenuItemActiveStatus(id: string, isActive: boolean): Promise<MenuItemRecord> {
    const existing = await this.getMenuItemById(id);
    if (!existing) {
      throw new AppError("Menu item not found.", 404, "NOT_FOUND");
    }

    const { data, error } = await this.client
      .from("menu_items")
      .update({ is_active: isActive })
      .eq("id", id)
      .select("*")
      .single();

    this.throwOnError(error, "updating menu item status");
    return this.mapMenuItemRow(data as PgMenuItemRow);
  }

  async assertMenuItemOrderable(id: string): Promise<MenuItemRecord> {
    const item = await this.getMenuItemById(id);
    if (!item) {
      throw new AppError("Menu item does not exist.", 404, "NOT_FOUND");
    }
    if (!item.isActive) {
      throw new AppError(
        `Cannot add "${item.name}" to an order because it is deactivated.`,
        422,
        "ITEM_INACTIVE"
      );
    }
    if (item.category === "cool_drinks") {
      const stock = await this.getCoolDrinkStockByMenuItemId(id);
      if (!stock || stock.quantityAvailable <= 0) {
        throw new AppError(
          `"${item.name}" is currently out of stock and unavailable for new orders.`,
          422,
          "OUT_OF_STOCK"
        );
      }
    }
    return item;
  }

  async listCoolDrinkStock(filters?: { search?: string }): Promise<CoolDrinkStockRecord[]> {
    let query = this.client
      .from("menu_items")
      .select("id, name, price_paise, is_active, created_at, stock_items(quantity_available, quantity_reserved, quantity_sold, updated_at)")
      .eq("category", "cool_drinks")
      .order("name");

    if (filters?.search && filters.search.trim().length > 0) {
      query = query.ilike("normalized_name", `%${normalizeMenuItemName(filters.search)}%`);
    }

    const { data, error } = await query;
    this.throwOnError(error, "listing cool drinks stock");

    return ((data ?? []) as Array<{
      id: string;
      name: string;
      price_paise: number;
      is_active: boolean;
      created_at: string;
      stock_items:
        | Array<{
            quantity_available: number;
            quantity_reserved: number;
            quantity_sold: number;
            updated_at: string;
          }>
        | {
            quantity_available: number;
            quantity_reserved: number;
            quantity_sold: number;
            updated_at: string;
          }
        | null;
    }>).map((row) => {
      const stockObj = Array.isArray(row.stock_items) ? row.stock_items[0] : row.stock_items;
      const available = stockObj?.quantity_available ?? 0;
      return {
        menuItemId: row.id,
        name: row.name,
        pricePaise: row.price_paise,
        isActive: row.is_active,
        quantityAvailable: available,
        quantityReserved: stockObj?.quantity_reserved ?? 0,
        quantitySold: stockObj?.quantity_sold ?? 0,
        stockStatus: available > 0 ? "available" : "out_of_stock",
        updatedAt: stockObj?.updated_at ?? row.created_at,
      };
    });
  }

  async getCoolDrinkStockByMenuItemId(menuItemId: string): Promise<CoolDrinkStockRecord | null> {
    const item = await this.getMenuItemById(menuItemId);
    if (!item) return null;
    if (item.category !== "cool_drinks") {
      throw new AppError("Stock tracking applies only to Cool Drinks.", 400, "NON_DRINK_ITEM");
    }

    const { data, error } = await this.client
      .from("stock_items")
      .select("quantity_available, quantity_reserved, quantity_sold, updated_at")
      .eq("menu_item_id", menuItemId)
      .maybeSingle();

    this.throwOnError(error, "fetching cool drink stock");
    const stockRow = data as {
      quantity_available: number;
      quantity_reserved: number;
      quantity_sold: number;
      updated_at: string;
    } | null;

    const available = stockRow?.quantity_available ?? 0;
    return {
      menuItemId: item.id,
      name: item.name,
      pricePaise: item.pricePaise,
      isActive: item.isActive,
      quantityAvailable: available,
      quantityReserved: stockRow?.quantity_reserved ?? 0,
      quantitySold: stockRow?.quantity_sold ?? 0,
      stockStatus: available > 0 ? "available" : "out_of_stock",
      updatedAt: stockRow?.updated_at ?? item.createdAt,
    };
  }

  async receiveCoolDrinkStock(input: ReceiveStockInput): Promise<StockMutationResult> {
    if (!Number.isInteger(input.quantityAdded) || input.quantityAdded <= 0) {
      throw new AppError("Received quantity must be a positive whole number.", 400, "INVALID_QUANTITY");
    }

    const { data, error } = await this.client.rpc("stock_receive_rpc", {
      p_menu_item_id: input.menuItemId,
      p_quantity_added: input.quantityAdded,
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "receiving stock");

    const payload = data as { replayed?: boolean; movementId?: string };
    const stock = await this.getCoolDrinkStockByMenuItemId(input.menuItemId);
    if (!stock) {
      throw new AppError("Stock item not found after update.", 404, "NOT_FOUND");
    }

    return {
      replayed: Boolean(payload?.replayed),
      stock,
      movementId: payload?.movementId,
    };
  }

  async correctCoolDrinkStock(input: CorrectStockInput): Promise<StockMutationResult> {
    if (!Number.isInteger(input.correctedAvailableQuantity) || input.correctedAvailableQuantity < 0) {
      throw new AppError(
        "Corrected available stock must be a non-negative whole number.",
        400,
        "INVALID_QUANTITY"
      );
    }

    const { data, error } = await this.client.rpc("stock_correct_rpc", {
      p_menu_item_id: input.menuItemId,
      p_corrected_available: input.correctedAvailableQuantity,
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "correcting stock");

    const payload = data as { replayed?: boolean; movementId?: string; difference?: number };
    const stock = await this.getCoolDrinkStockByMenuItemId(input.menuItemId);
    if (!stock) {
      throw new AppError("Stock item not found after correction.", 404, "NOT_FOUND");
    }

    return {
      replayed: Boolean(payload?.replayed),
      stock,
      movementId: payload?.movementId,
      difference: payload?.difference,
    };
  }

  async listStockMovements(filters?: StockMovementFilters): Promise<StockMovementRecord[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 200, 1), 500);
    let query = this.client
      .from("stock_movements")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (filters?.menuItemId) {
      query = query.eq("menu_item_id", filters.menuItemId);
    }
    if (filters?.movementType) {
      query = query.eq("movement_type", filters.movementType);
    }
    if (filters?.fromDate) {
      query = query.gte("created_at", filters.fromDate);
    }
    if (filters?.toDate) {
      query = query.lte("created_at", filters.toDate);
    }

    const { data, error } = await query;
    this.throwOnError(error, "listing stock movements");

    return ((data ?? []) as Array<{
      id: string;
      menu_item_id: string;
      item_name_snapshot: string;
      movement_type: StockMovementType;
      quantity_changed: number;
      previous_available: number;
      new_available: number;
      previous_reserved: number;
      new_reserved: number;
      previous_sold: number;
      new_sold: number;
      related_order_number: string | null;
      note: string | null;
      created_at: string;
    }>).map((row) => ({
      id: row.id,
      menuItemId: row.menu_item_id,
      itemNameSnapshot: row.item_name_snapshot,
      movementType: row.movement_type,
      quantityChanged: row.quantity_changed,
      previousAvailable: row.previous_available,
      newAvailable: row.new_available,
      previousReserved: row.previous_reserved,
      newReserved: row.new_reserved,
      previousSold: row.previous_sold,
      newSold: row.new_sold,
      relatedOrderNumber: row.related_order_number,
      note: row.note,
      createdAt: row.created_at,
    }));
  }

  async reserveStockForOrder(input: {
    orderNumber: string;
    items: OrderStockLineInput[];
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    const { data, error } = await this.client.rpc("stock_order_transition_rpc", {
      p_action: "reserve",
      p_order_number: input.orderNumber,
      p_items: input.items,
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "reserving order stock");
    return data as OrderStockTransitionResult;
  }

  async releaseStockForCancelledOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    const { data, error } = await this.client.rpc("stock_order_transition_rpc", {
      p_action: "release",
      p_order_number: input.orderNumber,
      p_items: [],
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "releasing order stock");
    return data as OrderStockTransitionResult;
  }

  async completeStockForOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    const { data, error } = await this.client.rpc("stock_order_transition_rpc", {
      p_action: "complete",
      p_order_number: input.orderNumber,
      p_items: [],
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "completing order stock");
    return data as OrderStockTransitionResult;
  }

  async reopenStockForCompletedOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    const { data, error } = await this.client.rpc("stock_order_transition_rpc", {
      p_action: "reopen",
      p_order_number: input.orderNumber,
      p_items: [],
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    this.throwOnError(error, "reopening order stock");
    return data as OrderStockTransitionResult;
  }

  async releaseMidnightPendingOrdersStock(input: {
    businessDayStartIso: string;
    idempotencyKeyPrefix: string;
  }): Promise<{ cancelledOrderCount: number; releasedItemCount: number }> {
    const { data: staleOrders, error } = await this.client
      .from("orders")
      .select("order_number")
      .in("status", ["pending", "active"])
      .lt("created_at", input.businessDayStartIso);
    this.throwOnError(error, "finding midnight pending orders");

    let cancelledOrderCount = 0;
    let releasedItemCount = 0;
    const now = new Date().toISOString();

    for (const order of (staleOrders ?? []) as Array<{ order_number: string }>) {
      const res = await this.releaseStockForCancelledOrder({
        orderNumber: order.order_number,
        idempotencyKey: `${input.idempotencyKeyPrefix}:${order.order_number}`,
        note: "Auto-cancelled at midnight",
      });
      await this.client
        .from("orders")
        .update({
          status: "cancelled",
          cancellation_reason: "Auto-cancelled at midnight",
          cancelled_at: now,
        })
        .eq("order_number", order.order_number)
        .in("status", ["pending", "active"]);

      if (!res.replayed) {
        cancelledOrderCount += 1;
        releasedItemCount += res.affectedDrinks;
      }
    }

    return { cancelledOrderCount, releasedItemCount };
  }

  async setMenuItemFavorite(id: string, isFavorite: boolean): Promise<MenuItemRecord> {
    const existing = await this.getMenuItemById(id);
    if (!existing) {
      throw new AppError("Menu item not found.", 404, "NOT_FOUND");
    }

    const { data, error } = await this.client
      .from("menu_items")
      .update({ is_favorite: isFavorite })
      .eq("id", id)
      .select("*")
      .single();

    this.throwOnError(error, "updating favourite status");
    return this.mapMenuItemRow(data as PgMenuItemRow);
  }

  async listOrderableMenuCatalog(): Promise<OrderableMenuItem[]> {
    const now = Date.now();
    const cachedPopularity =
      this.salesPopularityCache && this.salesPopularityCache.expiresAt > now
        ? this.salesPopularityCache.map
        : null;

    const menuPromise = this.client
      .from("menu_items")
      .select("id, name, category, price_paise, is_active, is_favorite, stock_items(quantity_available)")
      .eq("is_active", true);

    let salesMap: Map<string, number>;
    let menuRows: unknown;
    let menuErr: { message: string; code?: string } | null;

    if (cachedPopularity) {
      const res = await menuPromise;
      menuRows = res.data;
      menuErr = res.error;
      this.throwOnError(menuErr, "listing orderable menu catalog");
      salesMap = cachedPopularity;
    } else {
      const thirtyDaysAgoIso = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
      const [menuRes, ordersRes] = await Promise.all([
        menuPromise,
        this.client
          .from("orders")
          .select("id, completed_at, created_at, order_items(menu_item_id, quantity)")
          .eq("status", "completed")
          .gte("created_at", thirtyDaysAgoIso),
      ]);

      menuRows = menuRes.data;
      menuErr = menuRes.error;
      this.throwOnError(menuErr, "listing orderable menu catalog");
      this.throwOnError(ordersRes.error, "aggregating 30-day completed sales");

      salesMap = new Map<string, number>();
      for (const order of (ordersRes.data ?? []) as Array<{
        completed_at: string | null;
        created_at: string;
        order_items: Array<{ menu_item_id: string; quantity: number }> | null;
      }>) {
        const effectiveDate = order.completed_at ?? order.created_at;
        if (effectiveDate < thirtyDaysAgoIso) continue;
        for (const line of order.order_items ?? []) {
          salesMap.set(line.menu_item_id, (salesMap.get(line.menu_item_id) ?? 0) + line.quantity);
        }
      }

      // Cache 30-day popularity for 5 minutes to avoid scanning a month of orders on every load
      this.salesPopularityCache = {
        map: salesMap,
        expiresAt: now + 5 * 60_000,
      };
    }

    const catalog = ((menuRows ?? []) as Array<{
      id: string;
      name: string;
      category: MenuCategorySlug;
      price_paise: number;
      is_active: boolean;
      is_favorite: boolean;
      stock_items:
        | Array<{ quantity_available: number }>
        | { quantity_available: number }
        | null;
    }>).map((row) => {
      const stockObj = Array.isArray(row.stock_items) ? row.stock_items[0] : row.stock_items;
      const stockAvailable =
        row.category === "cool_drinks" ? (stockObj?.quantity_available ?? 0) : null;
      return {
        id: row.id,
        name: row.name,
        category: row.category,
        pricePaise: row.price_paise,
        isActive: row.is_active,
        isFavorite: Boolean(row.is_favorite),
        recentCompletedQty: salesMap.get(row.id) ?? 0,
        stockAvailable,
      };
    });

    catalog.sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) return a.isFavorite ? -1 : 1;
      if (b.recentCompletedQty !== a.recentCompletedQty) {
        return b.recentCompletedQty - a.recentCompletedQty;
      }
      return a.name.localeCompare(b.name);
    });

    return catalog;
  }

  async createPendingOrder(input: {
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<CreatePendingOrderResult> {
    const { data, error } = await this.client.rpc("create_pending_order_rpc", {
      p_items: input.items,
      p_idempotency_key: input.idempotencyKey,
    });
    this.throwOnError(error, "creating pending order");
    return data as CreatePendingOrderResult;
  }

  private mapPgOrderRow(row: {
    id: string;
    order_number: string;
    active_queue_id?: number | null;
    status: OrderStatus;
    order_type: OrderType;
    payment_method: PaymentMethod;
    credit_customer_id?: string | null;
    credit_customer_name?: string | null;
    subtotal_paise: number;
    parcel_charge_paise: number;
    total_paise: number;
    cancellation_type: OrderCancellationType | null;
    created_at: string;
    completed_at: string | null;
    cancelled_at: string | null;
    reopened_at: string | null;
    pending_deadline_at: string | null;
    order_items?: Array<{
      id: string;
      order_id: string;
      menu_item_id: string;
      item_name_snapshot: string;
      category_snapshot: MenuCategorySlug;
      unit_price_paise_snapshot: number;
      quantity: number;
      order_type: OrderItemType;
      parcel_charge_paise: number;
      line_total_paise: number;
      created_at: string;
    }>;
  }): OrderRecord {
    const items: OrderItemRecord[] = (row.order_items ?? []).map((item) => ({
      id: item.id,
      orderId: item.order_id,
      menuItemId: item.menu_item_id,
      itemNameSnapshot: item.item_name_snapshot,
      categorySnapshot: item.category_snapshot,
      unitPricePaiseSnapshot: item.unit_price_paise_snapshot,
      quantity: item.quantity,
      orderType: item.order_type,
      parcelChargePaise: item.parcel_charge_paise,
      lineTotalPaise: item.line_total_paise,
      createdAt: item.created_at,
    }));

    const effectiveActiveDateIst = getIstDateString(new Date(row.reopened_at ?? row.created_at));
    const todayIst = getIstDateString(new Date());
    const activeQueueId =
      (row.status === "pending" || row.status === "active") && effectiveActiveDateIst === todayIst
        ? (row.active_queue_id ?? null)
        : null;

    return {
      id: row.id,
      orderNumber: row.order_number,
      activeQueueId,
      status: row.status,
      orderType: row.order_type,
      paymentMethod: row.payment_method ?? "cash",
      creditCustomerId: row.credit_customer_id ?? null,
      creditCustomerName: row.credit_customer_name ?? null,
      subtotalPaise: row.subtotal_paise,
      parcelChargePaise: row.parcel_charge_paise,
      totalPaise: row.total_paise,
      cancellationType: row.cancellation_type ?? null,
      createdAt: row.created_at,
      completedAt: row.completed_at ?? null,
      cancelledAt: row.cancelled_at ?? null,
      reopenedAt: row.reopened_at ?? null,
      pendingDeadlineAt: row.pending_deadline_at ?? null,
      items,
    };
  }

  private async purgeOldOrdersSupabase(todayStartIso: string): Promise<void> {
    try {
      const [{ data: oldCancelled }, { data: oldCompleted }] = await Promise.all([
        this.client
          .from("orders")
          .select("id")
          .eq("status", "cancelled")
          .lt("cancelled_at", todayStartIso)
          .limit(500),
        this.client
          .from("orders")
          .select("id")
          .eq("status", "completed")
          .neq("payment_method", "credit")
          .lt("completed_at", todayStartIso)
          .limit(500),
      ]);
      const idsToDelete = [
        ...((oldCancelled ?? []) as Array<{ id: string }>).map((r) => r.id),
        ...((oldCompleted ?? []) as Array<{ id: string }>).map((r) => r.id),
      ];
      if (idsToDelete.length === 0) return;
      await this.client.from("order_items").delete().in("order_id", idsToDelete);
      await this.client.from("orders").delete().in("id", idsToDelete);
    } catch {
      // Non-fatal: UI still filters to today's orders only
    }
  }

  async listOrdersByStatus(status: "pending" | "completed" | "cancelled"): Promise<OrderRecord[]> {
    await this.autoCancelExpiredPendingOrders();
    const todayIst = getIstDateString(new Date());
    const todayStartIso = `${todayIst}T00:00:00.000+05:30`;

    // Clear stale previous-day active_queue_id values & purge old non-credit completed/cancelled orders once per IST day per instance
    if (this.lastQueueCleanupIstDate !== todayIst) {
      await Promise.all([
        this.client
          .from("orders")
          .update({ active_queue_id: null })
          .in("status", ["pending", "active"])
          .not("active_queue_id", "is", null)
          .lt("created_at", todayStartIso)
          .is("reopened_at", null),
        this.client
          .from("orders")
          .update({ active_queue_id: null })
          .in("status", ["pending", "active"])
          .not("active_queue_id", "is", null)
          .lt("reopened_at", todayStartIso),
      ]);
      await this.purgeOldOrdersSupabase(todayStartIso);
      this.lastQueueCleanupIstDate = todayIst;
    }

    let query = this.client
      .from("orders")
      .select("*, order_items(*)")
      .limit(300);

    if (status === "pending") {
      query = query.in("status", ["pending", "active"]).order("created_at", { ascending: true });
    } else if (status === "completed") {
      query = query
        .eq("status", "completed")
        .gte("completed_at", todayStartIso)
        .order("completed_at", { ascending: false, nullsFirst: false });
    } else {
      query = query
        .eq("status", "cancelled")
        .gte("cancelled_at", todayStartIso)
        .order("cancelled_at", { ascending: false, nullsFirst: false });
    }

    const { data, error } = await query;
    this.throwOnError(error, `listing ${status} orders`);
    return ((data ?? []) as Array<Parameters<SupabaseRepository["mapPgOrderRow"]>[0]>).map(
      (row) => this.mapPgOrderRow(row)
    );
  }

  async getOrderById(orderId: string): Promise<OrderRecord | null> {
    const { data, error } = await this.client
      .from("orders")
      .select("*, order_items(*)")
      .eq("id", orderId)
      .maybeSingle();
    this.throwOnError(error, "fetching order by id");
    return data
      ? this.mapPgOrderRow(data as Parameters<SupabaseRepository["mapPgOrderRow"]>[0])
      : null;
  }

  async editPendingOrder(input: {
    orderId: string;
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult> {
    const { data, error } = await this.client.rpc("edit_pending_order_rpc", {
      p_order_id: input.orderId,
      p_items: input.items,
      p_idempotency_key: input.idempotencyKey,
    });
    this.throwOnError(error, "editing pending order");
    return data as OrderLifecycleResult;
  }

  async completePendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    paymentMethod?: PaymentMethod;
    creditCustomerId?: string;
    newCreditCustomer?: { name: string; phone?: string };
  }): Promise<OrderLifecycleResult> {
    const { data, error } = await this.client.rpc("complete_pending_order_rpc", {
      p_order_id: input.orderId,
      p_idempotency_key: input.idempotencyKey,
      p_payment_method: input.paymentMethod ?? "cash",
      p_credit_customer_id: input.creditCustomerId ?? null,
      p_new_customer_name: input.newCreditCustomer?.name ?? null,
      p_new_customer_phone: input.newCreditCustomer?.phone ?? null,
    });
    this.throwOnError(error, "completing pending order");
    return data as OrderLifecycleResult;
  }

  async cancelPendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    cancellationType?: OrderCancellationType;
  }): Promise<OrderLifecycleResult> {
    const { data, error } = await this.client.rpc("cancel_pending_order_rpc", {
      p_order_id: input.orderId,
      p_idempotency_key: input.idempotencyKey,
      p_cancellation_type: input.cancellationType ?? "manual",
    });
    this.throwOnError(error, "cancelling pending order");
    return data as OrderLifecycleResult;
  }

  async reopenCompletedOrder(input: {
    orderId: string;
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult> {
    const { data, error } = await this.client.rpc("reopen_completed_order_rpc", {
      p_order_id: input.orderId,
      p_idempotency_key: input.idempotencyKey,
    });
    this.throwOnError(error, "reopening completed order");
    return data as OrderLifecycleResult;
  }

  async autoCancelExpiredPendingOrders(_nowIso?: string): Promise<AutoCancelSweepResult> {
    // Active pending orders must persist across midnight into the next day.
    // Staff manually complete or cancel active orders.
    return { cancelledOrderCount: 0, releasedDrinkLines: 0 };
  }

  async getDashboardSummary(nowIso?: string): Promise<DashboardSummaryData> {
    const { data, error } = await this.client.rpc("get_dashboard_summary_rpc", {
      p_now: nowIso ?? new Date().toISOString(),
    });
    this.throwOnError(error, "fetching dashboard summary");
    return data as DashboardSummaryData;
  }

  async getSalesReport(query: SalesReportQuery): Promise<SalesReportData> {
    const nowDate = query.nowIso ? new Date(query.nowIso) : new Date();
    const resolved = resolveSalesReportPeriod({
      period: query.period,
      date: query.date,
      month: query.month,
      fromDate: query.fromDate,
      toDate: query.toDate,
      nowDate,
    });

    const { data, error } = await this.client.rpc("get_sales_report_rpc", {
      p_from_date: resolved.fromDate,
      p_to_date: resolved.toDate,
      p_prev_from_date: resolved.previousRange?.fromDate ?? null,
      p_prev_to_date: resolved.previousRange?.toDate ?? null,
      p_now: nowDate.toISOString(),
    });
    this.throwOnError(error, "fetching sales report");

    const payload = data as {
      summary: SalesReportData["summary"];
      previousSalesPaise: number;
      itemBreakdown: SalesReportData["itemBreakdown"];
      dailyBreakdown: SalesReportData["dailyBreakdown"];
    };

    const summary: SalesReportData["summary"] = { ...payload.summary };
    const missingPaymentBreakdown =
      summary.cashChaatSalesPaise === undefined ||
      summary.cashCoolDrinksSalesPaise === undefined ||
      summary.phonePeChaatSalesPaise === undefined ||
      summary.phonePeCoolDrinksSalesPaise === undefined;

    if (missingPaymentBreakdown) {
      const utcBounds = istRangeToUtcBounds(resolved.fromDate, resolved.toDate);
      const { data: orderRows, error: ordersError } = await this.client
        .from("orders")
        .select("payment_method, parcel_charge_paise, total_paise, order_items(category_snapshot, line_total_paise)")
        .eq("status", "completed")
        .gte("completed_at", utcBounds.startIso)
        .lt("completed_at", utcBounds.endExclusiveIso);
      this.throwOnError(ordersError, "fetching payment category breakdown");

      let cashSalesPaise = 0;
      let phonePeSalesPaise = 0;
      let cashChaatSalesPaise = 0;
      let cashCoolDrinksSalesPaise = 0;
      let phonePeChaatSalesPaise = 0;
      let phonePeCoolDrinksSalesPaise = 0;

      for (const row of (orderRows ?? []) as Array<{
        payment_method: PaymentMethod;
        parcel_charge_paise: number;
        total_paise: number;
        order_items?: Array<{ category_snapshot: string; line_total_paise: number }>;
      }>) {
        if (row.payment_method === "credit") continue;
        const isPhonePe = row.payment_method === "phonepe";
        if (isPhonePe) {
          phonePeSalesPaise += row.total_paise ?? 0;
          phonePeChaatSalesPaise += row.parcel_charge_paise ?? 0;
        } else {
          cashSalesPaise += row.total_paise ?? 0;
          cashChaatSalesPaise += row.parcel_charge_paise ?? 0;
        }
        for (const item of row.order_items ?? []) {
          if (item.category_snapshot === "cool_drinks") {
            if (isPhonePe) phonePeCoolDrinksSalesPaise += item.line_total_paise ?? 0;
            else cashCoolDrinksSalesPaise += item.line_total_paise ?? 0;
          } else {
            if (isPhonePe) phonePeChaatSalesPaise += item.line_total_paise ?? 0;
            else cashChaatSalesPaise += item.line_total_paise ?? 0;
          }
        }
      }

      summary.cashSalesPaise = summary.cashSalesPaise ?? cashSalesPaise;
      summary.phonePeSalesPaise = summary.phonePeSalesPaise ?? phonePeSalesPaise;
      summary.cashChaatSalesPaise = cashChaatSalesPaise;
      summary.cashCoolDrinksSalesPaise = cashCoolDrinksSalesPaise;
      summary.phonePeChaatSalesPaise = phonePeChaatSalesPaise;
      summary.phonePeCoolDrinksSalesPaise = phonePeCoolDrinksSalesPaise;
    }

    return {
      period: resolved.period,
      label: resolved.label,
      fromDate: resolved.fromDate,
      toDate: resolved.toDate,
      generatedAt: nowDate.toISOString(),
      summary,
      comparison: resolved.previousRange
        ? computeSalesComparison(
            payload.summary.totalSalesPaise,
            payload.previousSalesPaise ?? 0,
            resolved.previousRange.label,
            resolved.previousRange.fromDate,
            resolved.previousRange.toDate
          )
        : null,
      itemBreakdown: payload.itemBreakdown ?? [],
      dailyBreakdown: payload.dailyBreakdown ?? [],
    };
  }

  async getSalesCalendar(monthYm?: string, nowIso?: string): Promise<SalesCalendarData> {
    const nowDate = nowIso ? new Date(nowIso) : new Date();
    const ym = monthYm?.trim() || getIstDateString(nowDate).slice(0, 7);
    if (!isValidIstMonthString(ym)) {
      throw new AppError("Valid calendar month (YYYY-MM) is required.", 400, "INVALID_MONTH");
    }
    const bounds = getIstMonthBounds(ym);

    const { data, error } = await this.client.rpc("get_sales_calendar_rpc", {
      p_month_start: bounds.fromDate,
      p_month_end: bounds.toDate,
      p_now: nowDate.toISOString(),
    });
    this.throwOnError(error, "fetching sales calendar");

    const payload = data as {
      totalCompletedOrders: number;
      totalSalesPaise: number;
      days: SalesCalendarData["days"];
    };

    return {
      month: ym,
      monthLabel: formatIstMonthLabel(ym),
      fromDate: bounds.fromDate,
      toDate: bounds.toDate,
      totalCompletedOrders: payload.totalCompletedOrders ?? 0,
      totalSalesPaise: payload.totalSalesPaise ?? 0,
      days: payload.days ?? [],
    };
  }

  async searchOrderHistory(filters: OrderHistoryFilters = {}): Promise<OrderHistoryResult> {
    const statusFilter = filters.status ?? "all";
    if (
      statusFilter !== "all" &&
      statusFilter !== "pending" &&
      statusFilter !== "completed" &&
      statusFilter !== "cancelled"
    ) {
      throw new AppError(
        "Status filter must be 'all', 'pending', 'completed', or 'cancelled'.",
        400,
        "INVALID_STATUS"
      );
    }

    const fromDate = filters.fromDate?.trim() || "";
    const toDate = filters.toDate?.trim() || "";
    if (fromDate && !isValidIstDateString(fromDate)) {
      throw new AppError("Valid From date (YYYY-MM-DD) is required.", 400, "INVALID_DATE");
    }
    if (toDate && !isValidIstDateString(toDate)) {
      throw new AppError("Valid To date (YYYY-MM-DD) is required.", 400, "INVALID_DATE");
    }
    if (fromDate && toDate && fromDate > toDate) {
      throw new AppError("From date cannot be later than To date.", 400, "INVALID_DATE_RANGE");
    }

    const { data, error } = await this.client.rpc("search_order_history_rpc", {
      p_order_number: filters.orderNumber?.trim() || null,
      p_status: statusFilter,
      p_from_date: fromDate || null,
      p_to_date: toDate || null,
      p_page: Math.max(1, Math.trunc(filters.page ?? 1)),
      p_page_size: Math.max(1, Math.min(5000, Math.trunc(filters.pageSize ?? 25))),
    });
    this.throwOnError(error, "searching order history");
    return data as OrderHistoryResult;
  }

  private async fetchCreditCustomerMap(): Promise<CreditCustomerRecord[]> {
    const [{ data: customers, error: cErr }, { data: creditOrders, error: oErr }, { data: payments, error: pErr }] =
      await Promise.all([
        this.client.from("credit_customers").select("*").order("name", { ascending: true }),
        this.client
          .from("orders")
          .select("credit_customer_id, total_paise, completed_at")
          .eq("status", "completed")
          .eq("payment_method", "credit")
          .not("credit_customer_id", "is", null),
        this.client.from("credit_payments").select("customer_id, amount_paise, paid_at"),
      ]);
    this.throwOnError(cErr, "fetching credit customers");
    this.throwOnError(oErr, "fetching credit orders");
    this.throwOnError(pErr, "fetching credit payments");

    const orderAgg = new Map<string, { total: number; count: number; lastAt: string | null }>();
    for (const o of (creditOrders ?? []) as Array<{
      credit_customer_id: string;
      total_paise: number;
      completed_at: string | null;
    }>) {
      const prev = orderAgg.get(o.credit_customer_id) ?? { total: 0, count: 0, lastAt: null };
      prev.total += Number(o.total_paise ?? 0);
      prev.count += 1;
      if (o.completed_at && (!prev.lastAt || o.completed_at > prev.lastAt)) {
        prev.lastAt = o.completed_at;
      }
      orderAgg.set(o.credit_customer_id, prev);
    }

    const payAgg = new Map<string, { total: number; lastAt: string | null }>();
    for (const p of (payments ?? []) as Array<{
      customer_id: string;
      amount_paise: number;
      paid_at: string | null;
    }>) {
      const prev = payAgg.get(p.customer_id) ?? { total: 0, lastAt: null };
      prev.total += Number(p.amount_paise ?? 0);
      if (p.paid_at && (!prev.lastAt || p.paid_at > prev.lastAt)) {
        prev.lastAt = p.paid_at;
      }
      payAgg.set(p.customer_id, prev);
    }

    return ((customers ?? []) as Array<{
      id: string;
      name: string;
      phone: string | null;
      created_at: string;
      updated_at: string;
    }>)
      .map((c) => {
        const o = orderAgg.get(c.id) ?? { total: 0, count: 0, lastAt: null };
        const p = payAgg.get(c.id) ?? { total: 0, lastAt: null };
        const lastActivityAt =
          o.lastAt && p.lastAt ? (o.lastAt > p.lastAt ? o.lastAt : p.lastAt) : o.lastAt ?? p.lastAt ?? c.updated_at;
        return {
          id: c.id,
          name: c.name,
          phone: c.phone ?? null,
          totalCreditPaise: o.total,
          totalPaidPaise: p.total,
          balancePaise: Math.max(0, o.total - p.total),
          creditOrderCount: o.count,
          lastActivityAt,
          createdAt: c.created_at,
          updatedAt: c.updated_at,
        };
      })
      .sort((a, b) => b.balancePaise - a.balancePaise || a.name.localeCompare(b.name));
  }

  async listCreditCustomers(search?: string): Promise<{
    customers: CreditCustomerRecord[];
    summary: CreditOverviewSummary;
  }> {
    const allCustomers = await this.fetchCreditCustomerMap();
    const q = search?.trim().toLowerCase() ?? "";
    const customers = q
      ? allCustomers.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            (c.phone ? c.phone.toLowerCase().includes(q) : false)
        )
      : allCustomers;

    const todayIst = getIstDateString(new Date());
    const bounds = istRangeToUtcBounds(todayIst, todayIst);
    const { data: todayPays, error: tpErr } = await this.client
      .from("credit_payments")
      .select("amount_paise")
      .gte("paid_at", bounds.startIso)
      .lt("paid_at", bounds.endExclusiveIso);
    this.throwOnError(tpErr, "fetching today's credit collections");

    const collectedTodayPaise = ((todayPays ?? []) as Array<{ amount_paise: number }>).reduce(
      (sum, row) => sum + Number(row.amount_paise ?? 0),
      0
    );

    return {
      customers,
      summary: {
        totalOutstandingPaise: allCustomers.reduce((sum, c) => sum + c.balancePaise, 0),
        customersWithBalanceCount: allCustomers.filter((c) => c.balancePaise > 0).length,
        totalCustomersCount: allCustomers.length,
        collectedTodayPaise,
      },
    };
  }

  async getCreditCustomerDetail(customerId: string): Promise<CreditCustomerDetail> {
    const allCustomers = await this.fetchCreditCustomerMap();
    const customer = allCustomers.find((c) => c.id === customerId);
    if (!customer) {
      throw new AppError("Credit person not found.", 404, "NOT_FOUND");
    }

    const [{ data: orderRows, error: oErr }, { data: paymentRows, error: pErr }] = await Promise.all([
      this.client
        .from("orders")
        .select("*, order_items(*)")
        .eq("status", "completed")
        .eq("payment_method", "credit")
        .eq("credit_customer_id", customerId)
        .order("completed_at", { ascending: false }),
      this.client
        .from("credit_payments")
        .select("*")
        .eq("customer_id", customerId)
        .order("paid_at", { ascending: false }),
    ]);
    this.throwOnError(oErr, "fetching credit customer orders");
    this.throwOnError(pErr, "fetching credit customer payments");

    return {
      customer,
      orders: (orderRows ?? []).map((r) => this.mapPgOrderRow(r as Parameters<typeof this.mapPgOrderRow>[0])),
      payments: ((paymentRows ?? []) as Array<{
        id: string;
        customer_id: string;
        amount_paise: number;
        payment_method: "cash" | "phonepe";
        note: string | null;
        paid_at: string;
        created_at: string;
      }>).map((p) => ({
        id: p.id,
        customerId: p.customer_id,
        amountPaise: p.amount_paise,
        paymentMethod: p.payment_method,
        note: p.note ?? null,
        paidAt: p.paid_at,
        createdAt: p.created_at,
      })),
    };
  }

  async createCreditCustomer(input: {
    name: string;
    phone?: string;
  }): Promise<CreditCustomerRecord> {
    const cleanedName = input.name.trim().replace(/\s+/g, " ");
    if (!cleanedName) {
      throw new AppError("Person name is required.", 400, "VALIDATION_ERROR");
    }
    const normalizedName = cleanedName.toLowerCase();
    const cleanedPhone = input.phone?.trim() || null;

    const { data, error } = await this.client
      .from("credit_customers")
      .insert({
        name: cleanedName,
        normalized_name: normalizedName,
        phone: cleanedPhone,
      })
      .select("*")
      .single();
    if (error?.code === "23505") {
      throw new AppError(`A person named "${cleanedName}" already exists.`, 409, "DUPLICATE_CREDIT_CUSTOMER");
    }
    this.throwOnError(error, "creating credit customer");
    const row = data as {
      id: string;
      name: string;
      phone: string | null;
      created_at: string;
      updated_at: string;
    };
    return {
      id: row.id,
      name: row.name,
      phone: row.phone ?? null,
      totalCreditPaise: 0,
      totalPaidPaise: 0,
      balancePaise: 0,
      creditOrderCount: 0,
      lastActivityAt: row.updated_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async recordCreditPayment(input: {
    customerId: string;
    amountPaise: number;
    paymentMethod: "cash" | "phonepe";
    note?: string;
    idempotencyKey: string;
  }): Promise<{ replayed: boolean; payment: CreditPaymentRecord; customer: CreditCustomerRecord }> {
    const amountPaise = Math.trunc(input.amountPaise);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      throw new AppError("Payment amount must be greater than ₹0.", 400, "INVALID_AMOUNT");
    }
    if (input.paymentMethod !== "cash" && input.paymentMethod !== "phonepe") {
      throw new AppError("Payment method must be Cash or PhonePe.", 400, "INVALID_PAYMENT_METHOD");
    }

    const { data: existing } = await this.client
      .from("credit_payments")
      .select("*")
      .eq("idempotency_key", input.idempotencyKey)
      .maybeSingle();

    if (existing) {
      const e = existing as {
        id: string;
        customer_id: string;
        amount_paise: number;
        payment_method: "cash" | "phonepe";
        note: string | null;
        paid_at: string;
        created_at: string;
      };
      const detail = await this.getCreditCustomerDetail(e.customer_id);
      return {
        replayed: true,
        payment: {
          id: e.id,
          customerId: e.customer_id,
          amountPaise: e.amount_paise,
          paymentMethod: e.payment_method,
          note: e.note ?? null,
          paidAt: e.paid_at,
          createdAt: e.created_at,
        },
        customer: detail.customer,
      };
    }

    const currentDetail = await this.getCreditCustomerDetail(input.customerId);
    if (currentDetail.customer.balancePaise <= 0) {
      throw new AppError(
        `${currentDetail.customer.name} has no pending credit balance.`,
        409,
        "NO_PENDING_BALANCE"
      );
    }
    if (amountPaise > currentDetail.customer.balancePaise) {
      throw new AppError(
        `Payment exceeds ${currentDetail.customer.name}'s pending balance of ₹${(currentDetail.customer.balancePaise / 100).toFixed(2)}.`,
        400,
        "PAYMENT_EXCEEDS_BALANCE"
      );
    }

    const nowIso = new Date().toISOString();
    const { data: inserted, error: insErr } = await this.client
      .from("credit_payments")
      .insert({
        customer_id: input.customerId,
        amount_paise: amountPaise,
        payment_method: input.paymentMethod,
        note: input.note?.trim() || null,
        paid_at: nowIso,
        idempotency_key: input.idempotencyKey,
      })
      .select("*")
      .single();
    this.throwOnError(insErr, "recording credit payment");

    await this.client
      .from("credit_customers")
      .update({ updated_at: nowIso })
      .eq("id", input.customerId);

    const p = inserted as {
      id: string;
      customer_id: string;
      amount_paise: number;
      payment_method: "cash" | "phonepe";
      note: string | null;
      paid_at: string;
      created_at: string;
    };
    const updatedDetail = await this.getCreditCustomerDetail(input.customerId);
    return {
      replayed: false,
      payment: {
        id: p.id,
        customerId: p.customer_id,
        amountPaise: p.amount_paise,
        paymentMethod: p.payment_method,
        note: p.note ?? null,
        paidAt: p.paid_at,
        createdAt: p.created_at,
      },
      customer: updatedDetail.customer,
    };
  }
}
