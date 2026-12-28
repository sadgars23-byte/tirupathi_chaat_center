export type NavGroup = "Counter" | "Orders" | "Catalog & Stock" | "Administration";

export interface NavRouteItem {
  href: string;
  label: string;
  shortLabel: string;
  group: NavGroup;
  description: string;
  phaseLabel?: string;
  implemented: boolean;
  mobilePrimary?: boolean;
}

export const NAV_ROUTES: readonly NavRouteItem[] = [
  {
    href: "/",
    label: "Dashboard",
    shortLabel: "Home",
    group: "Counter",
    description: "Live counter overview, menu counts, and system health",
    implemented: true,
    mobilePrimary: true,
  },
  {
    href: "/orders/new",
    label: "New Order",
    shortLabel: "New Order",
    group: "Counter",
    description: "Quick billing screen for Chaat Center and Cool Drinks",
    implemented: true,
    mobilePrimary: true,
  },
  {
    href: "/orders/active",
    label: "Active Orders",
    shortLabel: "Active",
    group: "Orders",
    description: "Pending order cards with live waiting time, editing, completion, and cancel",
    implemented: true,
    mobilePrimary: true,
  },
  {
    href: "/credits",
    label: "Credits (Pay Later)",
    shortLabel: "Credits",
    group: "Orders",
    description: "Manage customer credit balances, credit orders, and record partial or full payments",
    implemented: true,
  },
  {
    href: "/orders/completed",
    label: "Completed Orders",
    shortLabel: "Completed",
    group: "Orders",
    description: "Completed counter orders with safe stock-checked reopen",
    implemented: true,
  },
  {
    href: "/orders/cancelled",
    label: "Cancelled Orders",
    shortLabel: "Cancelled",
    group: "Orders",
    description: "Manual and automatic midnight cancelled orders log",
    implemented: true,
  },
  {
    href: "/orders/history",
    label: "Order History",
    shortLabel: "History",
    group: "Orders",
    description: "Searchable historical order records table and exports",
    implemented: true,
  },
  {
    href: "/menu",
    label: "Menu Management",
    shortLabel: "Menu",
    group: "Catalog & Stock",
    description: "Manage Chaat Center & Cool Drinks items, status, and categories",
    implemented: true,
    mobilePrimary: true,
  },
  {
    href: "/stock",
    label: "Stock Management",
    shortLabel: "Stock",
    group: "Catalog & Stock",
    description: "Manage Cool Drinks inventory, stock corrections, and movement history",
    implemented: true,
  },
  {
    href: "/reports",
    label: "Sales Reports",
    shortLabel: "Reports",
    group: "Administration",
    description: "Daily, weekly, monthly, custom reports, calendar, and exports",
    implemented: true,
  },
  {
    href: "/settings",
    label: "Settings",
    shortLabel: "Settings",
    group: "Administration",
    description: "Shared PIN change, session lock, and operational preferences",
    implemented: true,
  },
] as const;

export const NAV_GROUPS: readonly NavGroup[] = [
  "Counter",
  "Orders",
  "Catalog & Stock",
  "Administration",
];
