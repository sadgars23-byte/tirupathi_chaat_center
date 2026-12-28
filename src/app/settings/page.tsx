"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Database,
  KeyRound,
  Lock,
  Moon,
  Palette,
  Shield,
  Sun,
} from "lucide-react";
import { AUTH_CONSTANTS, SHOP_BRANDING } from "@/config/shop";
import { mutateJson } from "@/lib/client/network";
import type { DatabaseStatusInfo } from "@/lib/db/types";
import { ShopLogo } from "@/components/ShopLogo";
import { useShop } from "@/components/ShopProvider";
import { useTheme } from "@/components/ThemeProvider";
import { useToast } from "@/components/ToastProvider";

export default function SettingsPage() {
  const { lockNow, activeDevices, secondsUntilLock, subscribeSync } = useShop();
  const { theme, setTheme } = useTheme();
  const { showToast } = useToast();

  const [dbStatus, setDbStatus] = useState<DatabaseStatusInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [shopAddress, setShopAddress] = useState("");
  const [phoneNumber1, setPhoneNumber1] = useState("");
  const [phoneNumber2, setPhoneNumber2] = useState("");
  const [shopLogoDataUrl, setShopLogoDataUrl] = useState<string | null>(null);
  const [brandingBusy, setBrandingBusy] = useState(false);

  // Change PIN form state
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmNewPin, setConfirmNewPin] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/settings?passive=1", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setDbStatus(data.dbStatus ?? null);
      setShopAddress(data.settings?.shopAddress ?? "");
      setPhoneNumber1(data.settings?.phoneNumber1 ?? "");
      setPhoneNumber2(data.settings?.phoneNumber2 ?? "");
      setShopLogoDataUrl(data.settings?.shopLogoDataUrl ?? null);
    } catch {
      // Retain previously loaded read-only status when offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    return subscribeSync((event) => {
      if (event.type === "settings:updated") {
        void loadSettings();
      }
    });
  }, [loadSettings, subscribeSync]);

  const handlePinChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinBusy) return;
    setPinError(null);
    setPinSuccess(null);

    const pinRegex = new RegExp(`^\\d{${AUTH_CONSTANTS.pinMinLength},${AUTH_CONSTANTS.pinMaxLength}}$`);
    if (!pinRegex.test(currentPin)) {
      setPinError(`Current PIN must be ${AUTH_CONSTANTS.pinMinLength}–${AUTH_CONSTANTS.pinMaxLength} digits.`);
      return;
    }
    if (!pinRegex.test(newPin)) {
      setPinError(`New PIN must be ${AUTH_CONSTANTS.pinMinLength}–${AUTH_CONSTANTS.pinMaxLength} digits.`);
      return;
    }
    if (newPin !== confirmNewPin) {
      setPinError("New PIN and confirmation PIN do not match.");
      return;
    }
    if (newPin === currentPin) {
      setPinError("New PIN must be different from the current PIN.");
      return;
    }

    setPinBusy(true);
    try {
      const data = await mutateJson<{ message: string }>("/api/auth/pin", {
        method: "POST",
        body: { currentPin, newPin, confirmNewPin },
        actionDescription: "update the shared counter PIN",
        onUnauthorized: () => lockNow("Session expired. Enter PIN to unlock."),
      });
      setCurrentPin("");
      setNewPin("");
      setConfirmNewPin("");
      setPinSuccess(data.message);
      showToast("success", "Shop PIN updated", "Other counter devices will require the new PIN.");
    } catch (err) {
      setPinError(err instanceof Error ? err.message : "Unable to update PIN.");
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* A. Security Settings — Change Shared PIN */}
      <section className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs sm:p-6">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-[var(--accent)]" />
          <h1 className="text-xl font-bold text-[var(--text)]">Security Settings — Shared Counter PIN</h1>
        </div>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          One shared PIN unlocks all shop counter devices. Changing the PIN immediately invalidates
          other active device sessions so staff re-enter the new PIN.
        </p>

        <form onSubmit={handlePinChange} className="mt-5 grid gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="current-pin" className="block text-sm font-semibold text-[var(--text)]">
              Current PIN
            </label>
            <input
              id="current-pin"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              required
              maxLength={AUTH_CONSTANTS.pinMaxLength}
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ""))}
              placeholder="4–8 digits"
              className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
            />
          </div>

          <div>
            <label htmlFor="new-pin" className="block text-sm font-semibold text-[var(--text)]">
              New PIN
            </label>
            <input
              id="new-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              required
              maxLength={AUTH_CONSTANTS.pinMaxLength}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
              placeholder="4–8 digits"
              className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
            />
          </div>

          <div>
            <label htmlFor="confirm-pin" className="block text-sm font-semibold text-[var(--text)]">
              Confirm New PIN
            </label>
            <input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              required
              maxLength={AUTH_CONSTANTS.pinMaxLength}
              value={confirmNewPin}
              onChange={(e) => setConfirmNewPin(e.target.value.replace(/\D/g, ""))}
              placeholder="Re-enter new PIN"
              className="mt-1.5 min-h-[46px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-base text-[var(--text)] focus:outline-2 focus:outline-[var(--accent)]"
            />
          </div>

          {pinError ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--danger)] sm:col-span-3"
            >
              {pinError}
            </div>
          ) : null}

          {pinSuccess ? (
            <div
              role="status"
              className="rounded-xl border border-[var(--success)] bg-[var(--success-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--success)] sm:col-span-3"
            >
              {pinSuccess}
            </div>
          ) : null}

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={pinBusy}
              className="min-h-[46px] rounded-xl bg-[var(--accent)] px-6 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {pinBusy ? "Updating PIN..." : "Update Shared PIN"}
            </button>
          </div>
        </form>
      </section>


      {/* Shop branding */}
      <section className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs sm:p-6">
        <h2 className="text-lg font-bold text-[var(--text)]">Shop Details & Logo</h2>
        <p className="mt-1 text-sm text-[var(--text-muted)]">These details are saved with your shop settings for future receipt and report branding.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-semibold text-[var(--text)]">Phone Number 1
            <input
              type="tel"
              value={phoneNumber1}
              onChange={(e) => setPhoneNumber1(e.target.value)}
              maxLength={20}
              placeholder="Enter primary phone number"
              className="mt-1.5 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 font-normal text-[var(--text)]"
            />
          </label>
          <label className="text-sm font-semibold text-[var(--text)]">Phone Number 2
            <input
              type="tel"
              value={phoneNumber2}
              onChange={(e) => setPhoneNumber2(e.target.value)}
              maxLength={20}
              placeholder="Enter secondary phone number"
              className="mt-1.5 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3 font-normal text-[var(--text)]"
            />
          </label>
          <label className="text-sm font-semibold text-[var(--text)]">Shop address
            <textarea value={shopAddress} onChange={(e) => setShopAddress(e.target.value)} maxLength={300} rows={3} placeholder="Enter shop address" className="mt-1.5 w-full rounded-xl border bg-[var(--bg)] p-3 font-normal" />
          </label>
          <div className="text-sm font-semibold text-[var(--text)]">Shop logo
            <input type="file" accept="image/png,image/jpeg,image/webp" className="mt-2 block w-full text-sm" onChange={(e) => { const f=e.target.files?.[0]; if(!f) return; if(f.size>500*1024){showToast("error","Logo too large","Choose an image smaller than 500 KB."); return;} const r=new FileReader(); r.onload=()=>setShopLogoDataUrl(String(r.result)); r.readAsDataURL(f); }} />
            {shopLogoDataUrl ? <img src={shopLogoDataUrl} alt="Shop logo preview" className="mt-3 h-20 w-20 rounded-xl border bg-white object-contain p-1" /> : null}
            {shopLogoDataUrl ? <button type="button" onClick={() => setShopLogoDataUrl(null)} className="mt-2 text-xs font-semibold text-[var(--danger)]">Remove logo</button> : null}
          </div>
        </div>
        <button type="button" disabled={brandingBusy} onClick={async()=>{setBrandingBusy(true);try{await mutateJson("/api/settings",{method:"PATCH",body:{shopAddress,shopLogoDataUrl,phoneNumber1,phoneNumber2},actionDescription:"save shop details",onUnauthorized:()=>lockNow("Session expired. Enter PIN again.")});showToast("success","Shop details saved","Phone numbers, address, and logo were updated.");}catch(e){showToast("error","Could not save shop details",e instanceof Error?e.message:"Please try again.");}finally{setBrandingBusy(false);}}} className="mt-4 min-h-[44px] rounded-xl bg-[var(--accent)] px-5 text-sm font-bold text-[var(--accent-text)] disabled:opacity-50">{brandingBusy?"Saving...":"Save Shop Details"}</button>
      </section>

      {/* B. Appearance Settings — Light / Dark Mode */}
      <section className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs sm:p-6">
        <div className="flex items-center gap-2.5">
          <Palette className="h-5 w-5 text-[var(--accent)]" />
          <h2 className="text-lg font-bold text-[var(--text)]">Appearance Settings</h2>
        </div>

        <div className="mt-4 flex flex-col justify-between gap-3 rounded-xl border bg-[var(--bg)] p-4 sm:flex-row sm:items-center">
          <div>
            <p className="text-sm font-semibold text-[var(--text)]">Display Theme</p>
            <p className="text-xs text-[var(--text-muted)]">
              Saved on this device and preserved across all pages.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setTheme("light")}
              aria-pressed={theme === "light"}
              className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-semibold ${
                theme === "light"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              <Sun className="h-4 w-4" />
              Light Mode
            </button>
            <button
              type="button"
              onClick={() => setTheme("dark")}
              aria-pressed={theme === "dark"}
              className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-semibold ${
                theme === "dark"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              <Moon className="h-4 w-4" />
              Dark Mode
            </button>
          </div>
        </div>
      </section>

      {/* C. Session Security & D. Read-Only Shop Information */}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs">
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-[var(--success)]" />
            <h2 className="text-base font-bold text-[var(--text)]">Session Security</h2>
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-[var(--text-muted)]">Auto-Lock Policy</dt>
              <dd className="font-semibold">30 min inactivity</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--text-muted)]">Time Remaining</dt>
              <dd className="font-semibold tabular-nums">
                {secondsUntilLock !== null ? `${Math.ceil(secondsUntilLock / 60)} min` : "30 min"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--text-muted)]">Active Sessions</dt>
              <dd className="font-semibold tabular-nums">{activeDevices}</dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => void lockNow("Counter locked manually from Settings.")}
            className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-4 text-sm font-bold text-[var(--danger)] hover:opacity-90"
          >
            <Lock className="h-4 w-4" />
            Lock Counter Now
          </button>
        </div>

        <div className="rounded-2xl border bg-[var(--surface)] p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-5 w-5 text-[var(--accent)]" />
              <h2 className="text-base font-bold text-[var(--text)]">Shop Information (Read-Only)</h2>
            </div>
            <ShopLogo size={36} />
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">Shop Name</dt>
              <dd className="text-right font-semibold">{SHOP_BRANDING.name}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">Address</dt>
              <dd className="text-right font-semibold">{SHOP_BRANDING.address}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">Contact</dt>
              <dd className="text-right font-semibold">
                {phoneNumber1 || phoneNumber2
                  ? [phoneNumber1, phoneNumber2].filter(Boolean).join(" / ")
                  : SHOP_BRANDING.contactNumber}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">Database Engine</dt>
              <dd className="text-right font-semibold">
                {loading ? "Loading..." : dbStatus?.engineLabel ?? "Unavailable while offline"}
              </dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            Shop branding, address, contact details, and menu selling prices are configured during
            development and cannot be edited from the website.
          </p>
        </div>
      </section>
    </div>
  );
}
