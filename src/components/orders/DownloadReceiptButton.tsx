"use client";

import React, { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { downloadAuthenticatedFile } from "@/lib/client/download";
import { getReceiptFilename } from "@/lib/orders/receipt";
import { useShop } from "@/components/ShopProvider";
import { useToast } from "@/components/ToastProvider";

interface DownloadReceiptButtonProps {
  orderId: string;
  orderNumber: string;
  variant?: "outline" | "banner";
  fullWidth?: boolean;
  className?: string;
}

export function DownloadReceiptButton({
  orderId,
  orderNumber,
  variant = "outline",
  fullWidth = false,
  className = "",
}: DownloadReceiptButtonProps) {
  const { lockNow } = useShop();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const handleDownload = async () => {
    if (busy) return;
    setBusy(true);
    setInlineError(null);

    try {
      const result = await downloadAuthenticatedFile({
        url: `/api/orders/${encodeURIComponent(orderId)}/receipt`,
        fallbackFilename: getReceiptFilename(orderNumber),
        expectedMimeSubstring: "application/pdf",
        onUnauthorized: () =>
          lockNow("Session locked. Please re-enter PIN to download receipts."),
      });
      if (result) {
        showToast("success", "Receipt downloaded", result.filename);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to download PDF receipt. Please try again.";
      setInlineError(message);
      showToast("error", "Receipt download failed", message);
    } finally {
      setBusy(false);
    }
  };

  const baseClasses =
    variant === "banner"
      ? "inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-text)] shadow-xs transition hover:bg-[var(--accent-hover)] disabled:opacity-60 sm:text-sm"
      : "inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] transition hover:bg-[var(--surface-muted)] disabled:opacity-60";

  return (
    <div className={fullWidth ? "w-full" : "inline-flex flex-col"}>
      <button
        type="button"
        onClick={() => void handleDownload()}
        disabled={busy}
        aria-busy={busy}
        className={`${baseClasses} ${fullWidth ? "w-full" : ""} ${className}`.trim()}
      >
        {busy ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Generating PDF...</span>
          </>
        ) : (
          <>
            <Download className="h-4 w-4" />
            <span>Download PDF</span>
          </>
        )}
      </button>
      {inlineError ? (
        <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--danger)]">
          {inlineError}
        </p>
      ) : null}
    </div>
  );
}
