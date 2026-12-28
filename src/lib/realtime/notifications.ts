import type { ShopSyncEvent } from "@/lib/realtime/event-bus";

/**
 * Pure helper controlling visual notifications for incoming cross-device events:
 * - Never notifies for duplicate eventIds.
 * - Never notifies the originating device/session that created the order.
 * - Visual notification only (no audio).
 */
export function shouldNotifyForIncomingEvent(
  event: ShopSyncEvent,
  currentSessionId: string | null,
  seenEventIds: Set<string>
): boolean {
  if (!event.eventId) return false;
  if (seenEventIds.has(event.eventId)) {
    return false;
  }

  seenEventIds.add(event.eventId);
  if (seenEventIds.size > 200) {
    const oldest = seenEventIds.values().next().value;
    if (oldest) seenEventIds.delete(oldest);
  }

  if (event.type !== "order:created") {
    return false;
  }

  if (event.originSessionId && currentSessionId && event.originSessionId === currentSessionId) {
    return false;
  }

  return true;
}
