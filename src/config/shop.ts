/**
 * Hardcoded Shop Branding & Core Constants
 * Per business rules, shop branding is configured during development
 * and is NOT editable through the website Settings page.
 */
/**
 * Hardcoded Shop Branding & Core Constants
 * Per business rules, shop branding is configured during development
 * and is NOT editable through the website Settings page.
 */
export const SHOP_BRANDING = {
  name: "Tirupati Chaat Centre",
  shortName: "Tirupati Chaat",
  subtitle: "Chaat Center & Cool Drinks",
  tagline: "Crispy • Chatpata • Delicious",
  address: "Tirupati, Andhra Pradesh",
  contactNumber: "Counter Desk (Set SHOP_CONTACT_NUMBER)",
  monogram: "TCC",
  currencyCode: "INR",
  currencySymbol: "₹",
  locale: "en-IN",
  timeZone: "Asia/Kolkata",
} as const;

export interface ResolvedShopBranding {
  name: string;
  subtitle: string;
  tagline: string;
  address: string;
  contactNumber: string;
  monogram: string;
}

/**
 * Server-side branding resolver allowing deployment environment overrides
 * without exposing any website UI branding editor.
 */
export function getConfiguredShopBranding(): ResolvedShopBranding {
  const envAddress = process.env.SHOP_ADDRESS?.trim();
  const envContact = process.env.SHOP_CONTACT_NUMBER?.trim();
  return {
    name: SHOP_BRANDING.name,
    subtitle: SHOP_BRANDING.subtitle,
    tagline: SHOP_BRANDING.tagline,
    address: envAddress && envAddress.length > 0 ? envAddress : SHOP_BRANDING.address,
    contactNumber:
      envContact && envContact.length > 0 ? envContact : SHOP_BRANDING.contactNumber,
    monogram: SHOP_BRANDING.monogram,
  };
}

export const AUTH_CONSTANTS = {
  inactivityTimeoutMinutes: 30,
  inactivityTimeoutMs: 30 * 60 * 1000,
  sessionCookieName: "tcc_staff_session",
  pinMinLength: 4,
  pinMaxLength: 8,
  maxFailedAttempts: 5,
  lockoutDurationSeconds: 60,
} as const;
