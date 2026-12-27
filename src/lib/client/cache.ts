"use client";

const CACHE_PREFIX = "tcc_cache_v1:";

interface CacheEntry<T> {
  data: T;
  updatedAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();

function storageKey(key: string): string {
  return `${CACHE_PREFIX}${key}`;
}

/**
 * Reads a cached value synchronously from memory first, falling back to
 * localStorage so pages render immediately across both tab switches and reloads.
 */
export function readCache<T>(key: string): T | null {
  const mem = memoryCache.get(key);
  if (mem !== undefined) {
    return mem.data as T;
  }

  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
      return null;
    }
    memoryCache.set(key, parsed as CacheEntry<unknown>);
    return parsed.data;
  } catch {
    return null;
  }
}

/**
 * Writes a value to both the in-memory cache and localStorage.
 * Storage errors (private browsing, quota exceeded) are safely ignored.
 */
export function writeCache<T>(key: string, data: T): void {
  const entry: CacheEntry<T> = {
    data,
    updatedAt: Date.now(),
  };
  memoryCache.set(key, entry as CacheEntry<unknown>);

  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(storageKey(key), JSON.stringify(entry));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * Removes cached entries matching a key prefix from memory and localStorage.
 */
export function clearCacheByPrefix(prefix: string): void {
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }

  if (typeof window === "undefined") {
    return;
  }

  try {
    const fullPrefix = storageKey(prefix);
    const toDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(fullPrefix)) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Clears all app data caches from memory and localStorage.
 */
export function clearAllClientCache(): void {
  clearCacheByPrefix("");
}
