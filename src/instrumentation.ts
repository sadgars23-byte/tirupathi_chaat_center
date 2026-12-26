export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startMidnightAutoCancelScheduler } = await import(
      "@/lib/orders/midnight-scheduler"
    );
    startMidnightAutoCancelScheduler();
  }
}
