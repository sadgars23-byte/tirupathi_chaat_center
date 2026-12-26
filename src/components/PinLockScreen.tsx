"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Delete, LockKeyhole, Moon, ShieldCheck, Sun, Unlock } from "lucide-react";
import { AUTH_CONSTANTS, SHOP_BRANDING } from "@/config/shop";
import { useShop } from "@/components/ShopProvider";
import { useTheme } from "@/components/ThemeProvider";

export function PinLockScreen() {
  const { unlockWithPin, lockReason, dbStatus } = useShop();
  const { theme, toggleTheme } = useTheme();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleDigit = useCallback(
    (digit: string) => {
      if (submitting) return;
      setError(null);
      setPin((prev) => (prev.length < AUTH_CONSTANTS.pinMaxLength ? prev + digit : prev));
    },
    [submitting]
  );

  const handleBackspace = useCallback(() => {
    if (submitting) return;
    setError(null);
    setPin((prev) => prev.slice(0, -1));
  }, [submitting]);

  const handleClear = useCallback(() => {
    if (submitting) return;
    setError(null);
    setPin("");
  }, [submitting]);

  const handleSubmit = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (submitting) return;
      if (pin.length < AUTH_CONSTANTS.pinMinLength) {
        setError(`Enter at least ${AUTH_CONSTANTS.pinMinLength} digits.`);
        return;
      }
      setSubmitting(true);
      setError(null);
      const result = await unlockWithPin(pin);
      setSubmitting(false);
      if (!result.ok) {
        setError(result.error ?? "Incorrect PIN.");
        setPin("");
      }
    },
    [pin, submitting, unlockWithPin]
  );

  // Support laptop/desktop keyboard numeric input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === "Escape") {
        e.preventDefault();
        handleClear();
      } else if (e.key === "Enter") {
        e.preventDefault();
        void handleSubmit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDigit, handleBackspace, handleClear, handleSubmit]);

  const digits = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg)] px-4 py-6">
      <div className="fixed top-4 right-4">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label="Toggle light or dark theme"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--text)] shadow-xs hover:bg-[var(--surface-muted)]"
        >
          {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          <span className="hidden sm:inline">{theme === "light" ? "Dark Mode" : "Light Mode"}</span>
        </button>
      </div>

      <div className="w-full max-w-md rounded-3xl border bg-[var(--surface)] p-6 shadow-xl sm:p-8">
        <div className="text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <LockKeyhole className="h-7 w-7" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-[var(--text)]">
            {SHOP_BRANDING.name}
          </h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">{SHOP_BRANDING.subtitle}</p>
        </div>

        {lockReason ? (
          <div className="mt-4 rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-center text-xs font-medium text-[var(--text)]">
            {lockReason}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          <div>
            <label htmlFor="shop-pin-input" className="sr-only">
              Enter Staff PIN
            </label>
            <div className="flex min-h-[58px] items-center justify-center gap-3 rounded-2xl border bg-[var(--bg)] px-4">
              {pin.length === 0 ? (
                <span className="text-sm text-[var(--text-muted)]">
                  Enter {AUTH_CONSTANTS.pinMinLength}–{AUTH_CONSTANTS.pinMaxLength} digit counter PIN
                </span>
              ) : (
                Array.from({ length: pin.length }).map((_, idx) => (
                  <span
                    key={idx}
                    className="h-3.5 w-3.5 rounded-full bg-[var(--accent)] transition-transform"
                  />
                ))
              )}
            </div>
            <input
              id="shop-pin-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => {
                const onlyDigits = e.target.value.replace(/\D/g, "").slice(0, AUTH_CONSTANTS.pinMaxLength);
                setError(null);
                setPin(onlyDigits);
              }}
              placeholder="Or type PIN directly"
              className="mt-2.5 min-h-[44px] w-full rounded-xl border bg-[var(--bg)] px-3.5 text-center text-base tracking-[0.35em] text-[var(--text)] placeholder:tracking-normal placeholder:text-sm focus:outline-2 focus:outline-[var(--accent)]"
            />
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-2.5 text-center text-sm font-medium text-[var(--danger)]"
            >
              {error}
            </div>
          ) : null}

          <div className="grid grid-cols-3 gap-2.5">
            {digits.map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => handleDigit(digit)}
                disabled={submitting}
                className="min-h-[54px] rounded-2xl border bg-[var(--surface-hover)] text-xl font-bold text-[var(--text)] transition active:scale-95 hover:bg-[var(--surface-muted)] disabled:opacity-50"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              onClick={handleClear}
              disabled={submitting || pin.length === 0}
              className="min-h-[54px] rounded-2xl border bg-[var(--surface)] text-sm font-semibold text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--surface-muted)] disabled:opacity-40"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => handleDigit("0")}
              disabled={submitting}
              className="min-h-[54px] rounded-2xl border bg-[var(--surface-hover)] text-xl font-bold text-[var(--text)] transition active:scale-95 hover:bg-[var(--surface-muted)] disabled:opacity-50"
            >
              0
            </button>
            <button
              type="button"
              onClick={handleBackspace}
              disabled={submitting || pin.length === 0}
              aria-label="Delete last digit"
              className="flex min-h-[54px] items-center justify-center rounded-2xl border bg-[var(--surface)] text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--surface-muted)] disabled:opacity-40"
            >
              <Delete className="h-5 w-5" />
            </button>
          </div>

          <button
            type="submit"
            disabled={submitting || pin.length < AUTH_CONSTANTS.pinMinLength}
            className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-6 text-base font-bold text-[var(--accent-text)] shadow-sm transition hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Unlock className="h-5 w-5" />
            {submitting ? "Verifying PIN..." : "Unlock Shop Counter"}
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between border-t pt-4 text-xs text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
            Auto-locks after 30m idle
          </span>
          <span>{dbStatus?.mode === "supabase" ? "Cloud DB" : "Local Dev DB"}</span>
        </div>
      </div>
    </div>
  );
}
