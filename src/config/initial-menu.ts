export type MenuCategorySlug = "chaat_center" | "cool_drinks";

export interface MenuCategoryMeta {
  slug: MenuCategorySlug;
  name: string;
  shortName: string;
  description: string;
  sortOrder: number;
}

export interface InitialMenuSeedItem {
  category: MenuCategorySlug;
  name: string;
  priceInr: number;
}

export const MENU_CATEGORIES: readonly MenuCategoryMeta[] = [
  {
    slug: "chaat_center",
    name: "Chaat Center",
    shortName: "Chaat Center",
    description: "Freshly prepared chaat plates and specialties",
    sortOrder: 1,
  },
  {
    slug: "cool_drinks",
    name: "Cool Drinks",
    shortName: "Cool Drinks",
    description: "Bottled water, juices, energy drinks and tins",
    sortOrder: 2,
  },
] as const;

export const CATEGORY_LABEL_MAP: Record<MenuCategorySlug, string> = {
  chaat_center: "Chaat Center",
  cool_drinks: "Cool Drinks",
};

/**
 * Controlled initial menu items and fixed selling prices.
 * - 26 Chaat Center items from shop rate list
 * - 23 Cool Drinks items from Tirupati_Chaat_and_Beverages_Price_List.xlsx (Beverages Register)
 */
export const INITIAL_MENU_SEED: readonly InitialMenuSeedItem[] = [
  // Chaat Center (26 items)
  { category: "chaat_center", name: "Pani Puri", priceInr: 30 },
  { category: "chaat_center", name: "Masala Puri", priceInr: 35 },
  { category: "chaat_center", name: "Bhel Puri", priceInr: 40 },
  { category: "chaat_center", name: "Sev Puri", priceInr: 40 },
  { category: "chaat_center", name: "Bhel Samosa", priceInr: 50 },
  { category: "chaat_center", name: "Dahi Puri", priceInr: 50 },
  { category: "chaat_center", name: "Gobi Chat", priceInr: 50 },
  { category: "chaat_center", name: "Masala Chat", priceInr: 50 },
  { category: "chaat_center", name: "Samosa Chat", priceInr: 50 },
  { category: "chaat_center", name: "Papad Chat", priceInr: 50 },
  { category: "chaat_center", name: "Cutlet Chat", priceInr: 50 },
  { category: "chaat_center", name: "Tamota Chat", priceInr: 50 },
  { category: "chaat_center", name: "Paneer Chat", priceInr: 60 },
  { category: "chaat_center", name: "Mixed Chat", priceInr: 60 },
  { category: "chaat_center", name: "Baby Corn Chat", priceInr: 60 },
  { category: "chaat_center", name: "Mushroom Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Baby Corn Chat", priceInr: 65 },
  { category: "chaat_center", name: "Dahi Mushroom Chat", priceInr: 65 },
  { category: "chaat_center", name: "Dahi Paneer Chat", priceInr: 65 },
  { category: "chaat_center", name: "Dahi Tamota Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Gobi Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Samosa Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Papad Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Cutlet Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Masala Chat", priceInr: 60 },
  { category: "chaat_center", name: "Dahi Mixed Chat", priceInr: 65 },

  // Cool Drinks (23 items from Beverages Register)
  { category: "cool_drinks", name: "Water Small", priceInr: 10 },
  { category: "cool_drinks", name: "Water Big", priceInr: 20 },
  { category: "cool_drinks", name: "Orange 500 ML", priceInr: 20 },
  { category: "cool_drinks", name: "Power Up 500 ML", priceInr: 20 },
  { category: "cool_drinks", name: "Cola 500 ML", priceInr: 20 },
  { category: "cool_drinks", name: "Lemon 500 ML", priceInr: 20 },
  { category: "cool_drinks", name: "Soda 500 ML", priceInr: 20 },
  { category: "cool_drinks", name: "Mango Small", priceInr: 10 },
  { category: "cool_drinks", name: "Gold", priceInr: 10 },
  { category: "cool_drinks", name: "Gluco Energy", priceInr: 10 },
  { category: "cool_drinks", name: "Nimbo", priceInr: 10 },
  { category: "cool_drinks", name: "Apple", priceInr: 10 },
  { category: "cool_drinks", name: "Jeera", priceInr: 10 },
  { category: "cool_drinks", name: "Lemon", priceInr: 10 },
  { category: "cool_drinks", name: "Orange", priceInr: 10 },
  { category: "cool_drinks", name: "Campa Zero (Tin)", priceInr: 30 },
  { category: "cool_drinks", name: "Gold Boost (Tin)", priceInr: 30 },
  { category: "cool_drinks", name: "Power Up (Tin)", priceInr: 30 },
  { category: "cool_drinks", name: "Sun Crush (Tin)", priceInr: 30 },
  { category: "cool_drinks", name: "Gold Boost Pet", priceInr: 20 },
  { category: "cool_drinks", name: "Power Up Small", priceInr: 10 },
  { category: "cool_drinks", name: "Mango Big", priceInr: 20 },
  { category: "cool_drinks", name: "Campa Energy Berry", priceInr: 10 },
] as const;

export function normalizeMenuItemName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function cleanMenuItemName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export function formatPaiseToInr(pricePaise: number): string {
  const rupees = pricePaise / 100;
  if (pricePaise % 100 === 0) {
    return `₹${rupees.toFixed(0)}`;
  }
  return `₹${rupees.toFixed(2)}`;
}
