import { createClient } from "@supabase/supabase-js";
import { getServerConfig } from "@/lib/env";

export type ShopSyncEventType =
  | "connected"
  | "menu:created"
  | "menu:updated"
  | "menu:status_changed"
  | "stock:updated"
  | "order:created"
  | "order:updated"
  | "order:completed"
  | "order:cancelled"
  | "order:reopened"
  | "settings:updated"
  | "auth:pin_changed";

export interface ShopSyncEvent {
  eventId: string;
  type: ShopSyncEventType;
  entityId?: string;
  category?: string;
  originSessionId?: string;
  orderNumber?: string;
  totalPaise?: number;
  timestamp: string;
}

type SyncListener = (event: ShopSyncEvent) => void;

interface GlobalEventStore {
  listeners: Set<SyncListener>;
}

const globalForBus = globalThis as typeof globalThis & {
  __tccEventBus?: GlobalEventStore;
};

function getStore(): GlobalEventStore {
  if (!globalForBus.__tccEventBus) {
    globalForBus.__tccEventBus = {
      listeners: new Set<SyncListener>(),
    };
  }
  return globalForBus.__tccEventBus;
}

export function subscribeShopEvents(listener: SyncListener): () => void {
  const store = getStore();
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

export function emitShopSyncEvent(
  type: ShopSyncEventType,
  meta?: {
    entityId?: string;
    category?: string;
    originSessionId?: string;
    orderNumber?: string;
    totalPaise?: number;
  }
): ShopSyncEvent {
  const event: ShopSyncEvent = {
    eventId: crypto.randomUUID(),
    type,
    entityId: meta?.entityId,
    category: meta?.category,
    originSessionId: meta?.originSessionId,
    orderNumber: meta?.orderNumber,
    totalPaise: meta?.totalPaise,
    timestamp: new Date().toISOString(),
  };

  for (const listener of getStore().listeners) {
    try {
      listener(event);
    } catch {
      // Ignore individual closed listener failures
    }
  }

  void broadcastToSupabaseIfConfigured(event);
  return event;
}

async function broadcastToSupabaseIfConfigured(event: ShopSyncEvent): Promise<void> {
  try {
    const config = getServerConfig();
    if (config.databaseMode !== "supabase" || !config.supabaseUrl || !config.supabaseServiceRoleKey) {
      return;
    }
    const client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await client.channel("tcc_shop_sync").httpSend("shop_sync", event);
  } catch {
    // Non-fatal: local SSE listeners and client fallback still receive updates
  }
}
