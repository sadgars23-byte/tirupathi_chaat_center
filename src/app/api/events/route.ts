import { NextRequest } from "next/server";
import { getCurrentStaffSession } from "@/lib/auth/session";
import { subscribeShopEvents, type ShopSyncEvent } from "@/lib/realtime/event-bus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ctx = await getCurrentStaffSession({ touch: false });
  if (!ctx) {
    return new Response(JSON.stringify({ error: "Unauthorized", code: "SESSION_LOCKED" }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const sendEvent = (event: ShopSyncEvent) => {
        if (closed) return;
        try {
          const payload = `event: shop_sync\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          closed = true;
        }
      };

      sendEvent({
        eventId: crypto.randomUUID(),
        type: "connected",
        timestamp: new Date().toISOString(),
      });

      const unsubscribe = subscribeShopEvents(sendEvent);
      const keepAliveTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
        } catch {
          closed = true;
        }
      }, 25_000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAliveTimer);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      };

      request.signal.addEventListener("abort", () => {
        cleanup?.();
      });
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
