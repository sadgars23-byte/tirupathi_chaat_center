import { NextRequest, NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import type { OrderRecord } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { generateOrderHistoryExcel } from "@/lib/excel/report-excel";
import { generateOrderHistoryPdf, getOrderHistoryExportFilename } from "@/lib/pdf/report-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireStaffSession({ touch: true });

    const sp = request.nextUrl.searchParams;
    const format = (sp.get("format") ?? "pdf").trim().toLowerCase();
    if (format !== "pdf" && format !== "xlsx") {
      throw new AppError("Export format must be 'pdf' or 'xlsx'.", 400, "INVALID_EXPORT_FORMAT");
    }

    const status = (sp.get("status") ?? "all") as
      | "all"
      | "pending"
      | "completed"
      | "cancelled";
    const orderNumber = sp.get("orderNumber")?.trim() || undefined;
    const fromDate = sp.get("fromDate")?.trim() || undefined;
    const toDate = sp.get("toDate")?.trim() || undefined;

    const repo = getDbRepository();

    // Stream pages cleanly without duplicating any order across page boundaries
    const seenIds = new Set<string>();
    const allOrders: OrderRecord[] = [];
    let page = 1;
    let firstPageSummary = {
      all: 0,
      pending: 0,
      completed: 0,
      cancelled: 0,
      completedSalesPaise: 0,
    };

    while (true) {
      const batch = await repo.searchOrderHistory({
        orderNumber,
        status,
        fromDate,
        toDate,
        page,
        pageSize: 1000,
      });
      if (page === 1) {
        firstPageSummary = batch.summary;
      }
      for (const order of batch.orders) {
        if (!seenIds.has(order.id)) {
          seenIds.add(order.id);
          allOrders.push(order);
        }
      }
      if (page >= batch.totalPages || batch.orders.length === 0) {
        break;
      }
      page += 1;
    }

    const filterParts = [
      `Status: ${status.toUpperCase()}`,
      orderNumber ? `Order No contains "${orderNumber}"` : "All Order Numbers",
      fromDate || toDate
        ? `Created Dates (IST): ${fromDate ?? "..."} to ${toDate ?? "..."}`
        : "All Dates",
    ];
    const filterDescription = filterParts.join("  •  ");
    const generatedAtIso = new Date().toISOString();

    if (format === "pdf") {
      const pdfBuf = generateOrderHistoryPdf(allOrders, {
        filterDescription,
        summary: firstPageSummary,
        generatedAtIso,
      });
      const filename = getOrderHistoryExportFilename(status, fromDate, toDate, "pdf");
      return new NextResponse(new Uint8Array(pdfBuf), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Length": String(pdfBuf.length),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const xlsxBuf = generateOrderHistoryExcel(allOrders, {
      filterDescription,
      summary: firstPageSummary,
      generatedAtIso,
    });
    const filename = getOrderHistoryExportFilename(status, fromDate, toDate, "xlsx");
    return new NextResponse(new Uint8Array(xlsxBuf), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(xlsxBuf.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
