import crypto from "node:crypto";
import { AUTH_CONSTANTS } from "@/config/shop";

export function validatePinFormat(pin: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof pin !== "string") {
    return { ok: false, error: "PIN must be a string of digits." };
  }
  const trimmed = pin.trim();
  const pattern = new RegExp(`^\\d{${AUTH_CONSTANTS.pinMinLength},${AUTH_CONSTANTS.pinMaxLength}}$`);
  if (!pattern.test(trimmed)) {
    return {
      ok: false,
      error: `PIN must be ${AUTH_CONSTANTS.pinMinLength} to ${AUTH_CONSTANTS.pinMaxLength} numeric digits.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pin, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPinHash(pin: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  try {
    const derived = crypto.scryptSync(pin, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function signSessionToken(rawToken: string, secret: string): string {
  const signature = crypto.createHmac("sha256", secret).update(rawToken).digest("base64url");
  return `${rawToken}.${signature}`;
}

export function verifyAndExtractSessionToken(cookieValue: string, secret: string): string | null {
  const dotIndex = cookieValue.indexOf(".");
  if (dotIndex <= 0) {
    return null;
  }
  const rawToken = cookieValue.slice(0, dotIndex);
  const providedSig = cookieValue.slice(dotIndex + 1);
  if (!rawToken || !providedSig) {
    return null;
  }
  const expectedSig = crypto.createHmac("sha256", secret).update(rawToken).digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return rawToken;
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateSessionCookiePayload(secret: string): {
  cookieValue: string;
  tokenHash: string;
} {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return {
    cookieValue: signSessionToken(rawToken, secret),
    tokenHash: hashSessionToken(rawToken),
  };
}
