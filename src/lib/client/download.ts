"use client";

import { assertOnlineForMutation } from "@/lib/client/network";

export interface AuthenticatedDownloadResult {
  filename: string;
}

function parseFilenameFromDisposition(headerValue: string | null, fallback: string): string {
  if (headerValue) {
    const match = /filename="([^"]+)"/i.exec(headerValue);
    if (match?.[1]) {
      return match[1];
    }
  }
  return fallback;
}

/**
 * Fetches an authenticated file download endpoint cleanly, detects 401 expiry or JSON errors,
 * and triggers a cross-browser download (compatible with Android Chrome and desktop browsers).
 */
export async function downloadAuthenticatedFile(options: {
  url: string;
  fallbackFilename: string;
  expectedMimeSubstring: string;
  onUnauthorized?: () => Promise<void> | void;
}): Promise<AuthenticatedDownloadResult | null> {
  assertOnlineForMutation("download this file");

  let res: Response;
  try {
    res = await fetch(options.url, {
      method: "GET",
      cache: "no-store",
    });
  } catch {
    throw new Error("No internet connection or server unreachable. Connect before downloading.");
  }

  if (!res.ok) {
    let message = `Unable to generate file (HTTP ${res.status}).`;
    try {
      const payload = await res.json();
      if (payload?.error) {
        message = String(payload.error);
      }
    } catch {
      // Non-JSON response
    }

    if (res.status === 401 && options.onUnauthorized) {
      await options.onUnauthorized();
      return null;
    }
    throw new Error(message);
  }

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes(options.expectedMimeSubstring.toLowerCase())) {
    throw new Error("Server returned an unexpected file format.");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new Error("Downloaded file was empty.");
  }

  const filename = parseFilenameFromDisposition(
    res.headers.get("content-disposition"),
    options.fallbackFilename
  );

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();

  window.setTimeout(() => {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    URL.revokeObjectURL(objectUrl);
  }, 1500);

  return { filename };
}
