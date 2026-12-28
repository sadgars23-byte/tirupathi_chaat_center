"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Boxes,
  CheckCircle2,
  ClipboardList,
  Clock,
  Flame,
  History,
  LayoutDashboard,
  Lock,
  Menu,
  Moon,
  PlusCircle,
  Settings,
  Sun,
  UtensilsCrossed,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { NAV_GROUPS, NAV_ROUTES, type NavRouteItem } from "@/config/navigation";
import { SHOP_BRANDING } from "@/config/shop";
import { PinLockScreen } from "@/components/PinLockScreen";
import { ShopLogo } from "@/components/ShopLogo";
import { useShop } from "@/components/ShopProvider";
import { useTheme } from "@/components/ThemeProvider";

function getNavIcon(href: string) {
  switch (href) {
    case "/":
      return LayoutDashboard;
    case "/orders/new":
      return PlusCircle;
    case "/orders/active":
      return Flame;
    case "/credits":
      return Wallet;
    case "/orders/completed":
      return CheckCircle2;
    case "/orders/cancelled":
      return XCircle;
    case "/orders/history":
      return History;
    case "/menu":
      return UtensilsCrossed;
    case "/stock":
      return Boxes;
    case "/reports":
      return BarChart3;
    case "/settings":
      return Settings;
    default:
      return ClipboardList;
  }
}

function formatCountdown(seconds: number | null): string {
  if (seconds === null) return "30:00";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    loading,
    unlocked,
    lockNow,
    secondsUntilLock,
    dbStatus,
  } = useShop();
  const { theme, toggleTheme } = useTheme();
  const [drawerOpen, setDrawerOpen] = useState(false);

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--bg)] p-6">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--border)] border-t-[var(--accent)]" />
        <p className="text-sm font-medium text-[var(--text-muted)]">
          Loading {SHOP_BRANDING.name}...
        </p>
      </div>
    );
  }

  if (!unlocked) {
    return <PinLockScreen />;
  }

  const currentRoute =
    NAV_ROUTES.find((item) => item.href === pathname) ?? NAV_ROUTES[0];
  const mobilePrimaryRoutes = NAV_ROUTES.filter((r) => r.mobilePrimary);
  const lowTimeWarning = secondsUntilLock !== null && secondsUntilLock <= 120;

  const renderNavItem = (item: NavRouteItem, onNavigate?: () => void) => {
    const Icon = getNavIcon(item.href);
    const active = pathname === item.href;

    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        className={`flex min-h-[44px] items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition ${
          active
            ? "bg-[var(--accent)] text-[var(--accent-text)] shadow-xs"
            : "text-[var(--text)] hover:bg-[var(--surface-muted)]"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon className="h-4 w-4 shrink-0" />
          <span className="truncate">{item.label}</span>
        </span>
        {item.phaseLabel ? (
          <span
            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
              active
                ? "bg-white/20 text-white"
                : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
            }`}
          >
            {item.phaseLabel}
          </span>
        ) : null}
      </Link>
    );
  };

  return (
    <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text)]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-68 shrink-0 flex-col border-r bg-[var(--surface)] lg:flex">
        <div className="border-b px-5 py-4">
          <Link href="/" className="flex items-center gap-3">
            <ShopLogo size={36} />
            <div className="min-w-0">
              <p className="truncate text-base font-bold tracking-tight text-[var(--text)]">
                {SHOP_BRANDING.name}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">{SHOP_BRANDING.subtitle}</p>
            </div>
          </Link>
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Primary Navigation">
          {NAV_GROUPS.map((group) => (
            <div key={group}>
              <p className="mb-1.5 px-3 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {group}
              </p>
              <div className="space-y-1">
                {NAV_ROUTES.filter((r) => r.group === group).map((r) => renderNavItem(r))}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t p-3 text-xs text-[var(--text-muted)]">
          <div className="rounded-xl bg-[var(--bg)] px-3 py-2.5">
            <p className="font-semibold text-[var(--text)]">
              {dbStatus?.mode === "supabase" ? "Supabase Cloud DB" : "Local SQLite Dev DB"}
            </p>
            <p className="mt-0.5 text-[11px]">{dbStatus?.realtimeMode ?? "Live Sync Ready"}</p>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-black/55 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r bg-[var(--surface)] shadow-2xl">
            <div className="flex items-center justify-between border-b px-4 py-3.5">
              <div>
                <p className="text-base font-bold text-[var(--text)]">{SHOP_BRANDING.name}</p>
                <p className="text-xs text-[var(--text-muted)]">{SHOP_BRANDING.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-11 w-11 items-center justify-center rounded-xl hover:bg-[var(--surface-muted)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Mobile Navigation">
              {NAV_GROUPS.map((group) => (
                <div key={group}>
                  <p className="mb-1.5 px-3 text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    {group}
                  </p>
                  <div className="space-y-1">
                    {NAV_ROUTES.filter((r) => r.group === group).map((r) =>
                      renderNavItem(r, () => setDrawerOpen(false))
                    )}
                  </div>
                </div>
              ))}
            </nav>
          </aside>
        </div>
      ) : null}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b bg-[var(--surface)]/95 px-3 backdrop-blur-sm sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-muted)] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-base font-bold text-[var(--text)] sm:text-lg">
                {currentRoute.label}
              </p>
              <p className="hidden truncate text-xs text-[var(--text-muted)] sm:block">
                {currentRoute.description}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* 30-min inactivity countdown */}
            <div
              title="Automatic counter lock countdown after inactivity"
              className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-semibold tabular-nums ${
                lowTimeWarning
                  ? "border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]"
                  : "bg-[var(--bg)] text-[var(--text-muted)]"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{formatCountdown(secondsUntilLock)}</span>
            </div>

            {/* Theme toggle */}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle light or dark theme"
              className="flex h-11 w-11 items-center justify-center rounded-xl border bg-[var(--bg)] text-[var(--text)] hover:bg-[var(--surface-muted)]"
            >
              {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>

            {/* Instant Lock */}
            <button
              type="button"
              onClick={() => void lockNow("Counter locked by staff.")}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border bg-[var(--bg)] px-3 text-sm font-semibold text-[var(--text)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
            >
              <Lock className="h-4 w-4" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-3 py-4 pb-24 sm:px-6 sm:py-6 lg:pb-8">{children}</main>
      </div>

      {/* Mobile Bottom Quick Navigation */}
      <nav
        aria-label="Quick Mobile Navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t bg-[var(--surface)]/95 backdrop-blur-sm lg:hidden"
      >
        {mobilePrimaryRoutes.map((item) => {
          const Icon = getNavIcon(item.href);
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex min-h-[58px] flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium ${
                active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="truncate">{item.shortLabel}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="flex min-h-[58px] flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium text-[var(--text-muted)]"
        >
          <Menu className="h-5 w-5" />
          <span>All Pages</span>
        </button>
      </nav>
    </div>
  );
}
