const DEFAULT_UNIQUE_DISCOUNT_MAX = 99;

/** Largest discount (KZT) used to make an open order's amount unique. Env: PAYMENT_UNIQUE_DISCOUNT_MAX, 0 turns it off. */
export function uniqueDiscountMax(): number {
  const raw = process.env.PAYMENT_UNIQUE_DISCOUNT_MAX;
  if (raw === undefined || raw.trim() === '') return DEFAULT_UNIQUE_DISCOUNT_MAX;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_UNIQUE_DISCOUNT_MAX;
}

/**
 * Amount the customer transfers for an order: the total when no other open order uses it,
 * otherwise the total minus the smallest discount (1..max) that makes it unique.
 * The customer never pays more than the total; the platform absorbs the discount.
 * Falls back to the plain total when every candidate is taken.
 */
export function pickPayAmount(totalAmount: number, taken: ReadonlySet<number>, max = uniqueDiscountMax()): number {
  const limit = Math.min(max, Math.max(0, totalAmount - 1));
  for (let discount = 0; discount <= limit; discount += 1) {
    const candidate = totalAmount - discount;
    if (!taken.has(candidate)) return candidate;
  }
  return totalAmount;
}

/** Amount to show and to match receipts against; legacy orders have no payAmount. */
export function effectivePayAmount(order: { payAmount?: number | null; totalAmount: number }): number {
  return order.payAmount ?? order.totalAmount;
}
