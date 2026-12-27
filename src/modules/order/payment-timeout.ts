const DEFAULT_PAYMENT_TIMEOUT_MINUTES = 15;

/** Minutes a customer has to pay (or attach a receipt) after checkout. Env: PAYMENT_TIMEOUT_MINUTES. */
export function paymentTimeoutMinutes(): number {
  const parsed = Number(process.env.PAYMENT_TIMEOUT_MINUTES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PAYMENT_TIMEOUT_MINUTES;
}

export function paymentDeadlineFor(createdAt: Date): Date {
  return new Date(createdAt.getTime() + paymentTimeoutMinutes() * 60_000);
}
