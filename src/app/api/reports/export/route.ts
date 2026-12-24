import { NextRequest, NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import type { SalesReportPeriod } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { generateSalesReportExcel } from "@/lib/excel/report-excel";
import { generateSalesReportPdf, getSalesReportFilename } from "@/lib/pdf/report-pdf";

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

    const period = (sp.get("period") ?? "daily") as SalesReportPeriod;
    const date = sp.get("date") ?? undefined;
    const month = sp.get("month") ?? undefined;
    const fromDate = sp.get("fromDate") ?? undefined;
    const toDate = sp.get("toDate") ?? undefined;

    const repo = getDbRepository();
    const report = await repo.getSalesReport({ period, date, month, fromDate, toDate });

    if (format === "pdf") {
      const pdfBuf = generateSalesReportPdf(report);
      const filename = getSalesReportFilename(report, "pdf");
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

    const xlsxBuf = generateSalesReportExcel(report);
    const filename = getSalesReportFilename(report, "xlsx");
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
