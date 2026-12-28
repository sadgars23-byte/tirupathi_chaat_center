"use client";

export function assertOnlineForMutation(actionDescription = "save changes"): void {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error(
      `No internet connection. Please reconnect before trying to ${actionDescription} — offline changes are not queued or saved.`
    );
  }
}

/**
 * Performs a server-confirmed JSON mutation (POST/PATCH/PUT/DELETE).
 * - Blocks offline submissions immediately with an explicit connectivity error.
 * - Never queues offline writes or emits optimistic success.
 */
export async function mutateJson<T = Record<string, unknown>>(
  url: string,
  options: {
    method: "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    actionDescription: string;
    onUnauthorized?: () => Promise<void> | void;
  }
): Promise<T> {
  assertOnlineForMutation(options.actionDescription);

  let res: Response;
  try {
    res = await fetch(url, {
      method: options.method,
      headers: options.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new Error(
      `Connection failed while trying to ${options.actionDescription}. Check your internet connection — nothing was queued or modified.`
    );
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    if (!res.ok) {
      throw new Error(
        `Server returned HTTP ${res.status} while trying to ${options.actionDescription}.`
      );
    }
  }

  if (res.status === 401 && options.onUnauthorized) {
    await options.onUnauthorized();
    throw new Error(String(data.error || "Session locked or expired. Please enter PIN again."));
  }

  if (!res.ok) {
    throw new Error(
      String(data.error || `Failed to ${options.actionDescription} (HTTP ${res.status}).`)
    );
  }

  return data as T;
}
