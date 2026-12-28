import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type DatabaseMode = "local" | "supabase";

export interface ServerConfig {
  databaseMode: DatabaseMode;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  supabaseServiceRoleKey: string | null;
  sessionSecret: string;
  initialShopPin: string;
  defaultChaatPricePaise: number;
  defaultCoolDrinkPricePaise: number;
  sqlitePath: string;
}

let cachedConfig: ServerConfig | null = null;

function parsePositiveIntInr(raw: string | undefined, fallbackInr: number): number {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0 && parsed <= 10000) {
    return Math.round(parsed * 100);
  }
  return fallbackInr * 100;
}

function getOrCreateLocalSessionSecret(dataDir: string): string {
  const secretFile = path.join(dataDir, ".session-secret");
  if (fs.existsSync(secretFile)) {
    const existing = fs.readFileSync(secretFile, "utf8").trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(secretFile, generated, { encoding: "utf8", mode: 0o600 });
  return generated;
}

export function getServerConfig(): ServerConfig {
  if (cachedConfig) return cachedConfig;

  const requestedMode = (process.env.DATABASE_MODE ?? "auto").trim().toLowerCase();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || null;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || null;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;

  const hasSupabaseCreds = Boolean(supabaseUrl && supabaseServiceRoleKey);

  let databaseMode: DatabaseMode;
  if (requestedMode === "supabase") {
    if (!hasSupabaseCreds) {
      throw new Error(
        "DATABASE_MODE=supabase requires NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY."
      );
    }
    databaseMode = "supabase";
  } else if (requestedMode === "local") {
    databaseMode = "local";
  } else {
    databaseMode = hasSupabaseCreds ? "supabase" : "local";
  }

  const dataDir = path.join(process.cwd(), ".data");
  const envSecret = process.env.SESSION_SECRET?.trim();
  let sessionSecret: string;

  if (envSecret && envSecret.length >= 16) {
    sessionSecret = envSecret;
  } else if (process.env.NODE_ENV === "production" && databaseMode === "supabase") {
    throw new Error("SESSION_SECRET (min 16 characters) must be configured in production.");
  } else {
    sessionSecret = getOrCreateLocalSessionSecret(dataDir);
  }

  const rawInitialPin = (process.env.INITIAL_SHOP_PIN ?? "1234").trim();
  const initialShopPin = /^\d{4,8}$/.test(rawInitialPin) ? rawInitialPin : "1234";

  cachedConfig = {
    databaseMode,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    sessionSecret,
    initialShopPin,
    defaultChaatPricePaise: parsePositiveIntInr(process.env.CONTROLLED_DEFAULT_CHAAT_PRICE_INR, 50),
    defaultCoolDrinkPricePaise: parsePositiveIntInr(process.env.CONTROLLED_DEFAULT_COOL_DRINK_PRICE_INR, 20),
    sqlitePath: path.join(dataDir, "shop.sqlite"),
  };

  return cachedConfig;
}

export function resetServerConfigCacheForTests(): void {
  cachedConfig = null;
}
