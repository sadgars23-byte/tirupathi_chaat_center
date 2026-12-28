import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  cleanMenuItemName,
  INITIAL_MENU_SEED,
  MENU_CATEGORIES,
  normalizeMenuItemName,
  type MenuCategorySlug,
} from "@/config/initial-menu";
import type { ServerConfig } from "@/lib/env";
import { AppError, isAppError } from "@/lib/errors";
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
  FrequentlyOrderedItemSummary,
  MenuItemRecord,
  MenuSummaryCounts,
  OperationalSettingsRecord,
  OrderCancellationType,
  OrderHistoryFilters,
  OrderHistoryResult,
  OrderHistoryStatusCounts,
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
  SalesCalendarDay,
  SalesReportData,
  SalesReportDailyBreakdown,
  SalesReportItemBreakdown,
  SalesReportQuery,
  ShopAuthConfigRecord,
  StaffSessionRecord,
  StockMovementFilters,
  StockMovementRecord,
  StockMovementType,
  StockMutationResult,
  TopSellingItemSummary,
  UpdateMenuItemInput,
  UpdateOperationalSettingsInput,
} from "@/lib/db/types";
import {
  addIstDays,
  enumerateIstDates,
  formatIstMonthLabel,
  getIstDateString,
  getIstDayStartIso,
  getIstMonthBounds,
  getNextIstMidnightIso,
  isValidIstDateString,
  isValidIstMonthString,
  istRangeToUtcBounds,
} from "@/lib/date/ist";
import { computeSalesComparison, resolveSalesReportPeriod } from "@/lib/reports/periods";
import { calculateOrderBill, PARCEL_CHARGE_PER_CHAAT_PAISE } from "@/lib/validation/orders";

interface RawAuthConfigRow {
  id: number;
  pin_hash: string;
  pin_updated_at: string;
  failed_attempts: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
}

interface RawSessionRow {
  id: string;
  token_hash: string;
  device_label: string;
  is_active: number;
  last_activity_at: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

interface RawSettingsRow {
  id: number;
  inactivity_timeout_minutes: number;
  sound_alerts_enabled: number;
  compact_cards_enabled: number;
  default_chaat_price_paise: number;
  default_cool_drink_price_paise: number;
  shop_address?: string;
  shop_logo_data_url?: string | null;
  contact_phone_1?: string;
  contact_phone_2?: string;
  updated_at: string;
}

interface RawMenuItemRow {
  id: string;
  name: string;
  normalized_name: string;
  category: MenuCategorySlug;
  price_paise: number;
  price_source: PriceSource;
  is_active: number;
  is_favorite?: number;
  created_at: string;
  updated_at: string;
}

interface RawStockJoinRow {
  menu_item_id: string;
  name: string;
  price_paise: number;
  is_active: number;
  quantity_available: number;
  quantity_reserved: number;
  quantity_sold: number;
  updated_at: string;
}

interface RawStockMovementRow {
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
}

export class SqliteRepository implements DbRepository {
  private readonly db: DatabaseSync;
  private readonly config: ServerConfig;

  constructor(config: ServerConfig, customDbPath?: string) {
    this.config = config;
    const targetPath = customDbPath ?? config.sqlitePath;
    if (targetPath !== ":memory:") {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    this.db = new DatabaseSync(targetPath);
    this.initializeSchemaAndSeed();
  }

  public close(): void {
    this.db.close();
  }

  public getRawConnectionForTests(): DatabaseSync {
    return this.db;
  }

  private initializeSchemaAndSeed(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS seed_history (
        seed_key TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shop_auth_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pin_hash TEXT NOT NULL,
        pin_updated_at TEXT NOT NULL,
        failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
        locked_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS staff_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        device_label TEXT NOT NULL DEFAULT 'Counter Browser',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        last_activity_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS staff_sessions_active_expires_idx
        ON staff_sessions (is_active, expires_at);

      CREATE TABLE IF NOT EXISTS operational_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        inactivity_timeout_minutes INTEGER NOT NULL DEFAULT 30 CHECK (inactivity_timeout_minutes BETWEEN 5 AND 120),
        sound_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_alerts_enabled IN (0, 1)),
        compact_cards_enabled INTEGER NOT NULL DEFAULT 0 CHECK (compact_cards_enabled IN (0, 1)),
        default_chaat_price_paise INTEGER NOT NULL DEFAULT 5000 CHECK (default_chaat_price_paise > 0 AND default_chaat_price_paise <= 1000000),
        default_cool_drink_price_paise INTEGER NOT NULL DEFAULT 2000 CHECK (default_cool_drink_price_paise > 0 AND default_cool_drink_price_paise <= 1000000),
        shop_address TEXT NOT NULL DEFAULT '',
        shop_logo_data_url TEXT,
        contact_phone_1 TEXT NOT NULL DEFAULT '',
        contact_phone_2 TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS menu_categories (
        slug TEXT PRIMARY KEY CHECK (slug IN ('chaat_center', 'cool_drinks')),
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL,
        sort_order INTEGER NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS controlled_price_catalog (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL REFERENCES menu_categories(slug) ON UPDATE RESTRICT ON DELETE RESTRICT,
        normalized_name TEXT NOT NULL CHECK (length(normalized_name) >= 2),
        display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 80),
        price_paise INTEGER NOT NULL CHECK (price_paise > 0 AND price_paise <= 1000000),
        created_at TEXT NOT NULL,
        UNIQUE (category, normalized_name)
      );

      CREATE TABLE IF NOT EXISTS menu_items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
        normalized_name TEXT NOT NULL CHECK (length(normalized_name) >= 2),
        category TEXT NOT NULL REFERENCES menu_categories(slug) ON UPDATE RESTRICT ON DELETE RESTRICT,
        price_paise INTEGER NOT NULL CHECK (price_paise > 0 AND price_paise <= 1000000),
        price_source TEXT NOT NULL DEFAULT 'catalog' CHECK (price_source IN ('catalog', 'controlled_default', 'dev_setup')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (category, normalized_name)
      );

      CREATE INDEX IF NOT EXISTS menu_items_category_active_name_idx
        ON menu_items (category, is_active, name);

      CREATE TABLE IF NOT EXISTS stock_items (
        id TEXT PRIMARY KEY,
        menu_item_id TEXT NOT NULL UNIQUE REFERENCES menu_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        quantity_available INTEGER NOT NULL DEFAULT 0 CHECK (quantity_available >= 0),
        quantity_reserved INTEGER NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0),
        quantity_sold INTEGER NOT NULL DEFAULT 0 CHECK (quantity_sold >= 0),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stock_movements (
        id TEXT PRIMARY KEY,
        menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        item_name_snapshot TEXT NOT NULL,
        movement_type TEXT NOT NULL CHECK (
          movement_type IN (
            'initial_stock',
            'received_stock',
            'stock_correction',
            'order_reserved',
            'order_released',
            'order_sold',
            'order_restored'
          )
        ),
        quantity_changed INTEGER NOT NULL,
        previous_available INTEGER NOT NULL CHECK (previous_available >= 0),
        new_available INTEGER NOT NULL CHECK (new_available >= 0),
        previous_reserved INTEGER NOT NULL DEFAULT 0 CHECK (previous_reserved >= 0),
        new_reserved INTEGER NOT NULL DEFAULT 0 CHECK (new_reserved >= 0),
        previous_sold INTEGER NOT NULL DEFAULT 0 CHECK (previous_sold >= 0),
        new_sold INTEGER NOT NULL DEFAULT 0 CHECK (new_sold >= 0),
        related_order_number TEXT,
        note TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS stock_movements_item_created_idx
        ON stock_movements (menu_item_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS stock_movements_type_created_idx
        ON stock_movements (movement_type, created_at DESC);

      CREATE INDEX IF NOT EXISTS stock_movements_created_idx
        ON stock_movements (created_at DESC);

      CREATE INDEX IF NOT EXISTS stock_movements_order_number_idx
        ON stock_movements (related_order_number);

      CREATE TABLE IF NOT EXISTS order_stock_reservations (
        order_number TEXT NOT NULL,
        menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        status TEXT NOT NULL CHECK (status IN ('reserved', 'released', 'sold')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (order_number, menu_item_id)
      );

      CREATE INDEX IF NOT EXISTS order_stock_reservations_item_idx
        ON order_stock_reservations (menu_item_id);

      CREATE INDEX IF NOT EXISTS order_stock_reservations_status_idx
        ON order_stock_reservations (status, updated_at);

      CREATE TABLE IF NOT EXISTS stock_operation_receipts (
        idempotency_key TEXT PRIMARY KEY,
        operation_type TEXT NOT NULL,
        related_order_number TEXT,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_order_sequences (
        business_date TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credit_customers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL UNIQUE,
        phone TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credit_payments (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES credit_customers(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
        payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'phonepe')),
        note TEXT,
        paid_at TEXT NOT NULL,
        idempotency_key TEXT UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS credit_payments_customer_paid_idx
        ON credit_payments (customer_id, paid_at DESC);

      CREATE INDEX IF NOT EXISTS credit_payments_paid_at_idx
        ON credit_payments (paid_at DESC);

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        active_queue_id INTEGER,
        status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'cancelled')),
        order_type TEXT NOT NULL CHECK (order_type IN ('dine_in', 'parcel', 'mixed')),
        payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'phonepe', 'credit')),
        credit_customer_id TEXT REFERENCES credit_customers(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        credit_customer_name TEXT,
        subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
        parcel_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK (parcel_charge_paise >= 0),
        total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
        notes TEXT,
        cancellation_type TEXT CHECK (cancellation_type IN ('manual', 'automatic')),
        cancellation_reason TEXT,
        idempotency_key TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        cancelled_at TEXT,
        reopened_at TEXT,
        pending_deadline_at TEXT
      );

      CREATE INDEX IF NOT EXISTS orders_status_created_at_idx
        ON orders (status, created_at DESC);

      CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
        item_name_snapshot TEXT NOT NULL,
        category_snapshot TEXT NOT NULL CHECK (category_snapshot IN ('chaat_center', 'cool_drinks')),
        unit_price_paise_snapshot INTEGER NOT NULL CHECK (unit_price_paise_snapshot > 0),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'parcel')),
        parcel_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK (parcel_charge_paise >= 0),
        line_total_paise INTEGER NOT NULL CHECK (line_total_paise > 0),
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS order_items_order_id_idx
        ON order_items (order_id);

      CREATE INDEX IF NOT EXISTS order_items_menu_item_id_idx
        ON order_items (menu_item_id);
    `);

    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO operational_settings (
          id, inactivity_timeout_minutes, sound_alerts_enabled, compact_cards_enabled,
          default_chaat_price_paise, default_cool_drink_price_paise, updated_at
        ) VALUES (1, 30, 1, 0, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING`
      )
      .run(this.config.defaultChaatPricePaise, this.config.defaultCoolDrinkPricePaise, now);

    const upsertCat = this.db.prepare(`
      INSERT INTO menu_categories (slug, name, description, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        sort_order = excluded.sort_order
    `);
    for (const cat of MENU_CATEGORIES) {
      upsertCat.run(cat.slug, cat.name, cat.description, cat.sortOrder, now);
    }

    const upsertCatalog = this.db.prepare(`
      INSERT INTO controlled_price_catalog (id, category, normalized_name, display_name, price_paise, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(category, normalized_name) DO UPDATE SET
        display_name = excluded.display_name,
        price_paise = excluded.price_paise
    `);
    for (const entry of INITIAL_MENU_SEED) {
      upsertCatalog.run(
        crypto.randomUUID(),
        entry.category,
        normalizeMenuItemName(entry.name),
        cleanMenuItemName(entry.name),
        entry.priceInr * 100,
        now
      );
    }

    const seedDone = this.db
      .prepare(`SELECT seed_key FROM seed_history WHERE seed_key = 'initial_menu_v1'`)
      .get() as { seed_key: string } | undefined;

    if (!seedDone) {
      this.db.exec("BEGIN");
      try {
        const insertItem = this.db.prepare(`
          INSERT INTO menu_items (
            id, name, normalized_name, category, price_paise, price_source, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'catalog', 1, ?, ?)
          ON CONFLICT(category, normalized_name) DO NOTHING
        `);
        for (const entry of INITIAL_MENU_SEED) {
          insertItem.run(
            crypto.randomUUID(),
            cleanMenuItemName(entry.name),
            normalizeMenuItemName(entry.name),
            entry.category,
            entry.priceInr * 100,
            now,
            now
          );
        }
        this.db
          .prepare(`INSERT INTO seed_history (seed_key, applied_at) VALUES ('initial_menu_v1', ?)`)
          .run(now);
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    }

    // Upgrade existing Phase 2 stock_items columns safely if needed
    const stockCols = this.db.prepare("PRAGMA table_info(stock_items)").all() as Array<{ name: string }>;
    const colNames = new Set(stockCols.map((c) => c.name));
    if (!colNames.has("quantity_reserved")) {
      this.db.exec("ALTER TABLE stock_items ADD COLUMN quantity_reserved INTEGER NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0)");
    }
    if (!colNames.has("quantity_sold")) {
      this.db.exec("ALTER TABLE stock_items ADD COLUMN quantity_sold INTEGER NOT NULL DEFAULT 0 CHECK (quantity_sold >= 0)");
    }

    // Initialize stock_items and initial_stock history for all Cool Drinks only
    const coolDrinks = this.db
      .prepare("SELECT id, name FROM menu_items WHERE category = 'cool_drinks'")
      .all() as Array<{ id: string; name: string }>;

    for (const drink of coolDrinks) {
      this.ensureCoolDrinkStockInitialized(drink.id, drink.name, now);
    }

    // Upgrade existing Phase 1-3 tables for Phase 4 (is_favorite, mixed order types, pending status)
    const menuCols = this.db.prepare("PRAGMA table_info(menu_items)").all() as Array<{ name: string }>;
    if (!menuCols.some((c) => c.name === "is_favorite")) {
      this.db.exec("ALTER TABLE menu_items ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1))");
    }

    const orderItemCols = this.db.prepare("PRAGMA table_info(order_items)").all() as Array<{ name: string }>;
    const oiNames = new Set(orderItemCols.map((c) => c.name));
    if (!oiNames.has("order_type")) {
      this.db.exec("ALTER TABLE order_items ADD COLUMN order_type TEXT NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'parcel'))");
    }
    if (!oiNames.has("parcel_charge_paise")) {
      this.db.exec("ALTER TABLE order_items ADD COLUMN parcel_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK (parcel_charge_paise >= 0)");
    }

    const ordersMeta = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
      .get() as { sql: string } | undefined;
    if (ordersMeta && (!ordersMeta.sql.includes("'pending'") || !ordersMeta.sql.includes("'mixed'"))) {
      this.db.exec("PRAGMA foreign_keys = OFF");
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE orders_v4 (
          id TEXT PRIMARY KEY,
          order_number TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'cancelled')),
          order_type TEXT NOT NULL CHECK (order_type IN ('dine_in', 'parcel', 'mixed')),
          payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'phonepe')),
          subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
          parcel_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK (parcel_charge_paise >= 0),
          total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
          notes TEXT,
          cancellation_reason TEXT,
          idempotency_key TEXT UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          cancelled_at TEXT
        );
        INSERT INTO orders_v4 (
          id, order_number, status, order_type, subtotal_paise, parcel_charge_paise,
          total_paise, notes, cancellation_reason, created_at, updated_at, completed_at, cancelled_at
        )
        SELECT
          id, order_number, status, order_type, subtotal_paise, parcel_charge_paise,
          total_paise, notes, cancellation_reason, created_at, updated_at, completed_at, cancelled_at
        FROM orders;
        DROP TABLE orders;
        ALTER TABLE orders_v4 RENAME TO orders;
        CREATE INDEX IF NOT EXISTS orders_status_created_at_idx ON orders (status, created_at DESC);
        COMMIT;
      `);
      this.db.exec("PRAGMA foreign_keys = ON");
    }

    // Upgrade existing Phase 4 orders table for Phase 5 columns
    const orderCols = this.db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>;
    const orderColSet = new Set(orderCols.map((c) => c.name));
    if (!orderColSet.has("cancellation_type")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN cancellation_type TEXT CHECK (cancellation_type IN ('manual', 'automatic'))");
    }
    if (!orderColSet.has("reopened_at")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN reopened_at TEXT");
    }
    if (!orderColSet.has("pending_deadline_at")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN pending_deadline_at TEXT");
    }
    if (!orderColSet.has("active_queue_id")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN active_queue_id INTEGER");
    }
    if (!orderColSet.has("credit_customer_id")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN credit_customer_id TEXT REFERENCES credit_customers(id) ON UPDATE RESTRICT ON DELETE RESTRICT");
    }
    if (!orderColSet.has("credit_customer_name")) {
      this.db.exec("ALTER TABLE orders ADD COLUMN credit_customer_name TEXT");
    }

    // Upgrade existing orders CHECK constraint to allow 'credit' payment method
    const currentOrdersMeta = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
      .get() as { sql: string } | undefined;
    if (currentOrdersMeta && !currentOrdersMeta.sql.includes("'credit'")) {
      this.db.exec("PRAGMA foreign_keys = OFF");
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE orders_v_credit (
          id TEXT PRIMARY KEY,
          order_number TEXT NOT NULL UNIQUE,
          active_queue_id INTEGER,
          status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'cancelled')),
          order_type TEXT NOT NULL CHECK (order_type IN ('dine_in', 'parcel', 'mixed')),
          payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'phonepe', 'credit')),
          credit_customer_id TEXT REFERENCES credit_customers(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
          credit_customer_name TEXT,
          subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
          parcel_charge_paise INTEGER NOT NULL DEFAULT 0 CHECK (parcel_charge_paise >= 0),
          total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
          notes TEXT,
          cancellation_type TEXT CHECK (cancellation_type IN ('manual', 'automatic')),
          cancellation_reason TEXT,
          idempotency_key TEXT UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          cancelled_at TEXT,
          reopened_at TEXT,
          pending_deadline_at TEXT
        );
        INSERT INTO orders_v_credit (
          id, order_number, active_queue_id, status, order_type, payment_method,
          credit_customer_id, credit_customer_name, subtotal_paise, parcel_charge_paise,
          total_paise, notes, cancellation_type, cancellation_reason, idempotency_key,
          created_at, updated_at, completed_at, cancelled_at, reopened_at, pending_deadline_at
        )
        SELECT
          id, order_number, active_queue_id, status, order_type,
          COALESCE(payment_method, 'cash'),
          credit_customer_id, credit_customer_name, subtotal_paise, parcel_charge_paise,
          total_paise, notes, cancellation_type, cancellation_reason, idempotency_key,
          created_at, updated_at, completed_at, cancelled_at, reopened_at, pending_deadline_at
        FROM orders;
        DROP TABLE orders;
        ALTER TABLE orders_v_credit RENAME TO orders;
        CREATE INDEX IF NOT EXISTS orders_status_created_at_idx ON orders (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS orders_credit_customer_idx ON orders (credit_customer_id, completed_at DESC);
        COMMIT;
      `);
      this.db.exec("PRAGMA foreign_keys = ON");
    } else {
      this.db.exec("CREATE INDEX IF NOT EXISTS orders_credit_customer_idx ON orders (credit_customer_id, completed_at DESC)");
    }
    // Backfill active_queue_id for any existing pending/active orders that don't have one yet
    const missingQueueRows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE status IN ('pending', 'active') AND active_queue_id IS NULL
         ORDER BY created_at ASC, rowid ASC`
      )
      .all() as Array<{ id: string }>;
    if (missingQueueRows.length > 0) {
      let nextId =
        (
          this.db
            .prepare(
              `SELECT COALESCE(MAX(active_queue_id), 0) AS max_id
               FROM orders
               WHERE status IN ('pending', 'active')`
            )
            .get() as { max_id: number }
        ).max_id + 1;
      const backfillStmt = this.db.prepare("UPDATE orders SET active_queue_id = ? WHERE id = ?");
      for (const row of missingQueueRows) {
        backfillStmt.run(nextId, row.id);
        nextId += 1;
      }
    }

    // Upgrade operational_settings with shop branding and two phone numbers
    const settingsCols = this.db
      .prepare("PRAGMA table_info(operational_settings)")
      .all() as Array<{ name: string }>;
    const settingsColSet = new Set(settingsCols.map((c) => c.name));
    if (!settingsColSet.has("shop_address")) {
      this.db.exec("ALTER TABLE operational_settings ADD COLUMN shop_address TEXT NOT NULL DEFAULT ''");
    }
    if (!settingsColSet.has("shop_logo_data_url")) {
      this.db.exec("ALTER TABLE operational_settings ADD COLUMN shop_logo_data_url TEXT");
    }
    if (!settingsColSet.has("contact_phone_1")) {
      this.db.exec("ALTER TABLE operational_settings ADD COLUMN contact_phone_1 TEXT NOT NULL DEFAULT ''");
    }
    if (!settingsColSet.has("contact_phone_2")) {
      this.db.exec("ALTER TABLE operational_settings ADD COLUMN contact_phone_2 TEXT NOT NULL DEFAULT ''");
    }

    // Purge old (before today IST) non-credit completed orders and cancelled orders
    this.purgeOldCompletedAndCancelledOrders();
  }

  private purgeOldCompletedAndCancelledOrders(nowIso?: string): void {
    const refDate = nowIso ? new Date(nowIso) : new Date();
    const todayStartIso = getIstDayStartIso(refDate);
    this.db
      .prepare(
        `DELETE FROM order_items
         WHERE order_id IN (
           SELECT id FROM orders
           WHERE (status = 'cancelled' AND COALESCE(cancelled_at, updated_at) < ?)
              OR (status = 'completed' AND payment_method <> 'credit' AND COALESCE(completed_at, updated_at) < ?)
         )`
      )
      .run(todayStartIso, todayStartIso);
    this.db
      .prepare(
        `DELETE FROM orders
         WHERE (status = 'cancelled' AND COALESCE(cancelled_at, updated_at) < ?)
            OR (status = 'completed' AND payment_method <> 'credit' AND COALESCE(completed_at, updated_at) < ?)`
      )
      .run(todayStartIso, todayStartIso);
  }

  private ensureCoolDrinkStockInitialized(menuItemId: string, itemName: string, nowIso?: string): void {
    const now = nowIso ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO stock_items (id, menu_item_id, quantity_available, quantity_reserved, quantity_sold, updated_at)
         VALUES (?, ?, 0, 0, 0, ?)
         ON CONFLICT(menu_item_id) DO NOTHING`
      )
      .run(crypto.randomUUID(), menuItemId, now);

    const stockRow = this.db
      .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
      .get(menuItemId) as { quantity_available: number; quantity_reserved: number; quantity_sold: number };

    this.db
      .prepare(
        `INSERT INTO stock_movements (
          id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
          previous_available, new_available, previous_reserved, new_reserved,
          previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
        ) VALUES (?, ?, ?, 'initial_stock', ?, 0, ?, 0, ?, 0, ?, NULL, 'Initial stock ledger entry', ?, ?)
        ON CONFLICT(idempotency_key) DO NOTHING`
      )
      .run(
        crypto.randomUUID(),
        menuItemId,
        itemName,
        stockRow.quantity_available,
        stockRow.quantity_available,
        stockRow.quantity_reserved,
        stockRow.quantity_sold,
        `initial_stock:${menuItemId}`,
        now
      );
  }

  private withImmediateTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure if already rolled back
      }
      throw err;
    }
  }

  private mapAuthRow(row: RawAuthConfigRow): ShopAuthConfigRecord {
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

  private mapSessionRow(row: RawSessionRow): StaffSessionRecord {
    return {
      id: row.id,
      tokenHash: row.token_hash,
      deviceLabel: row.device_label,
      isActive: Boolean(row.is_active),
      lastActivityAt: row.last_activity_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  private mapSettingsRow(row: RawSettingsRow): OperationalSettingsRecord {
    return {
      id: row.id,
      inactivityTimeoutMinutes: row.inactivity_timeout_minutes,
      soundAlertsEnabled: Boolean(row.sound_alerts_enabled),
      compactCardsEnabled: Boolean(row.compact_cards_enabled),
      defaultChaatPricePaise: row.default_chaat_price_paise,
      defaultCoolDrinkPricePaise: row.default_cool_drink_price_paise,
      shopAddress: row.shop_address ?? "",
      shopLogoDataUrl: row.shop_logo_data_url ?? null,
      contactPhone1: row.contact_phone_1 ?? "",
      contactPhone2: row.contact_phone_2 ?? "",
      updatedAt: row.updated_at,
    };
  }

  private mapMenuItemRow(row: RawMenuItemRow): MenuItemRecord {
    return {
      id: row.id,
      name: row.name,
      normalizedName: row.normalized_name,
      category: row.category,
      pricePaise: row.price_paise,
      priceSource: row.price_source,
      isActive: Boolean(row.is_active),
      isFavorite: Boolean(row.is_favorite ?? 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getDatabaseStatus(): Promise<DatabaseStatusInfo> {
    this.db.prepare("SELECT 1 AS ok").get();
    return {
      mode: "local",
      engineLabel: "Local SQLite Dev Mode (.data/shop.sqlite)",
      realtimeMode: "Server-Sent Events (SSE)",
      supabaseConfigured: Boolean(this.config.supabaseUrl && this.config.supabaseServiceRoleKey),
      healthy: true,
    };
  }

  async getOrInitializeAuthConfig(initialPinHash: string): Promise<ShopAuthConfigRecord> {
    const existing = this.db
      .prepare("SELECT * FROM shop_auth_config WHERE id = 1")
      .get() as unknown as RawAuthConfigRow | undefined;

    if (existing) {
      return this.mapAuthRow(existing);
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO shop_auth_config (id, pin_hash, pin_updated_at, failed_attempts, locked_until, created_at, updated_at)
         VALUES (1, ?, ?, 0, NULL, ?, ?)
         ON CONFLICT(id) DO NOTHING`
      )
      .run(initialPinHash, now, now, now);

    const inserted = this.db
      .prepare("SELECT * FROM shop_auth_config WHERE id = 1")
      .get() as unknown as RawAuthConfigRow;

    return this.mapAuthRow(inserted);
  }

  async updateAuthFailureState(failedAttempts: number, lockedUntil: string | null): Promise<void> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE shop_auth_config
         SET failed_attempts = ?, locked_until = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(failedAttempts, lockedUntil, now);
  }

  async updatePinHash(newPinHash: string): Promise<ShopAuthConfigRecord> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE shop_auth_config
         SET pin_hash = ?, pin_updated_at = ?, failed_attempts = 0, locked_until = NULL, updated_at = ?
         WHERE id = 1`
      )
      .run(newPinHash, now, now);

    const row = this.db
      .prepare("SELECT * FROM shop_auth_config WHERE id = 1")
      .get() as unknown as RawAuthConfigRow;
    return this.mapAuthRow(row);
  }

  async createStaffSession(input: {
    tokenHash: string;
    deviceLabel: string;
    expiresAt: string;
  }): Promise<StaffSessionRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO staff_sessions (id, token_hash, device_label, is_active, last_activity_at, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, 1, ?, ?, NULL, ?)`
      )
      .run(id, input.tokenHash, input.deviceLabel, now, input.expiresAt, now);

    const row = this.db
      .prepare("SELECT * FROM staff_sessions WHERE id = ?")
      .get(id) as unknown as RawSessionRow;
    return this.mapSessionRow(row);
  }

  async getStaffSessionByTokenHash(tokenHash: string): Promise<StaffSessionRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM staff_sessions WHERE token_hash = ?")
      .get(tokenHash) as unknown as RawSessionRow | undefined;
    return row ? this.mapSessionRow(row) : null;
  }

  async touchStaffSession(sessionId: string, lastActivityAt: string, expiresAt: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE staff_sessions
         SET last_activity_at = ?, expires_at = ?
         WHERE id = ? AND is_active = 1`
      )
      .run(lastActivityAt, expiresAt, sessionId);
  }

  async revokeStaffSession(sessionId: string): Promise<void> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE staff_sessions
         SET is_active = 0, revoked_at = ?
         WHERE id = ?`
      )
      .run(now, sessionId);
  }

  async revokeOtherStaffSessions(keepSessionId: string): Promise<void> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE staff_sessions
         SET is_active = 0, revoked_at = ?
         WHERE id != ? AND is_active = 1`
      )
      .run(now, keepSessionId);
  }

  async countActiveStaffSessions(): Promise<number> {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM staff_sessions
         WHERE is_active = 1 AND revoked_at IS NULL AND expires_at > ?`
      )
      .get(now) as { cnt: number };
    return row.cnt;
  }

  async getOperationalSettings(): Promise<OperationalSettingsRecord> {
    const row = this.db
      .prepare("SELECT * FROM operational_settings WHERE id = 1")
      .get() as unknown as RawSettingsRow;
    return this.mapSettingsRow(row);
  }

  async updateOperationalSettings(input: UpdateOperationalSettingsInput): Promise<OperationalSettingsRecord> {
    const current = await this.getOperationalSettings();
    const now = new Date().toISOString();
    const sound = input.soundAlertsEnabled ?? current.soundAlertsEnabled;
    const compact = input.compactCardsEnabled ?? current.compactCardsEnabled;
    const shopAddress = input.shopAddress ?? current.shopAddress;
    const shopLogoDataUrl =
      input.shopLogoDataUrl !== undefined ? input.shopLogoDataUrl : current.shopLogoDataUrl;
    const contactPhone1 = input.contactPhone1 ?? current.contactPhone1;
    const contactPhone2 = input.contactPhone2 ?? current.contactPhone2;

    this.db
      .prepare(
        `UPDATE operational_settings
         SET sound_alerts_enabled = ?,
             compact_cards_enabled = ?,
             shop_address = ?,
             shop_logo_data_url = ?,
             contact_phone_1 = ?,
             contact_phone_2 = ?,
             updated_at = ?
         WHERE id = 1`
      )
      .run(
        sound ? 1 : 0,
        compact ? 1 : 0,
        shopAddress,
        shopLogoDataUrl,
        contactPhone1,
        contactPhone2,
        now
      );

    return this.getOperationalSettings();
  }

  async listMenuItems(filters?: {
    category?: MenuCategorySlug;
    status?: "active" | "inactive" | "all";
    search?: string;
    orderableOnly?: boolean;
  }): Promise<MenuItemRecord[]> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (filters?.category) {
      conditions.push("m.category = ?");
      params.push(filters.category);
    }

    if (filters?.orderableOnly || filters?.status === "active") {
      conditions.push("m.is_active = 1");
    } else if (filters?.status === "inactive") {
      conditions.push("m.is_active = 0");
    }

    if (filters?.orderableOnly) {
      conditions.push("(m.category = 'chaat_center' OR COALESCE(s.quantity_available, 0) > 0)");
    }

    if (filters?.search && filters.search.trim().length > 0) {
      conditions.push("m.normalized_name LIKE ?");
      params.push(`%${normalizeMenuItemName(filters.search)}%`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT m.*
         FROM menu_items m
         LEFT JOIN stock_items s ON s.menu_item_id = m.id
         ${whereClause}
         ORDER BY m.category ASC, m.name COLLATE NOCASE ASC`
      )
      .all(...params) as unknown as RawMenuItemRow[];

    return rows.map((row) => this.mapMenuItemRow(row));
  }

  async getMenuItemById(id: string): Promise<MenuItemRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM menu_items WHERE id = ?")
      .get(id) as unknown as RawMenuItemRow | undefined;
    return row ? this.mapMenuItemRow(row) : null;
  }

  async getMenuSummaryCounts(): Promise<MenuSummaryCounts> {
    const rows = this.db
      .prepare(
        `SELECT category, is_active, COUNT(*) AS cnt
         FROM menu_items
         GROUP BY category, is_active`
      )
      .all() as { category: MenuCategorySlug; is_active: number; cnt: number }[];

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

    for (const row of rows) {
      counts.totalItems += row.cnt;
      if (row.is_active === 1) counts.activeItems += row.cnt;
      else counts.inactiveItems += row.cnt;

      if (row.category === "chaat_center") {
        counts.chaatTotal += row.cnt;
        if (row.is_active === 1) counts.chaatActive += row.cnt;
        else counts.chaatInactive += row.cnt;
      } else if (row.category === "cool_drinks") {
        counts.coolDrinksTotal += row.cnt;
        if (row.is_active === 1) counts.coolDrinksActive += row.cnt;
        else counts.coolDrinksInactive += row.cnt;
      }
    }

    return counts;
  }

  async createMenuItem(input: CreateMenuItemInput): Promise<MenuItemRecord> {
    const cleanName = cleanMenuItemName(input.name);
    const normalizedName = normalizeMenuItemName(input.name);

    const existing = this.db
      .prepare("SELECT id, is_active FROM menu_items WHERE category = ? AND normalized_name = ?")
      .get(input.category, normalizedName) as { id: string; is_active: number } | undefined;

    if (existing) {
      const stateText = existing.is_active === 1 ? "already exists" : "already exists as an inactive item (you can reactivate it)";
      throw new AppError(`"${cleanName}" ${stateText} in this category.`, 409, "DUPLICATE_MENU_ITEM");
    }

    const catalogMatch = this.db
      .prepare("SELECT price_paise FROM controlled_price_catalog WHERE category = ? AND normalized_name = ?")
      .get(input.category, normalizedName) as { price_paise: number } | undefined;

    const settings = await this.getOperationalSettings();
    const hasCustomPrice =
      typeof input.pricePaise === "number" &&
      Number.isInteger(input.pricePaise) &&
      input.pricePaise > 0 &&
      input.pricePaise <= 1_000_000;
    const pricePaise = hasCustomPrice
      ? input.pricePaise!
      : (catalogMatch?.price_paise ??
        (input.category === "chaat_center"
          ? settings.defaultChaatPricePaise
          : settings.defaultCoolDrinkPricePaise));
    const priceSource: PriceSource = hasCustomPrice
      ? "dev_setup"
      : catalogMatch
        ? "catalog"
        : "controlled_default";

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO menu_items (
          id, name, normalized_name, category, price_paise, price_source, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, cleanName, normalizedName, input.category, pricePaise, priceSource, now, now);

    const created = await this.getMenuItemById(id);
    if (!created) {
      throw new AppError("Failed to retrieve newly created menu item.", 500, "DB_ERROR");
    }
    if (created.category === "cool_drinks") {
      this.ensureCoolDrinkStockInitialized(created.id, created.name, now);
    }
    return created;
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

    const collision = this.db
      .prepare("SELECT id FROM menu_items WHERE category = ? AND normalized_name = ? AND id != ?")
      .get(input.category, normalizedName, id) as { id: string } | undefined;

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

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE menu_items
         SET name = ?, normalized_name = ?, category = ?, price_paise = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(cleanName, normalizedName, input.category, nextPricePaise, now, id);

    const updated = await this.getMenuItemById(id);
    if (!updated) {
      throw new AppError("Menu item not found after update.", 404, "NOT_FOUND");
    }
    if (updated.category === "cool_drinks") {
      this.ensureCoolDrinkStockInitialized(updated.id, updated.name, now);
    }
    return updated;
  }

  async setMenuItemActiveStatus(id: string, isActive: boolean): Promise<MenuItemRecord> {
    const existing = await this.getMenuItemById(id);
    if (!existing) {
      throw new AppError("Menu item not found.", 404, "NOT_FOUND");
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE menu_items
         SET is_active = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(isActive ? 1 : 0, now, id);

    const updated = await this.getMenuItemById(id);
    if (!updated) {
      throw new AppError("Menu item not found after status update.", 404, "NOT_FOUND");
    }
    return updated;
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

  private mapStockRow(row: RawStockJoinRow): CoolDrinkStockRecord {
    return {
      menuItemId: row.menu_item_id,
      name: row.name,
      pricePaise: row.price_paise,
      isActive: Boolean(row.is_active),
      quantityAvailable: row.quantity_available,
      quantityReserved: row.quantity_reserved,
      quantitySold: row.quantity_sold,
      stockStatus: row.quantity_available > 0 ? "available" : "out_of_stock",
      updatedAt: row.updated_at,
    };
  }

  private mapMovementRow(row: RawStockMovementRow): StockMovementRecord {
    return {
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
    };
  }

  async listCoolDrinkStock(filters?: { search?: string }): Promise<CoolDrinkStockRecord[]> {
    const conditions = ["m.category = 'cool_drinks'"];
    const params: string[] = [];

    if (filters?.search && filters.search.trim().length > 0) {
      conditions.push("m.normalized_name LIKE ?");
      params.push(`%${normalizeMenuItemName(filters.search)}%`);
    }

    const rows = this.db
      .prepare(
        `SELECT
           m.id AS menu_item_id,
           m.name,
           m.price_paise,
           m.is_active,
           COALESCE(s.quantity_available, 0) AS quantity_available,
           COALESCE(s.quantity_reserved, 0) AS quantity_reserved,
           COALESCE(s.quantity_sold, 0) AS quantity_sold,
           COALESCE(s.updated_at, m.created_at) AS updated_at
         FROM menu_items m
         LEFT JOIN stock_items s ON s.menu_item_id = m.id
         WHERE ${conditions.join(" AND ")}
         ORDER BY m.name COLLATE NOCASE ASC`
      )
      .all(...params) as unknown as RawStockJoinRow[];

    return rows.map((row) => this.mapStockRow(row));
  }

  async getCoolDrinkStockByMenuItemId(menuItemId: string): Promise<CoolDrinkStockRecord | null> {
    const item = await this.getMenuItemById(menuItemId);
    if (!item) return null;
    if (item.category !== "cool_drinks") {
      throw new AppError("Stock tracking applies only to Cool Drinks.", 400, "NON_DRINK_ITEM");
    }

    const row = this.db
      .prepare(
        `SELECT
           m.id AS menu_item_id,
           m.name,
           m.price_paise,
           m.is_active,
           COALESCE(s.quantity_available, 0) AS quantity_available,
           COALESCE(s.quantity_reserved, 0) AS quantity_reserved,
           COALESCE(s.quantity_sold, 0) AS quantity_sold,
           COALESCE(s.updated_at, m.created_at) AS updated_at
         FROM menu_items m
         LEFT JOIN stock_items s ON s.menu_item_id = m.id
         WHERE m.id = ?`
      )
      .get(menuItemId) as unknown as RawStockJoinRow | undefined;

    return row ? this.mapStockRow(row) : null;
  }

  async receiveCoolDrinkStock(input: ReceiveStockInput): Promise<StockMutationResult> {
    if (!Number.isInteger(input.quantityAdded) || input.quantityAdded <= 0) {
      throw new AppError("Received quantity must be a positive whole number.", 400, "INVALID_QUANTITY");
    }

    const txResult = this.withImmediateTransaction(() => {
      const receipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (receipt) {
        const parsed = JSON.parse(receipt.result_json) as { movementId?: string };
        return { replayed: true, movementId: parsed.movementId };
      }

      const item = this.db
        .prepare("SELECT id, name, category FROM menu_items WHERE id = ?")
        .get(input.menuItemId) as { id: string; name: string; category: MenuCategorySlug } | undefined;

      if (!item) {
        throw new AppError("Menu item not found.", 404, "NOT_FOUND");
      }
      if (item.category !== "cool_drinks") {
        throw new AppError("Stock tracking applies only to Cool Drinks.", 400, "NON_DRINK_ITEM");
      }

      const now = new Date().toISOString();
      this.ensureCoolDrinkStockInitialized(item.id, item.name, now);

      const stock = this.db
        .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
        .get(item.id) as { quantity_available: number; quantity_reserved: number; quantity_sold: number };

      const newAvail = stock.quantity_available + input.quantityAdded;
      this.db
        .prepare("UPDATE stock_items SET quantity_available = ?, updated_at = ? WHERE menu_item_id = ?")
        .run(newAvail, now, item.id);

      const movementId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO stock_movements (
            id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
            previous_available, new_available, previous_reserved, new_reserved,
            previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
          ) VALUES (?, ?, ?, 'received_stock', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
        )
        .run(
          movementId,
          item.id,
          item.name,
          input.quantityAdded,
          stock.quantity_available,
          newAvail,
          stock.quantity_reserved,
          stock.quantity_reserved,
          stock.quantity_sold,
          stock.quantity_sold,
          input.note ?? null,
          input.idempotencyKey,
          now
        );

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'received_stock', NULL, ?, ?)`
        )
        .run(input.idempotencyKey, JSON.stringify({ movementId }), now);

      return { replayed: false, movementId };
    });

    const updatedStock = await this.getCoolDrinkStockByMenuItemId(input.menuItemId);
    if (!updatedStock) {
      throw new AppError("Stock item not found after update.", 404, "NOT_FOUND");
    }

    return {
      replayed: txResult.replayed,
      stock: updatedStock,
      movementId: txResult.movementId,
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

    const txResult = this.withImmediateTransaction(() => {
      const receipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (receipt) {
        const parsed = JSON.parse(receipt.result_json) as { movementId?: string; difference?: number };
        return { replayed: true, movementId: parsed.movementId, difference: parsed.difference };
      }

      const item = this.db
        .prepare("SELECT id, name, category FROM menu_items WHERE id = ?")
        .get(input.menuItemId) as { id: string; name: string; category: MenuCategorySlug } | undefined;

      if (!item) {
        throw new AppError("Menu item not found.", 404, "NOT_FOUND");
      }
      if (item.category !== "cool_drinks") {
        throw new AppError("Stock tracking applies only to Cool Drinks.", 400, "NON_DRINK_ITEM");
      }

      const now = new Date().toISOString();
      this.ensureCoolDrinkStockInitialized(item.id, item.name, now);

      const stock = this.db
        .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
        .get(item.id) as { quantity_available: number; quantity_reserved: number; quantity_sold: number };

      const diff = input.correctedAvailableQuantity - stock.quantity_available;
      if (diff === 0) {
        throw new AppError(
          "Corrected available quantity is identical to the current available quantity.",
          400,
          "NO_STOCK_CHANGE"
        );
      }

      // Preserves quantity_reserved and quantity_sold untouched
      this.db
        .prepare("UPDATE stock_items SET quantity_available = ?, updated_at = ? WHERE menu_item_id = ?")
        .run(input.correctedAvailableQuantity, now, item.id);

      const movementId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO stock_movements (
            id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
            previous_available, new_available, previous_reserved, new_reserved,
            previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
          ) VALUES (?, ?, ?, 'stock_correction', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
        )
        .run(
          movementId,
          item.id,
          item.name,
          diff,
          stock.quantity_available,
          input.correctedAvailableQuantity,
          stock.quantity_reserved,
          stock.quantity_reserved,
          stock.quantity_sold,
          stock.quantity_sold,
          input.note ?? null,
          input.idempotencyKey,
          now
        );

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'stock_correction', NULL, ?, ?)`
        )
        .run(input.idempotencyKey, JSON.stringify({ movementId, difference: diff }), now);

      return { replayed: false, movementId, difference: diff };
    });

    const updatedStock = await this.getCoolDrinkStockByMenuItemId(input.menuItemId);
    if (!updatedStock) {
      throw new AppError("Stock item not found after correction.", 404, "NOT_FOUND");
    }

    return {
      replayed: txResult.replayed,
      stock: updatedStock,
      movementId: txResult.movementId,
      difference: txResult.difference,
    };
  }

  async listStockMovements(filters?: StockMovementFilters): Promise<StockMovementRecord[]> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (filters?.menuItemId) {
      conditions.push("menu_item_id = ?");
      params.push(filters.menuItemId);
    }
    if (filters?.movementType) {
      conditions.push("movement_type = ?");
      params.push(filters.movementType);
    }
    if (filters?.fromDate) {
      conditions.push("created_at >= ?");
      params.push(filters.fromDate);
    }
    if (filters?.toDate) {
      conditions.push("created_at <= ?");
      params.push(filters.toDate);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters?.limit ?? 200, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(
        `SELECT *
         FROM stock_movements
         ${whereClause}
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(...params) as unknown as RawStockMovementRow[];

    return rows.map((row) => this.mapMovementRow(row));
  }

  async reserveStockForOrder(input: {
    orderNumber: string;
    items: OrderStockLineInput[];
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    if (!input.orderNumber.trim()) {
      throw new AppError("Order number is required.", 400, "INVALID_ORDER");
    }

    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        const parsed = JSON.parse(existingReceipt.result_json) as OrderStockTransitionResult;
        return { ...parsed, replayed: true };
      }

      const aggregatedDrinks = new Map<string, { name: string; quantity: number }>();

      for (const line of input.items) {
        if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
          throw new AppError("Order item quantity must be a positive whole number.", 400, "INVALID_QUANTITY");
        }

        const item = this.db
          .prepare("SELECT id, name, category, is_active FROM menu_items WHERE id = ?")
          .get(line.menuItemId) as
          | { id: string; name: string; category: MenuCategorySlug; is_active: number }
          | undefined;

        if (!item) {
          throw new AppError("Menu item not found.", 404, "NOT_FOUND");
        }
        if (item.is_active !== 1) {
          throw new AppError(
            `Cannot add "${item.name}" to an order because it is deactivated.`,
            422,
            "ITEM_INACTIVE"
          );
        }

        // Chaat items never affect stock
        if (item.category === "cool_drinks") {
          const prevQty = aggregatedDrinks.get(item.id)?.quantity ?? 0;
          aggregatedDrinks.set(item.id, { name: item.name, quantity: prevQty + line.quantity });
        }
      }

      const now = new Date().toISOString();
      const sortedEntries = Array.from(aggregatedDrinks.entries()).sort(([a], [b]) => a.localeCompare(b));

      for (const [menuItemId, { name, quantity }] of sortedEntries) {
        const existingRes = this.db
          .prepare(
            "SELECT status FROM order_stock_reservations WHERE order_number = ? AND menu_item_id = ?"
          )
          .get(input.orderNumber, menuItemId) as { status: string } | undefined;

        if (existingRes?.status === "reserved") {
          throw new AppError(
            `Stock has already been reserved for order ${input.orderNumber}.`,
            409,
            "ALREADY_RESERVED"
          );
        }

        this.ensureCoolDrinkStockInitialized(menuItemId, name, now);

        const stock = this.db
          .prepare(
            "SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?"
          )
          .get(menuItemId) as { quantity_available: number; quantity_reserved: number; quantity_sold: number };

        if (stock.quantity_available < quantity) {
          throw new AppError(
            `Insufficient stock for "${name}". Available: ${stock.quantity_available}, requested: ${quantity}.`,
            409,
            "INSUFFICIENT_STOCK"
          );
        }

        const newAvail = stock.quantity_available - quantity;
        const newReserved = stock.quantity_reserved + quantity;

        const updateRes = this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_available = ?, quantity_reserved = ?, updated_at = ?
             WHERE menu_item_id = ? AND quantity_available >= ?`
          )
          .run(newAvail, newReserved, now, menuItemId, quantity);

        if (updateRes.changes !== 1) {
          throw new AppError(`Concurrent stock conflict while reserving "${name}".`, 409, "INSUFFICIENT_STOCK");
        }

        this.db
          .prepare(
            `INSERT INTO order_stock_reservations (order_number, menu_item_id, quantity, status, updated_at)
             VALUES (?, ?, ?, 'reserved', ?)
             ON CONFLICT(order_number, menu_item_id) DO UPDATE SET
               quantity = excluded.quantity,
               status = 'reserved',
               updated_at = excluded.updated_at`
          )
          .run(input.orderNumber, menuItemId, quantity, now);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, 'order_reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            menuItemId,
            name,
            -quantity,
            stock.quantity_available,
            newAvail,
            stock.quantity_reserved,
            newReserved,
            stock.quantity_sold,
            stock.quantity_sold,
            input.orderNumber,
            input.note ?? null,
            `${input.idempotencyKey}:${menuItemId}`,
            now
          );
      }

      const result: OrderStockTransitionResult = {
        replayed: false,
        orderNumber: input.orderNumber,
        action: "reserve",
        affectedDrinks: sortedEntries.length,
      };

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'order_reserve', ?, ?, ?)`
        )
        .run(input.idempotencyKey, input.orderNumber, JSON.stringify(result), now);

      return result;
    });
  }

  async releaseStockForCancelledOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    return this.runOrderReservationTransition("release", input);
  }

  async completeStockForOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    return this.runOrderReservationTransition("complete", input);
  }

  async reopenStockForCompletedOrder(input: {
    orderNumber: string;
    idempotencyKey: string;
    note?: string;
  }): Promise<OrderStockTransitionResult> {
    return this.runOrderReservationTransition("reopen", input);
  }

  private runOrderReservationTransition(
    action: "release" | "complete" | "reopen",
    input: { orderNumber: string; idempotencyKey: string; note?: string }
  ): OrderStockTransitionResult {
    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        const parsed = JSON.parse(existingReceipt.result_json) as OrderStockTransitionResult;
        return { ...parsed, replayed: true };
      }

      const requiredStatus = action === "reopen" ? "sold" : "reserved";
      const rows = this.db
        .prepare(
          `SELECT r.menu_item_id, r.quantity, m.name
           FROM order_stock_reservations r
           JOIN menu_items m ON m.id = r.menu_item_id
           WHERE r.order_number = ? AND r.status = ?
           ORDER BY r.menu_item_id ASC`
        )
        .all(input.orderNumber, requiredStatus) as Array<{
        menu_item_id: string;
        quantity: number;
        name: string;
      }>;

      const now = new Date().toISOString();

      for (const row of rows) {
        const stock = this.db
          .prepare(
            "SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?"
          )
          .get(row.menu_item_id) as {
          quantity_available: number;
          quantity_reserved: number;
          quantity_sold: number;
        };

        let newAvail = stock.quantity_available;
        let newReserved = stock.quantity_reserved;
        let newSold = stock.quantity_sold;
        let nextResStatus: "released" | "sold" | "reserved";
        let movementType: StockMovementType;
        let qtyChanged: number;

        if (action === "release") {
          newAvail = stock.quantity_available + row.quantity;
          newReserved = Math.max(0, stock.quantity_reserved - row.quantity);
          nextResStatus = "released";
          movementType = "order_released";
          qtyChanged = row.quantity;
        } else if (action === "complete") {
          newReserved = Math.max(0, stock.quantity_reserved - row.quantity);
          newSold = stock.quantity_sold + row.quantity;
          nextResStatus = "sold";
          movementType = "order_sold";
          qtyChanged = row.quantity;
        } else {
          if (stock.quantity_available < row.quantity) {
            throw new AppError(
              `Cannot reopen order ${input.orderNumber} because "${row.name}" has only ${stock.quantity_available} unit(s) available (${row.quantity} required).`,
              409,
              "INSUFFICIENT_STOCK"
            );
          }
          newSold = Math.max(0, stock.quantity_sold - row.quantity);
          newReserved = stock.quantity_reserved + row.quantity;
          nextResStatus = "reserved";
          movementType = "order_restored";
          qtyChanged = row.quantity;
        }

        this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_available = ?, quantity_reserved = ?, quantity_sold = ?, updated_at = ?
             WHERE menu_item_id = ?`
          )
          .run(newAvail, newReserved, newSold, now, row.menu_item_id);

        this.db
          .prepare(
            `UPDATE order_stock_reservations
             SET status = ?, updated_at = ?
             WHERE order_number = ? AND menu_item_id = ?`
          )
          .run(nextResStatus, now, input.orderNumber, row.menu_item_id);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            row.menu_item_id,
            row.name,
            movementType,
            qtyChanged,
            stock.quantity_available,
            newAvail,
            stock.quantity_reserved,
            newReserved,
            stock.quantity_sold,
            newSold,
            input.orderNumber,
            input.note ?? null,
            `${input.idempotencyKey}:${row.menu_item_id}`,
            now
          );
      }

      const result: OrderStockTransitionResult = {
        replayed: false,
        orderNumber: input.orderNumber,
        action,
        affectedDrinks: rows.length,
      };

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(input.idempotencyKey, `order_${action}`, input.orderNumber, JSON.stringify(result), now);

      return result;
    });
  }

  async releaseMidnightPendingOrdersStock(input: {
    businessDayStartIso: string;
    idempotencyKeyPrefix: string;
  }): Promise<{ cancelledOrderCount: number; releasedItemCount: number }> {
    const staleOrders = this.db
      .prepare(
        `SELECT order_number FROM orders
         WHERE status IN ('pending', 'active') AND created_at < ?`
      )
      .all(input.businessDayStartIso) as Array<{ order_number: string }>;

    let cancelledOrderCount = 0;
    let releasedItemCount = 0;
    const now = new Date().toISOString();

    for (const order of staleOrders) {
      const res = await this.releaseStockForCancelledOrder({
        orderNumber: order.order_number,
        idempotencyKey: `${input.idempotencyKeyPrefix}:${order.order_number}`,
        note: "Auto-cancelled at midnight",
      });
      this.db
        .prepare(
          `UPDATE orders
           SET status = 'cancelled',
               cancellation_reason = COALESCE(cancellation_reason, 'Auto-cancelled at midnight'),
               cancelled_at = COALESCE(cancelled_at, ?),
               updated_at = ?
           WHERE order_number = ? AND status IN ('pending', 'active')`
        )
        .run(now, now, order.order_number);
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

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE menu_items
         SET is_favorite = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(isFavorite ? 1 : 0, now, id);

    const updated = await this.getMenuItemById(id);
    if (!updated) {
      throw new AppError("Menu item not found after updating favourite.", 404, "NOT_FOUND");
    }
    return updated;
  }

  async listOrderableMenuCatalog(): Promise<OrderableMenuItem[]> {
    const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const rows = this.db
      .prepare(
        `SELECT
           m.id,
           m.name,
           m.category,
           m.price_paise,
           m.is_active,
           COALESCE(m.is_favorite, 0) AS is_favorite,
           CASE
             WHEN m.category = 'cool_drinks' THEN COALESCE(s.quantity_available, 0)
             ELSE NULL
           END AS stock_available,
           COALESCE(sales.sold_qty, 0) AS recent_completed_qty
         FROM menu_items m
         LEFT JOIN stock_items s ON s.menu_item_id = m.id
         LEFT JOIN (
           SELECT
             oi.menu_item_id,
             SUM(oi.quantity) AS sold_qty
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE o.status = 'completed'
             AND COALESCE(o.completed_at, o.created_at) >= ?
           GROUP BY oi.menu_item_id
         ) sales ON sales.menu_item_id = m.id
         WHERE m.is_active = 1
         ORDER BY COALESCE(m.is_favorite, 0) DESC, COALESCE(sales.sold_qty, 0) DESC, m.name COLLATE NOCASE ASC`
      )
      .all(thirtyDaysAgoIso) as Array<{
      id: string;
      name: string;
      category: MenuCategorySlug;
      price_paise: number;
      is_active: number;
      is_favorite: number;
      stock_available: number | null;
      recent_completed_qty: number;
    }>;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      pricePaise: row.price_paise,
      isActive: Boolean(row.is_active),
      isFavorite: Boolean(row.is_favorite),
      recentCompletedQty: row.recent_completed_qty,
      stockAvailable: row.stock_available,
    }));
  }

  private syncDailyActiveQueueIds(nowIso?: string): void {
    const refDate = nowIso ? new Date(nowIso) : new Date();
    const todayStartIso = getIstDayStartIso(refDate);

    this.db
      .prepare(
        `UPDATE orders
         SET active_queue_id = NULL
         WHERE status IN ('pending', 'active')
           AND active_queue_id IS NOT NULL
           AND COALESCE(reopened_at, created_at) < ?`
      )
      .run(todayStartIso);
  }

  private getNextActiveQueueId(nowIso?: string): number {
    this.syncDailyActiveQueueIds(nowIso);
    const refDate = nowIso ? new Date(nowIso) : new Date();
    const todayStartIso = getIstDayStartIso(refDate);

    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(active_queue_id), 0) AS max_id
         FROM orders
         WHERE status IN ('pending', 'active')
           AND COALESCE(reopened_at, created_at) >= ?`
      )
      .get(todayStartIso) as { max_id: number };
    return (row?.max_id ?? 0) + 1;
  }

  private getOrderWithItemsById(orderId: string): OrderRecord | null {
    const orderRow = this.db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(orderId) as
      | {
          id: string;
          order_number: string;
          active_queue_id: number | null;
          status: OrderStatus;
          order_type: OrderType;
          payment_method: PaymentMethod;
          credit_customer_id: string | null;
          credit_customer_name: string | null;
          subtotal_paise: number;
          parcel_charge_paise: number;
          total_paise: number;
          cancellation_type: OrderCancellationType | null;
          created_at: string;
          completed_at: string | null;
          cancelled_at: string | null;
          reopened_at: string | null;
          pending_deadline_at: string | null;
        }
      | undefined;

    if (!orderRow) return null;

    const itemRows = this.db
      .prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid ASC")
      .all(orderId) as Array<{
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

    const items: OrderItemRecord[] = itemRows.map((item) => ({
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

    return {
      id: orderRow.id,
      orderNumber: orderRow.order_number,
      activeQueueId: orderRow.active_queue_id ?? null,
      status: orderRow.status,
      orderType: orderRow.order_type,
      paymentMethod: orderRow.payment_method ?? "cash",
      creditCustomerId: orderRow.credit_customer_id ?? null,
      creditCustomerName: orderRow.credit_customer_name ?? null,
      subtotalPaise: orderRow.subtotal_paise,
      parcelChargePaise: orderRow.parcel_charge_paise,
      totalPaise: orderRow.total_paise,
      cancellationType: orderRow.cancellation_type ?? null,
      createdAt: orderRow.created_at,
      completedAt: orderRow.completed_at ?? null,
      cancelledAt: orderRow.cancelled_at ?? null,
      reopenedAt: orderRow.reopened_at ?? null,
      pendingDeadlineAt: orderRow.pending_deadline_at ?? null,
      items,
    };
  }

  async createPendingOrder(input: {
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<CreatePendingOrderResult> {
    if (!input.items || input.items.length === 0) {
      throw new AppError("Select at least one item to create an order.", 400, "EMPTY_ORDER");
    }

    return this.withImmediateTransaction(() => {
      const existingOrderRow = this.db
        .prepare("SELECT id FROM orders WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { id: string } | undefined;

      if (existingOrderRow) {
        const replayedOrder = this.getOrderWithItemsById(existingOrderRow.id);
        if (replayedOrder) {
          return { replayed: true, order: replayedOrder };
        }
      }

      const consolidatedLines = new Map<
        string,
        {
          menuItemId: string;
          orderType: OrderItemType;
          name: string;
          category: MenuCategorySlug;
          unitPricePaise: number;
          quantity: number;
        }
      >();

      const drinkTotals = new Map<string, { name: string; quantity: number }>();

      for (const rawLine of input.items) {
        if (!Number.isInteger(rawLine.quantity) || rawLine.quantity <= 0) {
          throw new AppError("Order item quantity must be a positive whole number.", 400, "INVALID_QUANTITY");
        }
        if (rawLine.orderType !== "dine_in" && rawLine.orderType !== "parcel") {
          throw new AppError("Item order type must be dine_in or parcel.", 400, "INVALID_ORDER_TYPE");
        }

        const menuRow = this.db
          .prepare("SELECT id, name, category, price_paise, is_active FROM menu_items WHERE id = ?")
          .get(rawLine.menuItemId) as
          | {
              id: string;
              name: string;
              category: MenuCategorySlug;
              price_paise: number;
              is_active: number;
            }
          | undefined;

        if (!menuRow) {
          throw new AppError("Selected menu item does not exist.", 404, "NOT_FOUND");
        }
        if (menuRow.is_active !== 1) {
          throw new AppError(
            `"${menuRow.name}" is inactive and cannot be added to a new order.`,
            422,
            "ITEM_INACTIVE"
          );
        }

        const lineKey = `${menuRow.id}:${rawLine.orderType}`;
        const existingLine = consolidatedLines.get(lineKey);
        if (existingLine) {
          existingLine.quantity += rawLine.quantity;
        } else {
          consolidatedLines.set(lineKey, {
            menuItemId: menuRow.id,
            orderType: rawLine.orderType,
            name: menuRow.name,
            category: menuRow.category,
            unitPricePaise: menuRow.price_paise,
            quantity: rawLine.quantity,
          });
        }

        if (menuRow.category === "cool_drinks") {
          const prev = drinkTotals.get(menuRow.id)?.quantity ?? 0;
          drinkTotals.set(menuRow.id, {
            name: menuRow.name,
            quantity: prev + rawLine.quantity,
          });
        }
      }

      const nowDate = new Date();
      const nowIso = nowDate.toISOString();
      const istDateStr = nowDate
        .toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
        .replace(/-/g, "");

      const seqRow = this.db
        .prepare(
          `INSERT INTO daily_order_sequences (business_date, last_seq, updated_at)
           VALUES (?, 1, ?)
           ON CONFLICT(business_date) DO UPDATE SET
             last_seq = daily_order_sequences.last_seq + 1,
             updated_at = excluded.updated_at
           RETURNING last_seq`
        )
        .get(istDateStr, nowIso) as { last_seq: number };

      const orderNumber = `ORD-${istDateStr}-${String(seqRow.last_seq).padStart(4, "0")}`;

      // Reserve cool drinks atomically in sorted menu_item_id order
      const sortedDrinks = Array.from(drinkTotals.entries()).sort(([a], [b]) => a.localeCompare(b));
      for (const [menuItemId, { name, quantity }] of sortedDrinks) {
        this.ensureCoolDrinkStockInitialized(menuItemId, name, nowIso);

        const stock = this.db
          .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
          .get(menuItemId) as {
          quantity_available: number;
          quantity_reserved: number;
          quantity_sold: number;
        };

        if (stock.quantity_available < quantity) {
          throw new AppError(
            `Insufficient stock for "${name}". Available: ${stock.quantity_available}, requested: ${quantity}.`,
            409,
            "INSUFFICIENT_STOCK"
          );
        }

        const newAvail = stock.quantity_available - quantity;
        const newReserved = stock.quantity_reserved + quantity;

        const updateRes = this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_available = ?, quantity_reserved = ?, updated_at = ?
             WHERE menu_item_id = ? AND quantity_available >= ?`
          )
          .run(newAvail, newReserved, nowIso, menuItemId, quantity);

        if (updateRes.changes !== 1) {
          throw new AppError(
            `Insufficient stock for "${name}" due to concurrent order.`,
            409,
            "INSUFFICIENT_STOCK"
          );
        }

        this.db
          .prepare(
            `INSERT INTO order_stock_reservations (order_number, menu_item_id, quantity, status, updated_at)
             VALUES (?, ?, ?, 'reserved', ?)`
          )
          .run(orderNumber, menuItemId, quantity, nowIso);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, 'order_reserved', ?, ?, ?, ?, ?, ?, ?, ?, 'Reserved on pending order creation', ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            menuItemId,
            name,
            -quantity,
            stock.quantity_available,
            newAvail,
            stock.quantity_reserved,
            newReserved,
            stock.quantity_sold,
            stock.quantity_sold,
            orderNumber,
            `order_create:${input.idempotencyKey}:${menuItemId}`,
            nowIso
          );
      }

      const linesArr = Array.from(consolidatedLines.values());
      const bill = calculateOrderBill(
        linesArr.map((l) => ({
          category: l.category,
          name: l.name,
          unitPricePaise: l.unitPricePaise,
          quantity: l.quantity,
          orderType: l.orderType,
        }))
      );

      const orderId = crypto.randomUUID();
      const pendingDeadlineAt = getNextIstMidnightIso(nowDate);
      const nextQueueId = this.getNextActiveQueueId();
      this.db
        .prepare(
          `INSERT INTO orders (
            id, order_number, active_queue_id, status, order_type, payment_method,
            subtotal_paise, parcel_charge_paise, total_paise, idempotency_key,
            created_at, updated_at, pending_deadline_at
          ) VALUES (?, ?, ?, 'pending', ?, 'cash', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          orderId,
          orderNumber,
          nextQueueId,
          bill.orderType,
          bill.itemSubtotalPaise,
          bill.parcelChargePaise,
          bill.finalTotalPaise,
          input.idempotencyKey,
          nowIso,
          nowIso,
          pendingDeadlineAt
        );

      const insertItemStmt = this.db.prepare(
        `INSERT INTO order_items (
          id, order_id, menu_item_id, item_name_snapshot, category_snapshot,
          unit_price_paise_snapshot, quantity, order_type, parcel_charge_paise, line_total_paise, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const line of linesArr) {
        const lineSubtotal = line.unitPricePaise * line.quantity;
        const lineParcel =
          line.category === "chaat_center" && line.orderType === "parcel"
            ? (/dahi\s*puri/i.test(line.name) ? 1000 : PARCEL_CHARGE_PER_CHAAT_PAISE) * line.quantity
            : 0;

        insertItemStmt.run(
          crypto.randomUUID(),
          orderId,
          line.menuItemId,
          line.name,
          line.category,
          line.unitPricePaise,
          line.quantity,
          line.orderType,
          lineParcel,
          lineSubtotal,
          nowIso
        );
      }

      const createdOrder = this.getOrderWithItemsById(orderId);
      if (!createdOrder) {
        throw new AppError("Failed to retrieve newly created order.", 500, "DB_ERROR");
      }

      return { replayed: false, order: createdOrder };
    });
  }

  async getOrderById(orderId: string): Promise<OrderRecord | null> {
    return this.getOrderWithItemsById(orderId);
  }

  async listOrdersByStatus(status: "pending" | "completed" | "cancelled"): Promise<OrderRecord[]> {
    // Lazy catch-up sweep ensures expired orders are handled and old completed/cancelled orders are purged
    await this.autoCancelExpiredPendingOrders();
    this.purgeOldCompletedAndCancelledOrders();
    if (status === "pending") {
      this.syncDailyActiveQueueIds();
    }

    const todayStartIso = getIstDayStartIso(new Date());
    let rows: Array<{ id: string }>;
    if (status === "pending") {
      rows = this.db
        .prepare("SELECT id FROM orders WHERE status IN ('pending', 'active') ORDER BY created_at ASC LIMIT 300")
        .all() as Array<{ id: string }>;
    } else if (status === "completed") {
      rows = this.db
        .prepare(
          `SELECT id FROM orders
           WHERE status = 'completed' AND COALESCE(completed_at, updated_at) >= ?
           ORDER BY COALESCE(completed_at, updated_at) DESC
           LIMIT 300`
        )
        .all(todayStartIso) as Array<{ id: string }>;
    } else {
      rows = this.db
        .prepare(
          `SELECT id FROM orders
           WHERE status = 'cancelled' AND COALESCE(cancelled_at, updated_at) >= ?
           ORDER BY COALESCE(cancelled_at, updated_at) DESC
           LIMIT 300`
        )
        .all(todayStartIso) as Array<{ id: string }>;
    }

    const result: OrderRecord[] = [];
    for (const row of rows) {
      const full = this.getOrderWithItemsById(row.id);
      if (full) result.push(full);
    }
    return result;
  }

  async editPendingOrder(input: {
    orderId: string;
    items: CreateOrderLineInput[];
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult> {
    if (!input.items || input.items.length === 0) {
      throw new AppError(
        "Pending order must contain at least one item. Use Cancel Order instead.",
        400,
        "EMPTY_ORDER"
      );
    }

    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        try {
          const parsed = JSON.parse(existingReceipt.result_json) as { order?: OrderRecord };
          if (parsed.order) {
            return { replayed: true, order: parsed.order };
          }
        } catch {
          // Fall through to lookup
        }
        const replayedOrder = this.getOrderWithItemsById(input.orderId);
        if (replayedOrder) {
          return { replayed: true, order: replayedOrder };
        }
      }

      const orderRow = this.db
        .prepare("SELECT id, order_number, status FROM orders WHERE id = ?")
        .get(input.orderId) as { id: string; order_number: string; status: OrderStatus } | undefined;

      if (!orderRow) {
        throw new AppError("Order not found.", 404, "NOT_FOUND");
      }
      if (orderRow.status !== "pending" && orderRow.status !== "active") {
        throw new AppError(
          `Only pending orders can be edited (current status: ${orderRow.status}).`,
          409,
          "INVALID_ORDER_TRANSITION"
        );
      }

      const oldRows = this.db
        .prepare(
          `SELECT menu_item_id, item_name_snapshot, category_snapshot, unit_price_paise_snapshot, quantity
           FROM order_items
           WHERE order_id = ?`
        )
        .all(input.orderId) as Array<{
        menu_item_id: string;
        item_name_snapshot: string;
        category_snapshot: MenuCategorySlug;
        unit_price_paise_snapshot: number;
        quantity: number;
      }>;

      const oldByMenu = new Map<
        string,
        { name: string; category: MenuCategorySlug; unitPricePaise: number; totalQty: number }
      >();
      for (const row of oldRows) {
        const prev = oldByMenu.get(row.menu_item_id);
        oldByMenu.set(row.menu_item_id, {
          name: row.item_name_snapshot,
          category: row.category_snapshot,
          unitPricePaise: row.unit_price_paise_snapshot,
          totalQty: (prev?.totalQty ?? 0) + row.quantity,
        });
      }

      const newConsolidated = new Map<
        string,
        {
          menuItemId: string;
          orderType: OrderItemType;
          name: string;
          category: MenuCategorySlug;
          unitPricePaise: number;
          quantity: number;
        }
      >();
      const newQtyByMenu = new Map<string, number>();

      for (const rawLine of input.items) {
        if (!Number.isInteger(rawLine.quantity) || rawLine.quantity <= 0) {
          throw new AppError("Item quantity must be a positive whole number.", 400, "INVALID_QUANTITY");
        }
        if (rawLine.orderType !== "dine_in" && rawLine.orderType !== "parcel") {
          throw new AppError("Item order type must be dine_in or parcel.", 400, "INVALID_ORDER_TYPE");
        }

        const menuRow = this.db
          .prepare("SELECT id, name, category, price_paise, is_active FROM menu_items WHERE id = ?")
          .get(rawLine.menuItemId) as
          | {
              id: string;
              name: string;
              category: MenuCategorySlug;
              price_paise: number;
              is_active: number;
            }
          | undefined;

        if (!menuRow) {
          throw new AppError("Selected menu item does not exist.", 404, "NOT_FOUND");
        }

        const existingLineSnap = oldByMenu.get(menuRow.id);
        if (!existingLineSnap && menuRow.is_active !== 1) {
          throw new AppError(
            `"${menuRow.name}" is inactive and cannot be added to this order.`,
            422,
            "ITEM_INACTIVE"
          );
        }

        const snapName = existingLineSnap?.name ?? menuRow.name;
        const snapPrice = existingLineSnap?.unitPricePaise ?? menuRow.price_paise;
        const snapCategory = existingLineSnap?.category ?? menuRow.category;

        const lineKey = `${menuRow.id}:${rawLine.orderType}`;
        const cur = newConsolidated.get(lineKey);
        if (cur) {
          cur.quantity += rawLine.quantity;
        } else {
          newConsolidated.set(lineKey, {
            menuItemId: menuRow.id,
            orderType: rawLine.orderType,
            name: snapName,
            category: snapCategory,
            unitPricePaise: snapPrice,
            quantity: rawLine.quantity,
          });
        }

        newQtyByMenu.set(menuRow.id, (newQtyByMenu.get(menuRow.id) ?? 0) + rawLine.quantity);
      }

      // Disallow increasing quantity of an item deactivated after initial order
      for (const [menuItemId, newQty] of newQtyByMenu.entries()) {
        const oldQty = oldByMenu.get(menuItemId)?.totalQty ?? 0;
        if (newQty > oldQty) {
          const m = this.db
            .prepare("SELECT name, is_active FROM menu_items WHERE id = ?")
            .get(menuItemId) as { name: string; is_active: number };
          if (m.is_active !== 1) {
            throw new AppError(
              `"${m.name}" is inactive so its quantity cannot be increased.`,
              422,
              "ITEM_INACTIVE"
            );
          }
        }
      }

      const nowIso = new Date().toISOString();

      // Compute Cool Drink stock reservation deltas in sorted menu_item_id order
      const allDrinkIds = new Set<string>();
      for (const [id, info] of oldByMenu.entries()) {
        if (info.category === "cool_drinks") allDrinkIds.add(id);
      }
      for (const line of newConsolidated.values()) {
        if (line.category === "cool_drinks") allDrinkIds.add(line.menuItemId);
      }

      const sortedDrinkIds = Array.from(allDrinkIds).sort((a, b) => a.localeCompare(b));
      for (const drinkId of sortedDrinkIds) {
        const oldQty = oldByMenu.get(drinkId)?.totalQty ?? 0;
        const newQty = newQtyByMenu.get(drinkId) ?? 0;
        const delta = newQty - oldQty;
        if (delta === 0) continue;

        const mInfo = this.db
          .prepare("SELECT name FROM menu_items WHERE id = ?")
          .get(drinkId) as { name: string };
        this.ensureCoolDrinkStockInitialized(drinkId, mInfo.name, nowIso);

        const stock = this.db
          .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
          .get(drinkId) as {
          quantity_available: number;
          quantity_reserved: number;
          quantity_sold: number;
        };

        if (delta > 0) {
          if (stock.quantity_available < delta) {
            throw new AppError(
              `Insufficient stock for "${mInfo.name}". Additional needed: ${delta}, available: ${stock.quantity_available}.`,
              409,
              "INSUFFICIENT_STOCK"
            );
          }
          const newAvail = stock.quantity_available - delta;
          const newRes = stock.quantity_reserved + delta;

          this.db
            .prepare(
              `UPDATE stock_items
               SET quantity_available = ?, quantity_reserved = ?, updated_at = ?
               WHERE menu_item_id = ? AND quantity_available >= ?`
            )
            .run(newAvail, newRes, nowIso, drinkId, delta);

          this.db
            .prepare(
              `INSERT INTO order_stock_reservations (order_number, menu_item_id, quantity, status, updated_at)
               VALUES (?, ?, ?, 'reserved', ?)
               ON CONFLICT(order_number, menu_item_id) DO UPDATE SET
                 quantity = excluded.quantity,
                 status = 'reserved',
                 updated_at = excluded.updated_at`
            )
            .run(orderRow.order_number, drinkId, newQty, nowIso);

          this.db
            .prepare(
              `INSERT INTO stock_movements (
                id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
                previous_available, new_available, previous_reserved, new_reserved,
                previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
              ) VALUES (?, ?, ?, 'order_reserved', ?, ?, ?, ?, ?, ?, ?, ?, 'Additional reservation on pending order edit', ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              drinkId,
              mInfo.name,
              -delta,
              stock.quantity_available,
              newAvail,
              stock.quantity_reserved,
              newRes,
              stock.quantity_sold,
              stock.quantity_sold,
              orderRow.order_number,
              `order_edit:${input.idempotencyKey}:${drinkId}`,
              nowIso
            );
        } else {
          const releaseQty = -delta;
          const newAvail = stock.quantity_available + releaseQty;
          const newRes = Math.max(0, stock.quantity_reserved - releaseQty);

          this.db
            .prepare(
              `UPDATE stock_items
               SET quantity_available = ?, quantity_reserved = ?, updated_at = ?
               WHERE menu_item_id = ?`
            )
            .run(newAvail, newRes, nowIso, drinkId);

          if (newQty === 0) {
            this.db
              .prepare(
                `UPDATE order_stock_reservations
                 SET status = 'released', updated_at = ?
                 WHERE order_number = ? AND menu_item_id = ?`
              )
              .run(nowIso, orderRow.order_number, drinkId);
          } else {
            this.db
              .prepare(
                `UPDATE order_stock_reservations
                 SET quantity = ?, status = 'reserved', updated_at = ?
                 WHERE order_number = ? AND menu_item_id = ?`
              )
              .run(newQty, nowIso, orderRow.order_number, drinkId);
          }

          this.db
            .prepare(
              `INSERT INTO stock_movements (
                id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
                previous_available, new_available, previous_reserved, new_reserved,
                previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
              ) VALUES (?, ?, ?, 'order_released', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              drinkId,
              mInfo.name,
              releaseQty,
              stock.quantity_available,
              newAvail,
              stock.quantity_reserved,
              newRes,
              stock.quantity_sold,
              stock.quantity_sold,
              orderRow.order_number,
              newQty === 0
                ? "Item removed on pending order edit"
                : "Quantity reduced on pending order edit",
              `order_edit:${input.idempotencyKey}:${drinkId}`,
              nowIso
            );
        }
      }

      const linesArr = Array.from(newConsolidated.values());
      const bill = calculateOrderBill(
        linesArr.map((l) => ({
          category: l.category,
          name: l.name,
          unitPricePaise: l.unitPricePaise,
          quantity: l.quantity,
          orderType: l.orderType,
        }))
      );

      this.db.prepare("DELETE FROM order_items WHERE order_id = ?").run(input.orderId);

      const insertItemStmt = this.db.prepare(
        `INSERT INTO order_items (
          id, order_id, menu_item_id, item_name_snapshot, category_snapshot,
          unit_price_paise_snapshot, quantity, order_type, parcel_charge_paise, line_total_paise, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const line of linesArr) {
        const lineSubtotal = line.unitPricePaise * line.quantity;
        const lineParcel =
          line.category === "chaat_center" && line.orderType === "parcel"
            ? (/dahi\s*puri/i.test(line.name) ? 1000 : PARCEL_CHARGE_PER_CHAAT_PAISE) * line.quantity
            : 0;
        insertItemStmt.run(
          crypto.randomUUID(),
          input.orderId,
          line.menuItemId,
          line.name,
          line.category,
          line.unitPricePaise,
          line.quantity,
          line.orderType,
          lineParcel,
          lineSubtotal,
          nowIso
        );
      }

      this.db
        .prepare(
          `UPDATE orders
           SET order_type = ?, subtotal_paise = ?, parcel_charge_paise = ?, total_paise = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          bill.orderType,
          bill.itemSubtotalPaise,
          bill.parcelChargePaise,
          bill.finalTotalPaise,
          nowIso,
          input.orderId
        );

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'order_edit', ?, ?, ?)`
        )
        .run(
          input.idempotencyKey,
          orderRow.order_number,
          JSON.stringify({ orderId: input.orderId }),
          nowIso
        );

      const updated = this.getOrderWithItemsById(input.orderId);
      if (!updated) {
        throw new AppError("Failed to retrieve updated order.", 500, "DB_ERROR");
      }
      return { replayed: false, order: updated };
    });
  }

  async completePendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    paymentMethod?: PaymentMethod;
    creditCustomerId?: string;
    newCreditCustomer?: { name: string; phone?: string };
  }): Promise<OrderLifecycleResult> {
    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        try {
          const parsed = JSON.parse(existingReceipt.result_json) as { order?: OrderRecord };
          if (parsed.order) {
            return { replayed: true, order: parsed.order };
          }
        } catch {
          // Fall through to lookup
        }
        const replayedOrder = this.getOrderWithItemsById(input.orderId);
        if (replayedOrder) {
          return { replayed: true, order: replayedOrder };
        }
      }

      const orderRow = this.db
        .prepare("SELECT id, order_number, status FROM orders WHERE id = ?")
        .get(input.orderId) as { id: string; order_number: string; status: OrderStatus } | undefined;

      if (!orderRow) {
        throw new AppError("Order not found.", 404, "NOT_FOUND");
      }
      if (orderRow.status !== "pending" && orderRow.status !== "active") {
        throw new AppError(
          `Order ${orderRow.order_number} is already ${orderRow.status} and cannot be completed.`,
          409,
          "INVALID_ORDER_TRANSITION"
        );
      }

      const nowIso = new Date().toISOString();
      const method: PaymentMethod = input.paymentMethod ?? "cash";

      let creditCustomerId: string | null = null;
      let creditCustomerName: string | null = null;

      if (method === "credit") {
        if (input.creditCustomerId) {
          const existing = this.db
            .prepare("SELECT id, name FROM credit_customers WHERE id = ?")
            .get(input.creditCustomerId) as { id: string; name: string } | undefined;
          if (!existing) {
            throw new AppError("Selected credit person was not found.", 404, "NOT_FOUND");
          }
          creditCustomerId = existing.id;
          creditCustomerName = existing.name;
          this.db
            .prepare("UPDATE credit_customers SET updated_at = ? WHERE id = ?")
            .run(nowIso, existing.id);
        } else if (input.newCreditCustomer) {
          const cleanedName = input.newCreditCustomer.name.trim().replace(/\s+/g, " ");
          if (!cleanedName) {
            throw new AppError("Person name is required for Credit orders.", 400, "VALIDATION_ERROR");
          }
          const normalizedName = cleanedName.toLowerCase();
          const cleanedPhone = input.newCreditCustomer.phone?.trim() || null;
          const dup = this.db
            .prepare("SELECT id, name FROM credit_customers WHERE normalized_name = ?")
            .get(normalizedName) as { id: string; name: string } | undefined;
          if (dup) {
            throw new AppError(
              `A person named "${dup.name}" already exists. Select them under Existing Person.`,
              409,
              "DUPLICATE_CREDIT_CUSTOMER"
            );
          }
          const newId = crypto.randomUUID();
          this.db
            .prepare(
              `INSERT INTO credit_customers (id, name, normalized_name, phone, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(newId, cleanedName, normalizedName, cleanedPhone, nowIso, nowIso);
          creditCustomerId = newId;
          creditCustomerName = cleanedName;
        } else {
          throw new AppError(
            "Select an existing person or enter a new person name for Credit orders.",
            400,
            "CREDIT_CUSTOMER_REQUIRED"
          );
        }
      }
      const reservedRows = this.db
        .prepare(
          `SELECT r.menu_item_id, r.quantity, m.name
           FROM order_stock_reservations r
           JOIN menu_items m ON m.id = r.menu_item_id
           WHERE r.order_number = ? AND r.status = 'reserved'
           ORDER BY r.menu_item_id ASC`
        )
        .all(orderRow.order_number) as Array<{
        menu_item_id: string;
        quantity: number;
        name: string;
      }>;

      for (const row of reservedRows) {
        const stock = this.db
          .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
          .get(row.menu_item_id) as {
          quantity_available: number;
          quantity_reserved: number;
          quantity_sold: number;
        };

        const newRes = Math.max(0, stock.quantity_reserved - row.quantity);
        const newSold = stock.quantity_sold + row.quantity;

        this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_reserved = ?, quantity_sold = ?, updated_at = ?
             WHERE menu_item_id = ?`
          )
          .run(newRes, newSold, nowIso, row.menu_item_id);

        this.db
          .prepare(
            `UPDATE order_stock_reservations
             SET status = 'sold', updated_at = ?
             WHERE order_number = ? AND menu_item_id = ?`
          )
          .run(nowIso, orderRow.order_number, row.menu_item_id);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, 'order_sold', ?, ?, ?, ?, ?, ?, ?, ?, 'Order completed', ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            row.menu_item_id,
            row.name,
            row.quantity,
            stock.quantity_available,
            stock.quantity_available,
            stock.quantity_reserved,
            newRes,
            stock.quantity_sold,
            newSold,
            orderRow.order_number,
            `order_complete:${input.idempotencyKey}:${row.menu_item_id}`,
            nowIso
          );
      }

      this.db
        .prepare(
          `UPDATE orders
           SET status = 'completed',
               active_queue_id = NULL,
               completed_at = ?,
               updated_at = ?,
               payment_method = ?,
               credit_customer_id = ?,
               credit_customer_name = ?
           WHERE id = ? AND status IN ('pending', 'active')`
        )
        .run(nowIso, nowIso, method, creditCustomerId, creditCustomerName, input.orderId);

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'order_complete', ?, ?, ?)`
        )
        .run(
          input.idempotencyKey,
          orderRow.order_number,
          JSON.stringify({ orderId: input.orderId }),
          nowIso
        );

      const updated = this.getOrderWithItemsById(input.orderId);
      if (!updated) {
        throw new AppError("Order not found after completion.", 500, "DB_ERROR");
      }
      return { replayed: false, order: updated };
    });
  }

  async cancelPendingOrder(input: {
    orderId: string;
    idempotencyKey: string;
    cancellationType?: OrderCancellationType;
  }): Promise<OrderLifecycleResult> {
    return this.cancelPendingOrderWithTimestamp(input);
  }

  private async cancelPendingOrderWithTimestamp(
    input: {
      orderId: string;
      idempotencyKey: string;
      cancellationType?: OrderCancellationType;
    },
    overrideNowIso?: string
  ): Promise<OrderLifecycleResult> {
    const cancelType: OrderCancellationType = input.cancellationType ?? "manual";

    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        try {
          const parsed = JSON.parse(existingReceipt.result_json) as { order?: OrderRecord };
          if (parsed.order) {
            return { replayed: true, order: parsed.order };
          }
        } catch {
          // Fall through to lookup
        }
        const replayedOrder = this.getOrderWithItemsById(input.orderId);
        if (replayedOrder) {
          return { replayed: true, order: replayedOrder };
        }
      }

      const orderRow = this.db
        .prepare("SELECT id, order_number, status FROM orders WHERE id = ?")
        .get(input.orderId) as { id: string; order_number: string; status: OrderStatus } | undefined;

      if (!orderRow) {
        throw new AppError("Order not found.", 404, "NOT_FOUND");
      }
      if (orderRow.status !== "pending" && orderRow.status !== "active") {
        throw new AppError(
          `Order ${orderRow.order_number} is already ${orderRow.status} and cannot be cancelled.`,
          409,
          "INVALID_ORDER_TRANSITION"
        );
      }

      const nowIso = overrideNowIso ?? new Date().toISOString();
      const reservedRows = this.db
        .prepare(
          `SELECT r.menu_item_id, r.quantity, m.name
           FROM order_stock_reservations r
           JOIN menu_items m ON m.id = r.menu_item_id
           WHERE r.order_number = ? AND r.status = 'reserved'
           ORDER BY r.menu_item_id ASC`
        )
        .all(orderRow.order_number) as Array<{
        menu_item_id: string;
        quantity: number;
        name: string;
      }>;

      for (const row of reservedRows) {
        const stock = this.db
          .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
          .get(row.menu_item_id) as {
          quantity_available: number;
          quantity_reserved: number;
          quantity_sold: number;
        };

        const newAvail = stock.quantity_available + row.quantity;
        const newRes = Math.max(0, stock.quantity_reserved - row.quantity);

        this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_available = ?, quantity_reserved = ?, updated_at = ?
             WHERE menu_item_id = ?`
          )
          .run(newAvail, newRes, nowIso, row.menu_item_id);

        this.db
          .prepare(
            `UPDATE order_stock_reservations
             SET status = 'released', updated_at = ?
             WHERE order_number = ? AND menu_item_id = ?`
          )
          .run(nowIso, orderRow.order_number, row.menu_item_id);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, 'order_released', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            row.menu_item_id,
            row.name,
            row.quantity,
            stock.quantity_available,
            newAvail,
            stock.quantity_reserved,
            newRes,
            stock.quantity_sold,
            stock.quantity_sold,
            orderRow.order_number,
            cancelType === "automatic" ? "Auto-cancelled at midnight" : "Order cancelled",
            `order_cancel:${input.idempotencyKey}:${row.menu_item_id}`,
            nowIso
          );
      }

      const orderSnapshot = this.getOrderWithItemsById(input.orderId);
      if (!orderSnapshot) {
        throw new AppError("Order not found after cancellation.", 500, "DB_ERROR");
      }
      const cancelledOrder: OrderRecord = {
        ...orderSnapshot,
        status: "cancelled",
        activeQueueId: null,
        cancellationType: cancelType,
        cancelledAt: nowIso,
      };

      // Permanently remove cancelled order and its line items to save storage
      this.db.prepare("DELETE FROM order_items WHERE order_id = ?").run(input.orderId);
      this.db
        .prepare("DELETE FROM orders WHERE id = ? AND status IN ('pending', 'active')")
        .run(input.orderId);

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'order_cancel', ?, ?, ?)`
        )
        .run(
          input.idempotencyKey,
          orderRow.order_number,
          JSON.stringify({ orderId: input.orderId, order: cancelledOrder }),
          nowIso
        );

      return { replayed: false, order: cancelledOrder };
    });
  }

  async reopenCompletedOrder(input: {
    orderId: string;
    idempotencyKey: string;
  }): Promise<OrderLifecycleResult> {
    return this.withImmediateTransaction(() => {
      const existingReceipt = this.db
        .prepare("SELECT result_json FROM stock_operation_receipts WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { result_json: string } | undefined;

      if (existingReceipt) {
        try {
          const parsed = JSON.parse(existingReceipt.result_json) as { order?: OrderRecord };
          if (parsed.order) {
            return { replayed: true, order: parsed.order };
          }
        } catch {
          // Fall through to lookup
        }
        const replayedOrder = this.getOrderWithItemsById(input.orderId);
        if (replayedOrder) {
          return { replayed: true, order: replayedOrder };
        }
      }

      const orderRow = this.db
        .prepare("SELECT id, order_number, status FROM orders WHERE id = ?")
        .get(input.orderId) as { id: string; order_number: string; status: OrderStatus } | undefined;

      if (!orderRow) {
        throw new AppError("Order not found.", 404, "NOT_FOUND");
      }
      if (orderRow.status !== "completed") {
        throw new AppError(
          `Only completed orders can be reopened (current status: ${orderRow.status}).`,
          409,
          "INVALID_ORDER_TRANSITION"
        );
      }

      const nowDate = new Date();
      const nowIso = nowDate.toISOString();
      const newDeadlineIso = getNextIstMidnightIso(nowDate);

      const soldRows = this.db
        .prepare(
          `SELECT r.menu_item_id, r.quantity, m.name
           FROM order_stock_reservations r
           JOIN menu_items m ON m.id = r.menu_item_id
           WHERE r.order_number = ? AND r.status = 'sold'
           ORDER BY r.menu_item_id ASC`
        )
        .all(orderRow.order_number) as Array<{
        menu_item_id: string;
        quantity: number;
        name: string;
      }>;

      for (const row of soldRows) {
        const stock = this.db
          .prepare("SELECT quantity_available, quantity_reserved, quantity_sold FROM stock_items WHERE menu_item_id = ?")
          .get(row.menu_item_id) as
          | {
              quantity_available: number;
              quantity_reserved: number;
              quantity_sold: number;
            }
          | undefined;

        if (!stock || stock.quantity_available < row.quantity) {
          throw new AppError(
            `Cannot reopen order ${orderRow.order_number}: "${row.name}" has only ${stock?.quantity_available ?? 0} unit(s) available (${row.quantity} required).`,
            409,
            "INSUFFICIENT_STOCK"
          );
        }

        const newSold = Math.max(0, stock.quantity_sold - row.quantity);
        const newRes = stock.quantity_reserved + row.quantity;

        this.db
          .prepare(
            `UPDATE stock_items
             SET quantity_reserved = ?, quantity_sold = ?, updated_at = ?
             WHERE menu_item_id = ?`
          )
          .run(newRes, newSold, nowIso, row.menu_item_id);

        this.db
          .prepare(
            `UPDATE order_stock_reservations
             SET status = 'reserved', updated_at = ?
             WHERE order_number = ? AND menu_item_id = ?`
          )
          .run(nowIso, orderRow.order_number, row.menu_item_id);

        this.db
          .prepare(
            `INSERT INTO stock_movements (
              id, menu_item_id, item_name_snapshot, movement_type, quantity_changed,
              previous_available, new_available, previous_reserved, new_reserved,
              previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
            ) VALUES (?, ?, ?, 'order_restored', ?, ?, ?, ?, ?, ?, ?, ?, 'Completed order reopened to pending', ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            row.menu_item_id,
            row.name,
            row.quantity,
            stock.quantity_available,
            stock.quantity_available,
            stock.quantity_reserved,
            newRes,
            stock.quantity_sold,
            newSold,
            orderRow.order_number,
            `order_reopen:${input.idempotencyKey}:${row.menu_item_id}`,
            nowIso
          );
      }

      const reopenedQueueId = this.getNextActiveQueueId();
      this.db
        .prepare(
          `UPDATE orders
           SET status = 'pending',
               active_queue_id = ?,
               completed_at = NULL,
               reopened_at = ?,
               pending_deadline_at = ?,
               updated_at = ?
           WHERE id = ? AND status = 'completed'`
        )
        .run(reopenedQueueId, nowIso, newDeadlineIso, nowIso, input.orderId);

      this.db
        .prepare(
          `INSERT INTO stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json, created_at)
           VALUES (?, 'order_reopen', ?, ?, ?)`
        )
        .run(
          input.idempotencyKey,
          orderRow.order_number,
          JSON.stringify({ orderId: input.orderId }),
          nowIso
        );

      const updated = this.getOrderWithItemsById(input.orderId);
      if (!updated) {
        throw new AppError("Order not found after reopening.", 500, "DB_ERROR");
      }
      return { replayed: false, order: updated };
    });
  }

  async autoCancelExpiredPendingOrders(_nowIso?: string): Promise<AutoCancelSweepResult> {
    // Active pending orders must persist across midnight into the next day.
    // Staff manually complete or cancel active orders.
    return { cancelledOrderCount: 0, releasedDrinkLines: 0 };
  }

  async getDashboardSummary(nowIso?: string): Promise<DashboardSummaryData> {
    const refDate = nowIso ? new Date(nowIso) : new Date();
    const refIso = refDate.toISOString();

    await this.autoCancelExpiredPendingOrders(refIso);
    this.purgeOldCompletedAndCancelledOrders(refIso);
    this.syncDailyActiveQueueIds(refIso);

    const businessDateIst = getIstDateString(refDate);
    const dayStartIso = getIstDayStartIso(refDate);
    const dayEndIso = getNextIstMidnightIso(refDate);
    const thirtyDaysAgoIso = new Date(refDate.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const completedAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS sales_paise,
           COUNT(*) AS cnt,
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN 1 ELSE 0 END), 0) AS paid_cnt
         FROM orders
         WHERE status = 'completed'
           AND completed_at >= ?
           AND completed_at < ?`
      )
      .get(dayStartIso, dayEndIso) as { sales_paise: number; cnt: number; paid_cnt: number };

    const creditCollectedTodayAgg = this.db
      .prepare(
        `SELECT COALESCE(SUM(amount_paise), 0) AS collected_paise
         FROM credit_payments
         WHERE paid_at >= ? AND paid_at < ?`
      )
      .get(dayStartIso, dayEndIso) as { collected_paise: number };

    const todayCompletedSalesPaise =
      completedAgg.sales_paise + creditCollectedTodayAgg.collected_paise;

    const createdTodayAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM orders
         WHERE created_at >= ? AND created_at < ?`
      )
      .get(dayStartIso, dayEndIso) as { cnt: number };

    const pendingAgg = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM orders WHERE status IN ('pending', 'active')`)
      .get() as { cnt: number };

    const cancelledTodayAgg = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM orders
         WHERE status = 'cancelled'
           AND cancelled_at >= ?
           AND cancelled_at < ?`
      )
      .get(dayStartIso, dayEndIso) as { cnt: number };

    const averageCompletedOrderPaise =
      completedAgg.paid_cnt > 0 ? Math.round(completedAgg.sales_paise / completedAgg.paid_cnt) : 0;

    const topTodayRows = this.db
      .prepare(
        `SELECT
           oi.menu_item_id AS menu_item_id,
           MAX(oi.item_name_snapshot) AS item_name,
           oi.category_snapshot AS category,
           SUM(oi.quantity) AS quantity_sold,
           SUM(oi.line_total_paise) AS revenue_paise
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'completed'
           AND o.completed_at >= ?
           AND o.completed_at < ?
         GROUP BY oi.menu_item_id, oi.category_snapshot
         ORDER BY quantity_sold DESC, revenue_paise DESC, item_name COLLATE NOCASE ASC
         LIMIT 10`
      )
      .all(dayStartIso, dayEndIso) as Array<{
      menu_item_id: string;
      item_name: string;
      category: MenuCategorySlug;
      quantity_sold: number;
      revenue_paise: number;
    }>;

    const topSellingToday: TopSellingItemSummary[] = topTodayRows.map((r) => ({
      menuItemId: r.menu_item_id,
      itemName: r.item_name,
      category: r.category,
      quantitySold: r.quantity_sold,
      revenuePaise: r.revenue_paise,
    }));

    const frequent30dRows = this.db
      .prepare(
        `SELECT
           m.id AS menu_item_id,
           m.name AS item_name,
           m.category AS category,
           COALESCE(m.is_favorite, 0) AS is_favorite,
           COALESCE(sales.sold_qty, 0) AS quantity_sold_30d
         FROM menu_items m
         LEFT JOIN (
           SELECT
             oi.menu_item_id,
             SUM(oi.quantity) AS sold_qty
           FROM order_items oi
           JOIN orders o ON o.id = oi.order_id
           WHERE o.status = 'completed'
             AND COALESCE(o.completed_at, o.created_at) >= ?
             AND COALESCE(o.completed_at, o.created_at) <= ?
           GROUP BY oi.menu_item_id
         ) sales ON sales.menu_item_id = m.id
         WHERE m.is_active = 1
           AND (COALESCE(m.is_favorite, 0) = 1 OR COALESCE(sales.sold_qty, 0) > 0)
         ORDER BY COALESCE(m.is_favorite, 0) DESC, COALESCE(sales.sold_qty, 0) DESC, m.name COLLATE NOCASE ASC
         LIMIT 10`
      )
      .all(thirtyDaysAgoIso, refIso) as Array<{
      menu_item_id: string;
      item_name: string;
      category: MenuCategorySlug;
      is_favorite: number;
      quantity_sold_30d: number;
    }>;

    const frequentlyOrdered30d: FrequentlyOrderedItemSummary[] = frequent30dRows.map((r) => ({
      menuItemId: r.menu_item_id,
      itemName: r.item_name,
      category: r.category,
      isFavorite: Boolean(r.is_favorite),
      quantitySold30d: r.quantity_sold_30d,
    }));

    const activeIdRows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE status IN ('pending', 'active')
         ORDER BY created_at ASC
         LIMIT 6`
      )
      .all() as Array<{ id: string }>;

    const completedIdRows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE status = 'completed'
         ORDER BY COALESCE(completed_at, updated_at) DESC
         LIMIT 6`
      )
      .all() as Array<{ id: string }>;

    const cancelledIdRows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE status = 'cancelled'
         ORDER BY COALESCE(cancelled_at, updated_at) DESC
         LIMIT 6`
      )
      .all() as Array<{ id: string }>;

    const hydrate = (rows: Array<{ id: string }>): OrderRecord[] =>
      rows
        .map((r) => this.getOrderWithItemsById(r.id))
        .filter((o): o is OrderRecord => Boolean(o));

    return {
      businessDateIst,
      todayCompletedSalesPaise,
      totalOrdersCreatedToday: createdTodayAgg.cnt,
      completedOrdersToday: completedAgg.cnt,
      pendingOrdersActive: pendingAgg.cnt,
      cancelledOrdersToday: cancelledTodayAgg.cnt,
      averageCompletedOrderPaise,
      topSellingToday,
      frequentlyOrdered30d,
      recentActiveOrders: hydrate(activeIdRows),
      recentCompletedOrders: hydrate(completedIdRows),
      recentCancelledOrders: hydrate(cancelledIdRows),
    };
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

    await this.autoCancelExpiredPendingOrders(nowDate.toISOString());

    const orderAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS total_sales_paise,
           COUNT(*) AS completed_orders_count,
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN 1 ELSE 0 END), 0) AS paid_orders_count,
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN parcel_charge_paise ELSE 0 END), 0) AS total_parcel_charge_paise
         FROM orders
         WHERE status = 'completed'
           AND completed_at >= ?
           AND completed_at < ?`
      )
      .get(resolved.startIso, resolved.endExclusiveIso) as {
      total_sales_paise: number;
      completed_orders_count: number;
      paid_orders_count: number;
      total_parcel_charge_paise: number;
    };

    const creditPaymentsAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(amount_paise), 0) AS total_collected_paise,
           COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount_paise ELSE 0 END), 0) AS cash_collected_paise,
           COALESCE(SUM(CASE WHEN payment_method = 'phonepe' THEN amount_paise ELSE 0 END), 0) AS phonepe_collected_paise
         FROM credit_payments
         WHERE paid_at >= ? AND paid_at < ?`
      )
      .get(resolved.startIso, resolved.endExclusiveIso) as {
      total_collected_paise: number;
      cash_collected_paise: number;
      phonepe_collected_paise: number;
    };

    const totalSalesIncludingCreditCollectedPaise =
      orderAgg.total_sales_paise + creditPaymentsAgg.total_collected_paise;

    const categoryAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(oi.quantity), 0) AS total_items_sold,
           COALESCE(SUM(CASE WHEN o.payment_method <> 'credit' AND oi.category_snapshot = 'chaat_center' THEN oi.line_total_paise ELSE 0 END), 0) AS chaat_sales_paise,
           COALESCE(SUM(CASE WHEN o.payment_method <> 'credit' AND oi.category_snapshot = 'cool_drinks' THEN oi.line_total_paise ELSE 0 END), 0) AS cool_drinks_sales_paise
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'completed'
           AND o.completed_at >= ?
           AND o.completed_at < ?`
      )
      .get(resolved.startIso, resolved.endExclusiveIso) as {
      total_items_sold: number;
      chaat_sales_paise: number;
      cool_drinks_sales_paise: number;
    };

    const itemRows = this.db
      .prepare(
        `SELECT
           oi.menu_item_id AS menu_item_id,
           MAX(oi.item_name_snapshot) AS item_name,
           oi.category_snapshot AS category,
           SUM(oi.quantity) AS quantity_sold,
           SUM(oi.line_total_paise) AS total_sales_paise
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'completed'
           AND o.completed_at >= ?
           AND o.completed_at < ?
         GROUP BY oi.menu_item_id, oi.category_snapshot
         ORDER BY quantity_sold DESC, total_sales_paise DESC, item_name COLLATE NOCASE ASC`
      )
      .all(resolved.startIso, resolved.endExclusiveIso) as Array<{
      menu_item_id: string;
      item_name: string;
      category: MenuCategorySlug;
      quantity_sold: number;
      total_sales_paise: number;
    }>;

    const itemBreakdown: SalesReportItemBreakdown[] = itemRows.map((row) => ({
      menuItemId: row.menu_item_id,
      itemName: row.item_name,
      category: row.category,
      quantitySold: row.quantity_sold,
      totalSalesPaise: row.total_sales_paise,
    }));

    const dailyRows = this.db
      .prepare(
        `SELECT
           date(unixepoch(completed_at) + 19800, 'unixepoch') AS date_ist,
           COUNT(*) AS completed_orders_count,
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS total_sales_paise
         FROM orders
         WHERE status = 'completed'
           AND completed_at >= ?
           AND completed_at < ?
         GROUP BY date_ist
         ORDER BY date_ist ASC`
      )
      .all(resolved.startIso, resolved.endExclusiveIso) as Array<{
      date_ist: string;
      completed_orders_count: number;
      total_sales_paise: number;
    }>;

    const creditDailyRows = this.db
      .prepare(
        `SELECT
           date(unixepoch(paid_at) + 19800, 'unixepoch') AS date_ist,
           COALESCE(SUM(amount_paise), 0) AS collected_paise
         FROM credit_payments
         WHERE paid_at >= ? AND paid_at < ?
         GROUP BY date_ist`
      )
      .all(resolved.startIso, resolved.endExclusiveIso) as Array<{
      date_ist: string;
      collected_paise: number;
    }>;

    const dailyMap = new Map(dailyRows.map((r) => [r.date_ist, r]));
    const creditDailyMap = new Map(creditDailyRows.map((r) => [r.date_ist, r.collected_paise]));
    const dailyBreakdown: SalesReportDailyBreakdown[] = enumerateIstDates(
      resolved.fromDate,
      resolved.toDate
    ).map((dateIst) => {
      const hit = dailyMap.get(dateIst);
      const creditCollected = creditDailyMap.get(dateIst) ?? 0;
      return {
        dateIst,
        completedOrdersCount: hit?.completed_orders_count ?? 0,
        totalSalesPaise: (hit?.total_sales_paise ?? 0) + creditCollected,
      };
    });

    let comparison = null;
    if (resolved.previousRange) {
      const prevAgg = this.db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS prev_sales_paise
           FROM orders
           WHERE status = 'completed'
             AND completed_at >= ?
             AND completed_at < ?`
        )
        .get(resolved.previousRange.startIso, resolved.previousRange.endExclusiveIso) as {
        prev_sales_paise: number;
      };

      const prevCreditAgg = this.db
        .prepare(
          `SELECT COALESCE(SUM(amount_paise), 0) AS prev_credit_paise
           FROM credit_payments
           WHERE paid_at >= ? AND paid_at < ?`
        )
        .get(resolved.previousRange.startIso, resolved.previousRange.endExclusiveIso) as {
        prev_credit_paise: number;
      };

      comparison = computeSalesComparison(
        totalSalesIncludingCreditCollectedPaise,
        prevAgg.prev_sales_paise + prevCreditAgg.prev_credit_paise,
        resolved.previousRange.label,
        resolved.previousRange.fromDate,
        resolved.previousRange.toDate
      );
    }

    const averageCompletedOrderPaise =
      orderAgg.paid_orders_count > 0
        ? Math.round(orderAgg.total_sales_paise / orderAgg.paid_orders_count)
        : 0;

    const paymentOrderAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN total_paise ELSE 0 END), 0) AS cash_sales_paise,
           COALESCE(SUM(CASE WHEN payment_method = 'phonepe' THEN total_paise ELSE 0 END), 0) AS phonepe_sales_paise,
           COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN parcel_charge_paise ELSE 0 END), 0) AS cash_parcel_paise,
           COALESCE(SUM(CASE WHEN payment_method = 'phonepe' THEN parcel_charge_paise ELSE 0 END), 0) AS phonepe_parcel_paise
         FROM orders
         WHERE status = 'completed'
           AND completed_at >= ?
           AND completed_at < ?`
      )
      .get(resolved.startIso, resolved.endExclusiveIso) as {
      cash_sales_paise: number;
      phonepe_sales_paise: number;
      cash_parcel_paise: number;
      phonepe_parcel_paise: number;
    };

    const paymentCategoryAgg = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN o.payment_method = 'cash' AND oi.category_snapshot = 'chaat_center' THEN oi.line_total_paise ELSE 0 END), 0) AS cash_chaat_items_paise,
           COALESCE(SUM(CASE WHEN o.payment_method = 'cash' AND oi.category_snapshot = 'cool_drinks' THEN oi.line_total_paise ELSE 0 END), 0) AS cash_drinks_paise,
           COALESCE(SUM(CASE WHEN o.payment_method = 'phonepe' AND oi.category_snapshot = 'chaat_center' THEN oi.line_total_paise ELSE 0 END), 0) AS phonepe_chaat_items_paise,
           COALESCE(SUM(CASE WHEN o.payment_method = 'phonepe' AND oi.category_snapshot = 'cool_drinks' THEN oi.line_total_paise ELSE 0 END), 0) AS phonepe_drinks_paise
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE o.status = 'completed'
           AND o.completed_at >= ?
           AND o.completed_at < ?`
      )
      .get(resolved.startIso, resolved.endExclusiveIso) as {
      cash_chaat_items_paise: number;
      cash_drinks_paise: number;
      phonepe_chaat_items_paise: number;
      phonepe_drinks_paise: number;
    };

    const cashChaatSalesPaise =
      paymentCategoryAgg.cash_chaat_items_paise + paymentOrderAgg.cash_parcel_paise;
    const cashCoolDrinksSalesPaise = paymentCategoryAgg.cash_drinks_paise;
    const phonePeChaatSalesPaise =
      paymentCategoryAgg.phonepe_chaat_items_paise + paymentOrderAgg.phonepe_parcel_paise;
    const phonePeCoolDrinksSalesPaise = paymentCategoryAgg.phonepe_drinks_paise;

    return {
      period: resolved.period,
      label: resolved.label,
      fromDate: resolved.fromDate,
      toDate: resolved.toDate,
      generatedAt: nowDate.toISOString(),
      summary: {
        totalSalesPaise: totalSalesIncludingCreditCollectedPaise,
        completedOrdersCount: orderAgg.completed_orders_count,
        totalItemsSold: categoryAgg.total_items_sold,
        averageCompletedOrderPaise,
        chaatSalesPaise: categoryAgg.chaat_sales_paise,
        coolDrinksSalesPaise: categoryAgg.cool_drinks_sales_paise,
        totalParcelChargePaise: orderAgg.total_parcel_charge_paise,
        cashSalesPaise: paymentOrderAgg.cash_sales_paise + creditPaymentsAgg.cash_collected_paise,
        phonePeSalesPaise:
          paymentOrderAgg.phonepe_sales_paise + creditPaymentsAgg.phonepe_collected_paise,
        cashChaatSalesPaise,
        cashCoolDrinksSalesPaise,
        phonePeChaatSalesPaise,
        phonePeCoolDrinksSalesPaise,
        creditCollectedPaise: creditPaymentsAgg.total_collected_paise,
      },
      comparison,
      itemBreakdown,
      dailyBreakdown,
    };
  }

  async getSalesCalendar(monthYm?: string, nowIso?: string): Promise<SalesCalendarData> {
    const nowDate = nowIso ? new Date(nowIso) : new Date();
    const ym = monthYm?.trim() || getIstDateString(nowDate).slice(0, 7);
    if (!isValidIstMonthString(ym)) {
      throw new AppError("Valid calendar month (YYYY-MM) is required.", 400, "INVALID_MONTH");
    }

    await this.autoCancelExpiredPendingOrders(nowDate.toISOString());

    const monthBounds = getIstMonthBounds(ym);
    const utcBounds = istRangeToUtcBounds(monthBounds.fromDate, monthBounds.toDate);

    const rows = this.db
      .prepare(
        `SELECT
           date(unixepoch(completed_at) + 19800, 'unixepoch') AS date_ist,
           COUNT(*) AS completed_orders_count,
           COALESCE(SUM(CASE WHEN payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS total_sales_paise
         FROM orders
         WHERE status = 'completed'
           AND completed_at >= ?
           AND completed_at < ?
         GROUP BY date_ist
         ORDER BY date_ist ASC`
      )
      .all(utcBounds.startIso, utcBounds.endExclusiveIso) as Array<{
      date_ist: string;
      completed_orders_count: number;
      total_sales_paise: number;
    }>;

    const creditRows = this.db
      .prepare(
        `SELECT
           date(unixepoch(paid_at) + 19800, 'unixepoch') AS date_ist,
           COALESCE(SUM(amount_paise), 0) AS collected_paise
         FROM credit_payments
         WHERE paid_at >= ? AND paid_at < ?
         GROUP BY date_ist`
      )
      .all(utcBounds.startIso, utcBounds.endExclusiveIso) as Array<{
      date_ist: string;
      collected_paise: number;
    }>;

    const byDay = new Map(rows.map((r) => [r.date_ist, r]));
    const creditByDay = new Map(creditRows.map((r) => [r.date_ist, r.collected_paise]));
    let totalCompletedOrders = 0;
    let totalSalesPaise = 0;

    const days: SalesCalendarDay[] = enumerateIstDates(
      monthBounds.fromDate,
      monthBounds.toDate
    ).map((dateIst) => {
      const hit = byDay.get(dateIst);
      const count = hit?.completed_orders_count ?? 0;
      const sales = (hit?.total_sales_paise ?? 0) + (creditByDay.get(dateIst) ?? 0);
      totalCompletedOrders += count;
      totalSalesPaise += sales;
      return {
        dateIst,
        completedOrdersCount: count,
        totalSalesPaise: sales,
      };
    });

    return {
      month: ym,
      monthLabel: formatIstMonthLabel(ym),
      fromDate: monthBounds.fromDate,
      toDate: monthBounds.toDate,
      totalCompletedOrders,
      totalSalesPaise,
      days,
    };
  }

  async searchOrderHistory(filters: OrderHistoryFilters = {}): Promise<OrderHistoryResult> {
    await this.autoCancelExpiredPendingOrders();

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

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    const search = filters.orderNumber?.trim();
    if (search) {
      const escaped = search.toUpperCase().replace(/[\\%_]/g, (m) => `\\${m}`);
      whereClauses.push("UPPER(order_number) LIKE ? ESCAPE '\\'");
      params.push(`%${escaped}%`);
    }

    if (statusFilter === "pending") {
      whereClauses.push("status IN ('pending', 'active')");
    } else if (statusFilter === "completed") {
      whereClauses.push("status = 'completed'");
    } else if (statusFilter === "cancelled") {
      whereClauses.push("status = 'cancelled'");
    }

    if (fromDate) {
      whereClauses.push("created_at >= ?");
      params.push(new Date(`${fromDate}T00:00:00.000+05:30`).toISOString());
    }
    if (toDate) {
      whereClauses.push("created_at < ?");
      params.push(new Date(`${addIstDays(toDate, 1)}T00:00:00.000+05:30`).toISOString());
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

    const summaryRow = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_all,
           COALESCE(SUM(CASE WHEN status IN ('pending', 'active') THEN 1 ELSE 0 END), 0) AS total_pending,
           COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS total_completed,
           COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS total_cancelled,
           COALESCE(SUM(CASE WHEN status = 'completed' AND payment_method <> 'credit' THEN total_paise ELSE 0 END), 0) AS completed_sales_paise
         FROM orders
         ${whereSql}`
      )
      .get(...params) as {
      total_all: number;
      total_pending: number;
      total_completed: number;
      total_cancelled: number;
      completed_sales_paise: number;
    };

    const pageSize = Math.max(1, Math.min(5000, Math.trunc(filters.pageSize ?? 25)));
    const page = Math.max(1, Math.trunc(filters.page ?? 1));
    const offset = (page - 1) * pageSize;

    const idRows = this.db
      .prepare(
        `SELECT id FROM orders
         ${whereSql}
         ORDER BY created_at DESC, order_number DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<{ id: string }>;

    const orders = idRows
      .map((r) => this.getOrderWithItemsById(r.id))
      .filter((o): o is OrderRecord => Boolean(o));

    const summary: OrderHistoryStatusCounts = {
      all: summaryRow.total_all,
      pending: summaryRow.total_pending,
      completed: summaryRow.total_completed,
      cancelled: summaryRow.total_cancelled,
      completedSalesPaise: summaryRow.completed_sales_paise,
    };

    return {
      orders,
      totalCount: summaryRow.total_all,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(summaryRow.total_all / pageSize)),
      summary,
    };
  }

  private mapCreditCustomerRow(row: {
    id: string;
    name: string;
    phone: string | null;
    total_credit_paise: number;
    total_paid_paise: number;
    credit_order_count: number;
    last_order_at: string | null;
    last_payment_at: string | null;
    created_at: string;
    updated_at: string;
  }): CreditCustomerRecord {
    const totalCreditPaise = Number(row.total_credit_paise ?? 0);
    const totalPaidPaise = Number(row.total_paid_paise ?? 0);
    const lastActivityAt =
      row.last_order_at && row.last_payment_at
        ? row.last_order_at > row.last_payment_at
          ? row.last_order_at
          : row.last_payment_at
        : row.last_order_at ?? row.last_payment_at ?? row.updated_at;

    return {
      id: row.id,
      name: row.name,
      phone: row.phone ?? null,
      totalCreditPaise,
      totalPaidPaise,
      balancePaise: Math.max(0, totalCreditPaise - totalPaidPaise),
      creditOrderCount: Number(row.credit_order_count ?? 0),
      lastActivityAt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async listCreditCustomers(search?: string): Promise<{
    customers: CreditCustomerRecord[];
    summary: CreditOverviewSummary;
  }> {
    const nowDate = new Date();
    const dayStartIso = getIstDayStartIso(nowDate);
    const dayEndIso = getNextIstMidnightIso(nowDate);

    const rows = this.db
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.phone,
           c.created_at,
           c.updated_at,
           COALESCE(o.total_credit_paise, 0) AS total_credit_paise,
           COALESCE(o.credit_order_count, 0) AS credit_order_count,
           o.last_order_at AS last_order_at,
           COALESCE(p.total_paid_paise, 0) AS total_paid_paise,
           p.last_payment_at AS last_payment_at
         FROM credit_customers c
         LEFT JOIN (
           SELECT
             credit_customer_id,
             SUM(total_paise) AS total_credit_paise,
             COUNT(*) AS credit_order_count,
             MAX(completed_at) AS last_order_at
           FROM orders
           WHERE status = 'completed'
             AND payment_method = 'credit'
             AND credit_customer_id IS NOT NULL
           GROUP BY credit_customer_id
         ) o ON o.credit_customer_id = c.id
         LEFT JOIN (
           SELECT
             customer_id,
             SUM(amount_paise) AS total_paid_paise,
             MAX(paid_at) AS last_payment_at
           FROM credit_payments
           GROUP BY customer_id
         ) p ON p.customer_id = c.id
         ORDER BY (COALESCE(o.total_credit_paise, 0) - COALESCE(p.total_paid_paise, 0)) DESC,
                  c.name COLLATE NOCASE ASC`
      )
      .all() as Array<{
      id: string;
      name: string;
      phone: string | null;
      total_credit_paise: number;
      total_paid_paise: number;
      credit_order_count: number;
      last_order_at: string | null;
      last_payment_at: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const allCustomers = rows.map((r) => this.mapCreditCustomerRow(r));
    const q = search?.trim().toLowerCase() ?? "";
    const customers = q
      ? allCustomers.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            (c.phone ? c.phone.toLowerCase().includes(q) : false)
        )
      : allCustomers;

    const collectedTodayRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(amount_paise), 0) AS collected_paise
         FROM credit_payments
         WHERE paid_at >= ? AND paid_at < ?`
      )
      .get(dayStartIso, dayEndIso) as { collected_paise: number };

    const totalOutstandingPaise = allCustomers.reduce((sum, c) => sum + c.balancePaise, 0);
    const customersWithBalanceCount = allCustomers.filter((c) => c.balancePaise > 0).length;

    return {
      customers,
      summary: {
        totalOutstandingPaise,
        customersWithBalanceCount,
        totalCustomersCount: allCustomers.length,
        collectedTodayPaise: Number(collectedTodayRow.collected_paise ?? 0),
      },
    };
  }

  async getCreditCustomerDetail(customerId: string): Promise<CreditCustomerDetail> {
    const row = this.db
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.phone,
           c.created_at,
           c.updated_at,
           COALESCE(o.total_credit_paise, 0) AS total_credit_paise,
           COALESCE(o.credit_order_count, 0) AS credit_order_count,
           o.last_order_at AS last_order_at,
           COALESCE(p.total_paid_paise, 0) AS total_paid_paise,
           p.last_payment_at AS last_payment_at
         FROM credit_customers c
         LEFT JOIN (
           SELECT
             credit_customer_id,
             SUM(total_paise) AS total_credit_paise,
             COUNT(*) AS credit_order_count,
             MAX(completed_at) AS last_order_at
           FROM orders
           WHERE status = 'completed'
             AND payment_method = 'credit'
             AND credit_customer_id IS NOT NULL
           GROUP BY credit_customer_id
         ) o ON o.credit_customer_id = c.id
         LEFT JOIN (
           SELECT
             customer_id,
             SUM(amount_paise) AS total_paid_paise,
             MAX(paid_at) AS last_payment_at
           FROM credit_payments
           GROUP BY customer_id
         ) p ON p.customer_id = c.id
         WHERE c.id = ?`
      )
      .get(customerId) as
      | {
          id: string;
          name: string;
          phone: string | null;
          total_credit_paise: number;
          total_paid_paise: number;
          credit_order_count: number;
          last_order_at: string | null;
          last_payment_at: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      throw new AppError("Credit person not found.", 404, "NOT_FOUND");
    }

    const orderIdRows = this.db
      .prepare(
        `SELECT id FROM orders
         WHERE status = 'completed'
           AND payment_method = 'credit'
           AND credit_customer_id = ?
         ORDER BY completed_at DESC, created_at DESC`
      )
      .all(customerId) as Array<{ id: string }>;

    const orders = orderIdRows
      .map((r) => this.getOrderWithItemsById(r.id))
      .filter((o): o is OrderRecord => Boolean(o));

    const paymentRows = this.db
      .prepare(
        `SELECT id, customer_id, amount_paise, payment_method, note, paid_at, created_at
         FROM credit_payments
         WHERE customer_id = ?
         ORDER BY paid_at DESC, created_at DESC`
      )
      .all(customerId) as Array<{
      id: string;
      customer_id: string;
      amount_paise: number;
      payment_method: "cash" | "phonepe";
      note: string | null;
      paid_at: string;
      created_at: string;
    }>;

    const payments: CreditPaymentRecord[] = paymentRows.map((p) => ({
      id: p.id,
      customerId: p.customer_id,
      amountPaise: p.amount_paise,
      paymentMethod: p.payment_method,
      note: p.note ?? null,
      paidAt: p.paid_at,
      createdAt: p.created_at,
    }));

    return {
      customer: this.mapCreditCustomerRow(row),
      orders,
      payments,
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

    const dup = this.db
      .prepare("SELECT id, name FROM credit_customers WHERE normalized_name = ?")
      .get(normalizedName) as { id: string; name: string } | undefined;
    if (dup) {
      throw new AppError(`A person named "${dup.name}" already exists.`, 409, "DUPLICATE_CREDIT_CUSTOMER");
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO credit_customers (id, name, normalized_name, phone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, cleanedName, normalizedName, cleanedPhone, nowIso, nowIso);

    return {
      id,
      name: cleanedName,
      phone: cleanedPhone,
      totalCreditPaise: 0,
      totalPaidPaise: 0,
      balancePaise: 0,
      creditOrderCount: 0,
      lastActivityAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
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

    return this.withImmediateTransaction(() => {
      const existingPayment = this.db
        .prepare(
          `SELECT id, customer_id, amount_paise, payment_method, note, paid_at, created_at
           FROM credit_payments WHERE idempotency_key = ?`
        )
        .get(input.idempotencyKey) as
        | {
            id: string;
            customer_id: string;
            amount_paise: number;
            payment_method: "cash" | "phonepe";
            note: string | null;
            paid_at: string;
            created_at: string;
          }
        | undefined;

      if (existingPayment) {
        const detail = this.getCreditCustomerBalanceSync(existingPayment.customer_id);
        return {
          replayed: true,
          payment: {
            id: existingPayment.id,
            customerId: existingPayment.customer_id,
            amountPaise: existingPayment.amount_paise,
            paymentMethod: existingPayment.payment_method,
            note: existingPayment.note ?? null,
            paidAt: existingPayment.paid_at,
            createdAt: existingPayment.created_at,
          },
          customer: detail,
        };
      }

      const current = this.getCreditCustomerBalanceSync(input.customerId);
      if (current.balancePaise <= 0) {
        throw new AppError(
          `${current.name} has no pending credit balance.`,
          409,
          "NO_PENDING_BALANCE"
        );
      }
      if (amountPaise > current.balancePaise) {
        throw new AppError(
          `Payment exceeds ${current.name}'s pending balance of ₹${(current.balancePaise / 100).toFixed(2)}.`,
          400,
          "PAYMENT_EXCEEDS_BALANCE"
        );
      }

      const paymentId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const note = input.note?.trim() || null;

      this.db
        .prepare(
          `INSERT INTO credit_payments (id, customer_id, amount_paise, payment_method, note, paid_at, idempotency_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          paymentId,
          input.customerId,
          amountPaise,
          input.paymentMethod,
          note,
          nowIso,
          input.idempotencyKey,
          nowIso
        );

      this.db
        .prepare("UPDATE credit_customers SET updated_at = ? WHERE id = ?")
        .run(nowIso, input.customerId);

      const updated = this.getCreditCustomerBalanceSync(input.customerId);
      return {
        replayed: false,
        payment: {
          id: paymentId,
          customerId: input.customerId,
          amountPaise,
          paymentMethod: input.paymentMethod,
          note,
          paidAt: nowIso,
          createdAt: nowIso,
        },
        customer: updated,
      };
    });
  }

  private getCreditCustomerBalanceSync(customerId: string): CreditCustomerRecord {
    const row = this.db
      .prepare(
        `SELECT
           c.id,
           c.name,
           c.phone,
           c.created_at,
           c.updated_at,
           COALESCE(o.total_credit_paise, 0) AS total_credit_paise,
           COALESCE(o.credit_order_count, 0) AS credit_order_count,
           o.last_order_at AS last_order_at,
           COALESCE(p.total_paid_paise, 0) AS total_paid_paise,
           p.last_payment_at AS last_payment_at
         FROM credit_customers c
         LEFT JOIN (
           SELECT
             credit_customer_id,
             SUM(total_paise) AS total_credit_paise,
             COUNT(*) AS credit_order_count,
             MAX(completed_at) AS last_order_at
           FROM orders
           WHERE status = 'completed'
             AND payment_method = 'credit'
             AND credit_customer_id IS NOT NULL
           GROUP BY credit_customer_id
         ) o ON o.credit_customer_id = c.id
         LEFT JOIN (
           SELECT
             customer_id,
             SUM(amount_paise) AS total_paid_paise,
             MAX(paid_at) AS last_payment_at
           FROM credit_payments
           GROUP BY customer_id
         ) p ON p.customer_id = c.id
         WHERE c.id = ?`
      )
      .get(customerId) as
      | {
          id: string;
          name: string;
          phone: string | null;
          total_credit_paise: number;
          total_paid_paise: number;
          credit_order_count: number;
          last_order_at: string | null;
          last_payment_at: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      throw new AppError("Credit person not found.", 404, "NOT_FOUND");
    }
    return this.mapCreditCustomerRow(row);
  }
}
