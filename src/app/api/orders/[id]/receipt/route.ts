import { NextRequest, NextResponse } from "next/server";
import { handleApiError } from "@/lib/api-response";
import { requireStaffSession } from "@/lib/auth/session";
import { getDbRepository } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { getReceiptFilename } from "@/lib/orders/receipt";
import { generateOrderReceiptPdf } from "@/lib/pdf/receipt-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffSession({ touch: true });

    const { id } = await context.params;
    const cleanId = id?.trim();
    if (!cleanId || cleanId.length > 100) {
      throw new AppError("Valid order ID is required.", 400, "INVALID_ORDER_ID");
    }

    const repo = getDbRepository();
    const order = await repo.getOrderById(cleanId);
    if (!order) {
      throw new AppError("Order not found.", 404, "NOT_FOUND");
    }

    const pdfBuffer = generateOrderReceiptPdf(order);
    const filename = getReceiptFilename(order.orderNumber);

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(pdfBuffer.length),
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
