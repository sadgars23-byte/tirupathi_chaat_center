export async function runMidnightAutoCancelSweep(): Promise<{
  cancelledOrderCount: number;
  releasedDrinkLines: number;
}> {
  // Active pending orders are intentionally preserved across days until manually
  // completed or cancelled by staff.
  return { cancelledOrderCount: 0, releasedDrinkLines: 0 };
}

export function startMidnightAutoCancelScheduler(): void {
  // Disabled: active pending orders persist into the next day.
}
