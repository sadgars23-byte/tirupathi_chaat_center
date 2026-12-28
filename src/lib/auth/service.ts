import { AUTH_CONSTANTS } from "@/config/shop";
import {
  generateSessionCookiePayload,
  hashPin,
  hashSessionToken,
  validatePinFormat,
  verifyAndExtractSessionToken,
  verifyPinHash,
} from "@/lib/auth/pin";
import { getDbRepository } from "@/lib/db";
import type { DbRepository, StaffSessionRecord } from "@/lib/db/types";
import { getServerConfig } from "@/lib/env";
import { AppError } from "@/lib/errors";

export interface ActiveSessionContext {
  session: StaffSessionRecord;
  timeoutMinutes: number;
}

const TIMEOUT_CACHE_TTL_MS = 60_000;
const TOUCH_THROTTLE_MS = 60_000;

const globalForAuthCache = globalThis as typeof globalThis & {
  __tccTimeoutCache?: { value: number; expiresAt: number };
};

async function getCachedTimeoutMinutes(repo: DbRepository): Promise<number> {
  const now = Date.now();
  const cached = globalForAuthCache.__tccTimeoutCache;
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  const settings = await repo.getOperationalSettings();
  const value = settings.inactivityTimeoutMinutes || AUTH_CONSTANTS.inactivityTimeoutMinutes;
  globalForAuthCache.__tccTimeoutCache = {
    value,
    expiresAt: now + TIMEOUT_CACHE_TTL_MS,
  };
  return value;
}

export async function resolveSessionFromCookieValue(
  cookieValue: string | undefined,
  options?: { touch?: boolean; forceTouch?: boolean; repo?: DbRepository }
): Promise<ActiveSessionContext | null> {
  if (!cookieValue) return null;

  const config = getServerConfig();
  const rawToken = verifyAndExtractSessionToken(cookieValue, config.sessionSecret);
  if (!rawToken) return null;

  const repo = options?.repo ?? getDbRepository();
  const tokenHash = hashSessionToken(rawToken);
  const session = await repo.getStaffSessionByTokenHash(tokenHash);
  if (!session || !session.isActive || session.revokedAt) {
    return null;
  }

  const nowMs = Date.now();
  const expiresMs = Date.parse(session.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await repo.revokeStaffSession(session.id);
    return null;
  }

  // Only cache timeout for the global singleton repo so isolated test repos stay exact
  const timeoutMinutes = options?.repo
    ? (await repo.getOperationalSettings()).inactivityTimeoutMinutes ||
      AUTH_CONSTANTS.inactivityTimeoutMinutes
    : await getCachedTimeoutMinutes(repo);

  if (options?.touch !== false) {
    const lastActivityMs = Date.parse(session.lastActivityAt);
    const shouldPersistTouch =
      options?.forceTouch === true ||
      Boolean(options?.repo) ||
      !Number.isFinite(lastActivityMs) ||
      nowMs - lastActivityMs >= TOUCH_THROTTLE_MS;

    if (shouldPersistTouch) {
      const newNow = new Date(nowMs).toISOString();
      const newExpiresAt = new Date(nowMs + timeoutMinutes * 60_000).toISOString();
      await repo.touchStaffSession(session.id, newNow, newExpiresAt);
      session.lastActivityAt = newNow;
      session.expiresAt = newExpiresAt;
    }
  }

  return { session, timeoutMinutes };
}

export async function unlockShopWithPin(
  pin: unknown,
  deviceLabel = "Counter Browser",
  repoOverride?: DbRepository
): Promise<{
  cookieValue: string;
  session: StaffSessionRecord;
  timeoutMinutes: number;
}> {
  const pinValidation = validatePinFormat(pin);
  if (!pinValidation.ok) {
    throw new AppError(pinValidation.error, 400, "INVALID_PIN_FORMAT");
  }

  const config = getServerConfig();
  const repo = repoOverride ?? getDbRepository();
  const authConfig = await repo.getOrInitializeAuthConfig(hashPin(config.initialShopPin));

  const nowMs = Date.now();
  if (authConfig.lockedUntil) {
    const lockedUntilMs = Date.parse(authConfig.lockedUntil);
    if (Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs) {
      const waitSeconds = Math.ceil((lockedUntilMs - nowMs) / 1000);
      throw new AppError(
        `Too many incorrect PIN attempts. Try again in ${waitSeconds} second${waitSeconds === 1 ? "" : "s"}.`,
        429,
        "PIN_RATE_LIMITED"
      );
    }
  }

  const isMatch = verifyPinHash(pinValidation.value, authConfig.pinHash);
  if (!isMatch) {
    const nextFailures = authConfig.failedAttempts + 1;
    if (nextFailures >= AUTH_CONSTANTS.maxFailedAttempts) {
      const lockedUntil = new Date(nowMs + AUTH_CONSTANTS.lockoutDurationSeconds * 1000).toISOString();
      await repo.updateAuthFailureState(0, lockedUntil);
      throw new AppError(
        `Incorrect PIN. Too many failed attempts — locked for ${AUTH_CONSTANTS.lockoutDurationSeconds} seconds.`,
        429,
        "PIN_RATE_LIMITED"
      );
    }
    await repo.updateAuthFailureState(nextFailures, null);
    const remaining = AUTH_CONSTANTS.maxFailedAttempts - nextFailures;
    throw new AppError(
      `Incorrect PIN. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining before temporary cooldown.`,
      401,
      "INVALID_PIN"
    );
  }

  if (authConfig.failedAttempts > 0 || authConfig.lockedUntil) {
    await repo.updateAuthFailureState(0, null);
  }

  const settings = await repo.getOperationalSettings();
  const timeoutMinutes = settings.inactivityTimeoutMinutes || AUTH_CONSTANTS.inactivityTimeoutMinutes;
  const expiresAt = new Date(nowMs + timeoutMinutes * 60_000).toISOString();
  const { cookieValue, tokenHash } = generateSessionCookiePayload(config.sessionSecret);

  const safeLabel = deviceLabel.trim().slice(0, 64) || "Counter Browser";
  const session = await repo.createStaffSession({
    tokenHash,
    deviceLabel: safeLabel,
    expiresAt,
  });

  return { cookieValue, session, timeoutMinutes };
}

export async function changeShopPinForSession(
  currentSessionId: string,
  payload: {
    currentPin: unknown;
    newPin: unknown;
    confirmNewPin: unknown;
  },
  repoOverride?: DbRepository
): Promise<{ pinUpdatedAt: string }> {
  const currentCheck = validatePinFormat(payload.currentPin);
  if (!currentCheck.ok) {
    throw new AppError(`Current PIN error: ${currentCheck.error}`, 400, "INVALID_PIN_FORMAT");
  }

  const newCheck = validatePinFormat(payload.newPin);
  if (!newCheck.ok) {
    throw new AppError(`New PIN error: ${newCheck.error}`, 400, "INVALID_PIN_FORMAT");
  }

  const confirmCheck = validatePinFormat(payload.confirmNewPin);
  if (!confirmCheck.ok) {
    throw new AppError(`Confirmation PIN error: ${confirmCheck.error}`, 400, "INVALID_PIN_FORMAT");
  }

  if (newCheck.value !== confirmCheck.value) {
    throw new AppError("New PIN and confirmation PIN do not match.", 400, "PIN_MISMATCH");
  }

  if (currentCheck.value === newCheck.value) {
    throw new AppError("New PIN must be different from the current PIN.", 400, "PIN_UNCHANGED");
  }

  const config = getServerConfig();
  const repo = repoOverride ?? getDbRepository();
  const authConfig = await repo.getOrInitializeAuthConfig(hashPin(config.initialShopPin));

  const currentMatches = verifyPinHash(currentCheck.value, authConfig.pinHash);
  if (!currentMatches) {
    throw new AppError("Current PIN is incorrect.", 401, "INVALID_CURRENT_PIN");
  }

  const updated = await repo.updatePinHash(hashPin(newCheck.value));
  await repo.revokeOtherStaffSessions(currentSessionId);

  return { pinUpdatedAt: updated.pinUpdatedAt };
}
