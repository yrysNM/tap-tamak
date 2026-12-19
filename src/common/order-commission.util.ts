import { DELIVERY_FEE } from './order-pricing.constants';

export { DELIVERY_FEE };

/**
 * Platform commission for NEW orders (percentage points), taken from the cook's food subtotal.
 * This is the only place the rate lives: each order stores its own `commissionPercent` and
 * `commissionAmount` at checkout, so changing this value never rewrites past orders, and the
 * apps and the CRM read the percent from the API instead of hardcoding it.
 */
export const COMMISSION_PERCENT = 12;

export const COMMISSION_RATE = COMMISSION_PERCENT / 100;

export interface OrderCommissionBreakdown {
  commissionPercent: number;
  /** Platform commission in whole KZT (minor units). */
  commission: number;
  /** Alias kept for checkout / legacy API fields. */
  platformFee: number;
  platformFeePercent: number;
  /** Amount retained by the cook after commission. */
  cookPayout: number;
}

/** Order total from its dish lines: dishes + delivery − discount, never below zero (whole KZT). */
export function orderTotalFromItems(
  items: ReadonlyArray<{ price: number; quantity: number }>,
  deliveryFee: number,
  discountAmount = 0,
): number {
  const dishes = items.reduce((sum, item) => sum + Math.round(item.price) * item.quantity, 0);
  return Math.max(0, dishes + Math.max(0, Math.round(deliveryFee)) - Math.max(0, Math.round(discountAmount)));
}

/** Food subtotal used as the commission base (excludes delivery fee). */
export function orderFoodSubtotal(order: {
  totalAmount?: number;
  deliveryFee?: number;
}): number {
  const total = Math.max(0, Math.round(order.totalAmount ?? 0));
  const delivery = Math.max(0, Math.round(order.deliveryFee ?? 0));
  return Math.max(0, total - delivery);
}

/**
 * Computes commission for a single order food subtotal.
 * Uses integer floor rounding so cook payout + commission always equals the food subtotal.
 */
export function computeOrderCommission(
  totalAmount: number,
  percent: number = COMMISSION_PERCENT,
): OrderCommissionBreakdown {
  const safeTotal = Number.isFinite(totalAmount) ? totalAmount : 0;
  const normalized = Math.max(0, Math.round(safeTotal));
  const safePercent = Number.isFinite(percent) ? Math.max(0, percent) : COMMISSION_PERCENT;
  const commission = Math.floor((normalized * safePercent) / 100);
  const cookPayout = normalized - commission;
  return {
    commissionPercent: safePercent,
    commission,
    platformFee: commission,
    platformFeePercent: safePercent,
    cookPayout,
  };
}

/** Commission fields stored on an order row (NULL only on rows written before they existed). */
export interface StoredOrderCommission {
  totalAmount?: number;
  deliveryFee?: number;
  commissionPercent?: number | null;
  commissionAmount?: number | null;
}

/** The rate an order was priced with: its stored percent, or the current rate for a legacy row. */
export function orderCommissionPercent(order: StoredOrderCommission): number {
  return order.commissionPercent ?? COMMISSION_PERCENT;
}

/**
 * Commission for one order as it was agreed at checkout: the stored percent and amount.
 * Rows without a stored amount fall back to computing it from the stored (or current) percent.
 */
export function orderCommission(order: StoredOrderCommission): OrderCommissionBreakdown {
  const food = orderFoodSubtotal(order);
  const percent = orderCommissionPercent(order);
  if (order.commissionAmount == null) {
    return computeOrderCommission(food, percent);
  }
  const commission = Math.min(food, Math.max(0, Math.round(order.commissionAmount)));
  return {
    commissionPercent: percent,
    commission,
    platformFee: commission,
    platformFeePercent: percent,
    cookPayout: food - commission,
  };
}

/** Values to store on an order row; `foodSubtotal` excludes delivery (dishes − discount). */
export function commissionSnapshot(
  foodSubtotal: number,
  percent: number = COMMISSION_PERCENT,
): { commissionPercent: number; commissionAmount: number } {
  const { commissionPercent, commission } = computeOrderCommission(foodSubtotal, percent);
  return { commissionPercent, commissionAmount: commission };
}

/** Derives commission totals from an aggregated food-subtotal sum (dashboard KPIs). */
export function computeCommissionFromAggregateTotal(totalAmountSum: number): {
  commission: number;
  cookPayout: number;
} {
  const { commission, cookPayout } = computeOrderCommission(totalAmountSum);
  return { commission, cookPayout };
}

/** Derives commission from summed order totals minus summed delivery fees. */
export function computeCommissionFromAggregateOrders(
  totalAmountSum: number,
  deliveryFeeSum = 0,
): { commission: number; cookPayout: number } {
  const foodTotal = Math.max(
    0,
    Math.round(totalAmountSum) - Math.max(0, Math.round(deliveryFeeSum)),
  );
  return computeCommissionFromAggregateTotal(foodTotal);
}

/**
 * Derives commission totals from summed order columns (dashboard KPIs): the stored commission
 * amounts are added up, so every order counts with the rate it was placed at.
 */
export function commissionFromAggregate(sum: {
  totalAmount?: number | null;
  deliveryFee?: number | null;
  commissionAmount?: number | null;
}): { commission: number; cookPayout: number } {
  const food = Math.max(0, Math.round(sum.totalAmount ?? 0) - Math.max(0, Math.round(sum.deliveryFee ?? 0)));
  const commission = Math.min(food, Math.max(0, Math.round(sum.commissionAmount ?? 0)));
  return { commission, cookPayout: food - commission };
}

export function attachCommissionFields<T extends StoredOrderCommission>(
  order: T,
): T & OrderCommissionBreakdown {
  return { ...order, ...orderCommission(order) };
}
