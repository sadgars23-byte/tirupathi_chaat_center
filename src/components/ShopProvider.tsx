"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { formatPaiseToInr } from "@/config/initial-menu";
import type { DatabaseStatusInfo } from "@/lib/db/types";
import type { ShopSyncEvent } from "@/lib/realtime/event-bus";
import { shouldNotifyForIncomingEvent } from "@/lib/realtime/notifications";
import { useToast } from "@/components/ToastProvider";

interface SessionState {
  loading: boolean;
  unlocked: boolean;
  sessionId: string | null;
  expiresAt: string | null;
  timeoutMinutes: number;
  activeDevices: number;
  dbStatus: DatabaseStatusInfo | null;
  lockReason: string | null;
  realtimeConnected: boolean;
  secondsUntilLock: number | null;
}

type SyncSubscriber = (event: ShopSyncEvent) => void;

interface ShopContextValue extends SessionState {
  unlockWithPin: (pin: string) => Promise<{ ok: boolean; error?: string }>;
  lockNow: (reason?: string) => Promise<void>;
  refreshSession: (touch?: boolean) => Promise<void>;
  subscribeSync: (fn: SyncSubscriber) => () => void;
}

const ShopContext = createContext<ShopContextValue | null>(null);

export function ShopProvider({ children }: { children: React.ReactNode }) {
  const { showToast } = useToast();
  const [state, setState] = useState<SessionState>({
    loading: true,
    unlocked: false,
    sessionId: null,
    expiresAt: null,
    timeoutMinutes: 30,
    activeDevices: 0,
    dbStatus: null,
    lockReason: null,
    realtimeConnected: false,
    secondsUntilLock: null,
  });

  const subscribersRef = useRef<Set<SyncSubscriber>>(new Set());
  const sessionIdRef = useRef<string | null>(null);
  const seenSyncEventIdsRef = useRef<Set<string>>(new Set());
  const seenNotifyEventIdsRef = useRef<Set<string>>(new Set());
  const lastActivityPingRef = useRef<number>(0);
  const supabaseChannelRef = useRef<RealtimeChannel | null>(null);
  const supabaseCfgRef = useRef<{ url: string; anonKey: string } | null>(null);

  useEffect(() => {
    sessionIdRef.current = state.sessionId;
  }, [state.sessionId]);

  const notifySyncSubscribers = useCallback(
    (event: ShopSyncEvent) => {
      if (event.eventId) {
        if (seenSyncEventIdsRef.current.has(event.eventId)) {
          return;
        }
        seenSyncEventIdsRef.current.add(event.eventId);
        if (seenSyncEventIdsRef.current.size > 200) {
          const oldest = seenSyncEventIdsRef.current.values().next().value;
          if (oldest) seenSyncEventIdsRef.current.delete(oldest);
        }
      }

      // Visual-only notification on OTHER devices when a new order is created
      if (shouldNotifyForIncomingEvent(event, sessionIdRef.current, seenNotifyEventIdsRef.current)) {
        const orderLabel = event.orderNumber ?? "New Order";
        const totalLabel =
          typeof event.totalPaise === "number" ? ` (${formatPaiseToInr(event.totalPaise)})` : "";
        showToast(
          "info",
          `New Order Received: ${orderLabel}`,
          `Created on another counter device${totalLabel}.`
        );
      }

      for (const sub of subscribersRef.current) {
        try {
          sub(event);
        } catch {
          // Ignore subscriber failures
        }
      }
    },
    [showToast]
  );

  const subscribeSync = useCallback((fn: SyncSubscriber) => {
    subscribersRef.current.add(fn);
    return () => {
      subscribersRef.current.delete(fn);
    };
  }, []);

  const refreshSession = useCallback(async (touch = false) => {
    try {
      const res = await fetch(`/api/auth/session${touch ? "" : "?passive=1"}`, {
        cache: "no-store",
      });
      const data = await res.json();
      supabaseCfgRef.current = data.supabaseRealtimeConfig ?? null;

      if (data.unlocked) {
        const expMs = Date.parse(data.expiresAt);
        const secs = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - Date.now()) / 1000)) : null;
        setState((prev) => ({
          ...prev,
          loading: false,
          unlocked: true,
          sessionId: data.sessionId ?? null,
          expiresAt: data.expiresAt ?? null,
          timeoutMinutes: data.timeoutMinutes ?? 30,
          activeDevices: data.activeDevices ?? 1,
          dbStatus: data.dbStatus ?? null,
          lockReason: null,
          secondsUntilLock: secs,
        }));
      } else {
        setState((prev) => ({
          ...prev,
          loading: false,
          unlocked: false,
          sessionId: null,
          expiresAt: null,
          timeoutMinutes: data.timeoutMinutes ?? 30,
          activeDevices: 0,
          dbStatus: data.dbStatus ?? null,
          realtimeConnected: false,
          secondsUntilLock: null,
          lockReason: prev.unlocked
            ? prev.lockReason ?? "Session expired or locked."
            : prev.lockReason,
        }));
      }
    } catch {
      setState((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    void refreshSession(false);
  }, [refreshSession]);

  const lockNow = useCallback(
    async (reason?: string) => {
      try {
        await fetch("/api/auth/lock", { method: "POST" });
      } catch {
        // Proceed with local lock state even if network failed
      }
      setState((prev) => ({
        ...prev,
        unlocked: false,
        sessionId: null,
        expiresAt: null,
        secondsUntilLock: null,
        realtimeConnected: false,
        lockReason: reason ?? "Counter locked.",
      }));
    },
    []
  );

  const unlockWithPin = useCallback(
    async (pin: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/auth/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin }),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, error: data.error || "Unable to unlock with PIN." };
        }
        await refreshSession(false);
        showToast("success", "Counter unlocked", "Session active with 30-minute auto-lock.");
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while checking PIN. Check server connection." };
      }
    },
    [refreshSession, showToast]
  );

  // Track genuine user activity to keep the 30-minute sliding inactivity timer fresh
  useEffect(() => {
    if (!state.unlocked) return;

    const recordActivity = (e?: Event) => {
      if (e && !e.isTrusted) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastActivityPingRef.current < 45_000) {
        return;
      }
      lastActivityPingRef.current = now;
      void fetch("/api/auth/activity", { method: "POST" })
        .then(async (res) => {
          if (res.status === 401) {
            await lockNow("Session automatically locked after 30 minutes of inactivity.");
            return;
          }
          if (res.ok) {
            const data = await res.json();
            if (data.expiresAt) {
              const secs = Math.max(0, Math.floor((Date.parse(data.expiresAt) - Date.now()) / 1000));
              setState((prev) => ({
                ...prev,
                expiresAt: data.expiresAt,
                secondsUntilLock: secs,
              }));
            }
          }
        })
        .catch(() => {
          // Preserve cached view if momentarily offline without resetting server expiry
        });
    };

    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "touchstart"];
    for (const evt of events) {
      window.addEventListener(evt, recordActivity, { passive: true });
    }

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void refreshSession(false);
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, recordActivity);
      }
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [state.unlocked, lockNow, refreshSession]);

  // Countdown timer that locks immediately when 30 minutes of inactivity elapse
  useEffect(() => {
    if (!state.unlocked || !state.expiresAt) return;

    const tick = () => {
      const expMs = Date.parse(state.expiresAt!);
      if (!Number.isFinite(expMs)) return;
      const remainingSeconds = Math.max(0, Math.floor((expMs - Date.now()) / 1000));
      setState((prev) => ({ ...prev, secondsUntilLock: remainingSeconds }));
      if (remainingSeconds <= 0) {
        void lockNow("Automatically locked after 30 minutes of inactivity.");
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [state.unlocked, state.expiresAt, lockNow]);

  // Real-time multi-device event stream (SSE + optional Supabase Realtime Broadcast)
  useEffect(() => {
    if (!state.unlocked) return;

    const es = new EventSource("/api/events");

    es.onopen = () => {
      setState((prev) => ({ ...prev, realtimeConnected: true }));
    };

    es.addEventListener("shop_sync", (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent).data) as ShopSyncEvent;
        if (parsed.type === "connected") {
          setState((prev) => ({ ...prev, realtimeConnected: true }));
          return;
        }
        if (parsed.type === "auth:pin_changed") {
          void refreshSession(false);
          return;
        }
        notifySyncSubscribers(parsed);
      } catch {
        // Ignore malformed frame
      }
    });

    es.onerror = () => {
      setState((prev) => ({ ...prev, realtimeConnected: false }));
    };

    // If Supabase public Realtime config exists, also subscribe to broadcast channel
    const supaCfg = supabaseCfgRef.current;
    if (supaCfg?.url && supaCfg?.anonKey) {
      const supaClient = createClient(supaCfg.url, supaCfg.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const channel = supaClient
        .channel("tcc_shop_sync")
        .on("broadcast", { event: "shop_sync" }, (payload) => {
          const event = payload.payload as ShopSyncEvent;
          if (event?.type === "auth:pin_changed") {
            void refreshSession(false);
            return;
          }
          if (event?.type) {
            notifySyncSubscribers(event);
          }
        })
        .subscribe();
      supabaseChannelRef.current = channel;
    }

    return () => {
      es.close();
      if (supabaseChannelRef.current) {
        void supabaseChannelRef.current.unsubscribe();
        supabaseChannelRef.current = null;
      }
    };
  }, [state.unlocked, notifySyncSubscribers, refreshSession]);

  return (
    <ShopContext.Provider
      value={{
        ...state,
        unlockWithPin,
        lockNow,
        refreshSession,
        subscribeSync,
      }}
    >
      {children}
    </ShopContext.Provider>
  );
}

export function useShop(): ShopContextValue {
  const ctx = useContext(ShopContext);
  if (!ctx) {
    throw new Error("useShop must be used inside ShopProvider");
  }
  return ctx;
}
