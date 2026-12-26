import { CATEGORY_LABEL_MAP } from "@/config/initial-menu";
import { getConfiguredShopBranding, type ResolvedShopBranding } from "@/config/shop";
import type {
  OrderHistoryStatusCounts,
  OrderRecord,
  SalesReportData,
} from "@/lib/db/types";
import { buildXlsxWorkbook, type ExcelCellInput } from "@/lib/excel/xlsx-builder";

export function generateSalesReportExcel(
  report: SalesReportData,
  brandingOverride?: Partial<ResolvedShopBranding>
): Buffer {
  const shop = { ...getConfiguredShopBranding(), ...brandingOverride };

  const summaryRows: ExcelCellInput[][] = [
    [{ type: "title", value: `${shop.name} — Sales Report` }],
    ["Subtitle", shop.subtitle],
    ["Address", shop.address],
    ["Contact", shop.contactNumber],
    [],
    [{ type: "bold", value: "Reporting Period" }, report.label],
    [{ type: "bold", value: "Period Type" }, report.period.toUpperCase()],
    [{ type: "bold", value: "From Date (IST)" }, { type: "date", ymd: report.fromDate }],
    [{ type: "bold", value: "To Date (IST)" }, { type: "date", ymd: report.toDate }],
    [{ type: "bold", value: "Generated At (IST)" }, { type: "datetime", iso: report.generatedAt }],
    [{ type: "bold", value: "Accounting Scope" }, "Completed orders only (by completion date in Asia/Kolkata); excludes Pending, Cancelled, Expenses, Profit, GST & Taxes"],
    [],
    [{ type: "header", value: "Sales Summary Metric" }, { type: "header", value: "Value" }],
    ["Total Sales (INR)", { type: "currency", paise: report.summary.totalSalesPaise, bold: true }],
    ["Total Completed Orders", { type: "integer", value: report.summary.completedOrdersCount, bold: true }],
    ["Total Items Sold", { type: "integer", value: report.summary.totalItemsSold }],
    ["Average Completed Order Value (INR)", { type: "currency", paise: report.summary.averageCompletedOrderPaise }],
    ["Chaat Center Sales (INR, including parcel)", { type: "currency", paise: report.summary.totalSalesPaise - report.summary.coolDrinksSalesPaise }],
    ["Cool Drinks Sales (INR)", { type: "currency", paise: report.summary.coolDrinksSalesPaise }],
    ["Cash Sales (INR)", { type: "currency", paise: report.summary.cashSalesPaise ?? 0 }],
    ["PhonePe Sales (INR)", { type: "currency", paise: report.summary.phonePeSalesPaise ?? 0 }],
    [],
    [
      { type: "header", value: "Category" },
      { type: "header", value: "Chaat Sales (INR)" },
      { type: "header", value: "Cool Drinks (INR)" },
    ],
    [
      "Cash Sales",
      { type: "currency", paise: report.summary.cashChaatSalesPaise ?? 0 },
      { type: "currency", paise: report.summary.cashCoolDrinksSalesPaise ?? 0 },
    ],
    [
      "PhonePe Sales",
      { type: "currency", paise: report.summary.phonePeChaatSalesPaise ?? 0 },
      { type: "currency", paise: report.summary.phonePeCoolDrinksSalesPaise ?? 0 },
    ],
    [],
    [
      { type: "bold", value: "Total Cash (INR)" },
      { type: "currency", paise: report.summary.cashSalesPaise ?? 0, bold: true },
    ],
    [
      { type: "bold", value: "Total PhonePe (INR)" },
      { type: "currency", paise: report.summary.phonePeSalesPaise ?? 0, bold: true },
    ],
    [
      { type: "bold", value: "Total Sales (INR)" },
      { type: "currency", paise: report.summary.totalSalesPaise, bold: true },
    ],
  ];

  if (report.comparison) {
    const cmp = report.comparison;
    summaryRows.push(
      [],
      [{ type: "header", value: "Period Comparison Metric" }, { type: "header", value: "Value" }],
      ["Compared Against", cmp.previousLabel],
      ["Current Period Sales (INR)", { type: "currency", paise: cmp.currentSalesPaise }],
      ["Previous Period Sales (INR)", { type: "currency", paise: cmp.previousSalesPaise }],
      ["Difference (INR)", { type: "currency", paise: cmp.differencePaise, bold: true }],
      [
        "Percentage Change",
        cmp.percentageChange !== null
          ? { type: "percent", ratio: cmp.percentageChange / 100 }
          : cmp.percentageLabel,
      ]
    );
  }

  const itemRows: ExcelCellInput[][] = [
    [
      { type: "header", value: "Rank" },
      { type: "header", value: "Item Name" },
      { type: "header", value: "Category" },
      { type: "header", value: "Total Qty Sold" },
      { type: "header", value: "Item Sales (INR)" },
    ],
    ...report.itemBreakdown.map((item, idx): ExcelCellInput[] => [
      { type: "integer", value: idx + 1 },
      item.itemName,
      CATEGORY_LABEL_MAP[item.category],
      { type: "integer", value: item.quantitySold },
      { type: "currency", paise: item.totalSalesPaise },
    ]),
    [
      { type: "bold", value: "" },
      { type: "bold", value: "Total (Items Subtotal)" },
      "",
      { type: "integer", value: report.summary.totalItemsSold, bold: true },
      {
        type: "currency",
        paise: report.summary.totalSalesPaise - report.summary.totalParcelChargePaise,
        bold: true,
      },
    ],
  ];

  const dailyRows: ExcelCellInput[][] = [
    [
      { type: "header", value: "Date (IST)" },
      { type: "header", value: "Completed Orders" },
      { type: "header", value: "Total Sales incl. Parcel (INR)" },
    ],
    ...report.dailyBreakdown.map((day): ExcelCellInput[] => [
      { type: "date", ymd: day.dateIst },
      { type: "integer", value: day.completedOrdersCount },
      { type: "currency", paise: day.totalSalesPaise },
    ]),
    [
      { type: "bold", value: "Total" },
      { type: "integer", value: report.summary.completedOrdersCount, bold: true },
      { type: "currency", paise: report.summary.totalSalesPaise, bold: true },
    ],
  ];

  return buildXlsxWorkbook([
    { name: "Summary", rows: summaryRows },
    { name: "Item Sales", rows: itemRows, freezeHeaderRow: 1 },
    { name: "Daily Breakdown", rows: dailyRows, freezeHeaderRow: 1 },
  ]);
}

export function generateOrderHistoryExcel(
  orders: OrderRecord[],
  meta: {
    filterDescription: string;
    summary: OrderHistoryStatusCounts;
    generatedAtIso?: string;
  },
  brandingOverride?: Partial<ResolvedShopBranding>
): Buffer {
  const shop = { ...getConfiguredShopBranding(), ...brandingOverride };
  const generatedAt = meta.generatedAtIso ?? new Date().toISOString();

  const summarySheet: ExcelCellInput[][] = [
    [{ type: "title", value: `${shop.name} — Complete Order History Export` }],
    ["Filter Scope", meta.filterDescription],
    ["Generated At (IST)", { type: "datetime", iso: generatedAt }],
    [],
    [{ type: "header", value: "Ledger Summary" }, { type: "header", value: "Count / Amount" }, { type: "header", value: "Sales Inclusion" }],
    ["Total Matching Orders", { type: "integer", value: meta.summary.all, bold: true }, "Includes Pending, Completed & Cancelled"],
    ["Completed Orders", { type: "integer", value: meta.summary.completed }, "Included in Sales"],
    ["Completed Sales Total (INR)", { type: "currency", paise: meta.summary.completedSalesPaise, bold: true }, "Completed orders only"],
    ["Pending Orders", { type: "integer", value: meta.summary.pending }, "Excluded from Sales"],
    ["Cancelled Orders", { type: "integer", value: meta.summary.cancelled }, "Excluded from Sales"],
  ];

  const orderSheet: ExcelCellInput[][] = [
    [
      { type: "header", value: "Order Number" },
      { type: "header", value: "Current Status" },
      { type: "header", value: "Cancellation Type" },
      { type: "header", value: "Payment Method" },
      { type: "header", value: "Created Date/Time (IST)" },
      { type: "header", value: "Completed Date/Time (IST)" },
      { type: "header", value: "Cancelled Date/Time (IST)" },
      { type: "header", value: "Item Subtotal (INR)" },
      { type: "header", value: "Parcel Charges (INR)" },
      { type: "header", value: "Final Order Total (INR)" },
      { type: "header", value: "Counts In Completed Sales" },
    ],
    ...orders.map((order): ExcelCellInput[] => {
      const statusLabel =
        order.status === "completed"
          ? "Completed"
          : order.status === "cancelled"
            ? "Cancelled"
            : order.reopenedAt
              ? "Pending (Reopened)"
              : "Pending";
      const cancelTypeLabel =
        order.status === "cancelled"
          ? order.cancellationType === "automatic"
            ? "Automatic (Midnight)"
            : "Manual"
          : "—";

      return [
        { type: "bold", value: order.orderNumber },
        statusLabel,
        cancelTypeLabel,
        "Cash",
        { type: "datetime", iso: order.createdAt },
        order.completedAt ? { type: "datetime", iso: order.completedAt } : "—",
        order.cancelledAt ? { type: "datetime", iso: order.cancelledAt } : "—",
        { type: "currency", paise: order.subtotalPaise },
        { type: "currency", paise: order.parcelChargePaise },
        { type: "currency", paise: order.totalPaise, bold: order.status === "completed" },
        order.status === "completed" ? "Yes" : "No (Excluded)",
      ];
    }),
  ];

  const itemDetailSheet: ExcelCellInput[][] = [
    [
      { type: "header", value: "Order Number" },
      { type: "header", value: "Order Status" },
      { type: "header", value: "Created Date/Time (IST)" },
      { type: "header", value: "Completed Date/Time (IST)" },
      { type: "header", value: "Item Name" },
      { type: "header", value: "Category" },
      { type: "header", value: "Order Type" },
      { type: "header", value: "Quantity" },
      { type: "header", value: "Unit Price (INR)" },
      { type: "header", value: "Item Subtotal (INR)" },
      { type: "header", value: "Item Parcel Charge (INR)" },
      { type: "header", value: "Order Parcel Charges (INR)" },
      { type: "header", value: "Order Final Total (INR)" },
    ],
  ];

  for (const order of orders) {
    const statusLabel =
      order.status === "completed"
        ? "Completed"
        : order.status === "cancelled"
          ? `Cancelled (${order.cancellationType === "automatic" ? "Automatic" : "Manual"})`
          : "Pending";

    for (const item of order.items) {
      itemDetailSheet.push([
        order.orderNumber,
        statusLabel,
        { type: "datetime", iso: order.createdAt },
        order.completedAt ? { type: "datetime", iso: order.completedAt } : "—",
        item.itemNameSnapshot,
        CATEGORY_LABEL_MAP[item.categorySnapshot],
        item.orderType === "parcel" ? "Parcel" : "Dine-in",
        { type: "integer", value: item.quantity },
        { type: "currency", paise: item.unitPricePaiseSnapshot },
        { type: "currency", paise: item.lineTotalPaise },
        { type: "currency", paise: item.parcelChargePaise },
        { type: "currency", paise: order.parcelChargePaise },
        { type: "currency", paise: order.totalPaise },
      ]);
    }
  }

  const categoryRows = (category: "chaat_center" | "cool_drinks"): ExcelCellInput[][] => {
    const rows: ExcelCellInput[][] = [
      [
        { type: "header", value: "Order Number" },
        { type: "header", value: "Status" },
        { type: "header", value: "Date/Time (IST)" },
        { type: "header", value: "Item" },
        { type: "header", value: "Quantity" },
        { type: "header", value: "Unit Price (INR)" },
        { type: "header", value: "Line Amount (INR)" },
        { type: "header", value: "Included in Subtotal" },
      ],
    ];
    let subtotalPaise = 0;
    for (const order of orders) {
      for (const item of order.items) {
        if (item.categorySnapshot !== category) continue;
        const included = order.status === "completed";
        if (included) subtotalPaise += item.lineTotalPaise;
        rows.push([
          order.orderNumber,
          order.status.toUpperCase(),
          { type: "datetime", iso: order.createdAt },
          item.itemNameSnapshot,
          { type: "integer", value: item.quantity },
          { type: "currency", paise: item.unitPricePaiseSnapshot },
          { type: "currency", paise: item.lineTotalPaise },
          included ? "Yes" : "No",
        ]);
      }
    }
    rows.push(
      [],
      ["", "", "", { type: "bold", value: "COMPLETED SALES SUBTOTAL" }, "", "", { type: "currency", paise: subtotalPaise, bold: true }, "Completed orders only"]
    );
    return rows;
  };

  const chaatSubtotal = orders.filter(o => o.status === "completed")
    .flatMap(o => o.items).filter(i => i.categorySnapshot === "chaat_center")
    .reduce((sum, i) => sum + i.lineTotalPaise, 0);
  const drinksSubtotal = orders.filter(o => o.status === "completed")
    .flatMap(o => o.items).filter(i => i.categorySnapshot === "cool_drinks")
    .reduce((sum, i) => sum + i.lineTotalPaise, 0);
  const completedParcelCharges = orders.filter(o => o.status === "completed")
    .reduce((sum, o) => sum + o.parcelChargePaise, 0);
  const finalTotal = chaatSubtotal + drinksSubtotal + completedParcelCharges;

  const totalsRows: ExcelCellInput[][] = [
    [{ type: "title", value: `${shop.name} — Category-wise Order Totals` }],
    ["Filter Scope", meta.filterDescription],
    ["Accounting Rule", "Only completed orders are included in sales totals. Pending and cancelled items remain listed but are excluded."],
    [],
    [{ type: "header", value: "Category / Component" }, { type: "header", value: "Subtotal (INR)" }],
    ["Chaat", { type: "currency", paise: chaatSubtotal, bold: true }],
    ["Cool Drinks", { type: "currency", paise: drinksSubtotal, bold: true }],
    ["Parcel Charges (Completed Orders)", { type: "currency", paise: completedParcelCharges }],
    ["FINAL TOTAL (including parcel charges)", { type: "currency", paise: finalTotal, bold: true }],
  ];

  return buildXlsxWorkbook([
    { name: "Summary", rows: summarySheet },
    { name: "Orders", rows: orderSheet, freezeHeaderRow: 1 },
    { name: "Order Items", rows: itemDetailSheet, freezeHeaderRow: 1 },
    { name: "Chaat", rows: categoryRows("chaat_center"), freezeHeaderRow: 1 },
    { name: "Cool Drinks", rows: categoryRows("cool_drinks"), freezeHeaderRow: 1 },
    { name: "Category Totals", rows: totalsRows },
  ]);
}
