import { BadRequestException } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '@prisma/client';

/**
 * Order flow a CRM operator moves along by hand, in order. Forward the operator
 * may go only one step (no skipping); back they may go to any earlier step, to
 * fix a misclick or a wrong status. The CRM shows the same lists.
 *
 * Order: AWAITING_PAYMENT → (payment confirmed) → AWAITING_COOK_ACCEPTANCE →
 * COOKING → READY → ON_THE_WAY → DELIVERED → CONFIRMED. Cancelling goes through
 * POST /crm/orders/:id/cancel (it needs a reason), not through this map; a
 * cancelled (still paid) order can be restored to any step of the flow.
 */
export const ADMIN_ORDER_FLOW: readonly OrderStatus[] = [
  OrderStatus.AWAITING_COOK_ACCEPTANCE,
  OrderStatus.COOKING,
  OrderStatus.READY,
  OrderStatus.ON_THE_WAY,
  OrderStatus.DELIVERED,
  OrderStatus.CONFIRMED,
];

/** Steps of ADMIN_ORDER_FLOW an order can be restored to after a cancel. */
const RESTORABLE_AFTER_CANCEL = ADMIN_ORDER_FLOW.filter(
  (s) => s !== OrderStatus.CONFIRMED,
);

function flowIndex(status: OrderStatus): number {
  // Legacy PENDING orders sit where AWAITING_COOK_ACCEPTANCE is.
  const s =
    status === OrderStatus.PENDING
      ? OrderStatus.AWAITING_COOK_ACCEPTANCE
      : status;
  return ADMIN_ORDER_FLOW.indexOf(s);
}

function orderTransitionsFrom(from: OrderStatus): OrderStatus[] {
  // Leaves this status only when payment is confirmed (mark-paid / payment-status).
  if (from === OrderStatus.AWAITING_PAYMENT) return [];
  if (from === OrderStatus.CANCELLED) return [...RESTORABLE_AFTER_CANCEL];
  const i = flowIndex(from);
  if (i < 0) return [];
  const back = ADMIN_ORDER_FLOW.slice(0, i).reverse();
  const forward = ADMIN_ORDER_FLOW[i + 1];
  return forward ? [forward, ...back] : back;
}

export const ADMIN_ORDER_STATUS_TRANSITIONS: Record<
  OrderStatus,
  OrderStatus[]
> = Object.fromEntries(
  Object.values(OrderStatus).map((s) => [s, orderTransitionsFrom(s)]),
) as Record<OrderStatus, OrderStatus[]>;

/** True when `to` is an earlier step than `from` (or a restore after a cancel). */
export function isAdminOrderRollback(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  if (from === OrderStatus.CANCELLED) return true;
  return flowIndex(to) >= 0 && flowIndex(to) < flowIndex(from);
}

/**
 * Timestamps to clear when an order goes back: going back before COOKING
 * forgets when cooking started, going back before READY forgets readyAt.
 */
export function rollbackTimestamps(to: OrderStatus): {
  cookingStartedAt?: null;
  readyAt?: null;
} {
  const i = flowIndex(to);
  if (i < 0) return {};
  const data: { cookingStartedAt?: null; readyAt?: null } = {};
  if (i < flowIndex(OrderStatus.COOKING)) data.cookingStartedAt = null;
  if (i < flowIndex(OrderStatus.READY)) data.readyAt = null;
  return data;
}

/**
 * Timestamps for an order restored from CANCELLED to `to`: steps after `to`
 * are cleared, steps up to `to` keep their time or get "now" if they had none.
 */
export function restoreTimestamps(
  to: OrderStatus,
  current: { cookingStartedAt: Date | null; readyAt: Date | null },
): { cookingStartedAt?: Date | null; readyAt?: Date | null } {
  const data: { cookingStartedAt?: Date | null; readyAt?: Date | null } =
    rollbackTimestamps(to);
  const now = new Date();
  if (data.cookingStartedAt === undefined && !current.cookingStartedAt) {
    data.cookingStartedAt = now;
  }
  if (data.readyAt === undefined && !current.readyAt) data.readyAt = now;
  return data;
}

/** Order statuses that can no longer change (no cancel, no status change). */
export const FINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.CANCELLED,
];

/**
 * Payment: PENDING → PROCESSING → COMPLETED, with FAILED as a retryable dead end
 * and REFUNDED only after COMPLETED (and only for a cancelled order, see below).
 * Every step can also be undone when it was set by mistake: COMPLETED back to
 * PENDING/PROCESSING/FAILED (only before the cook started, see below) and
 * REFUNDED back to COMPLETED.
 */
export const ADMIN_PAYMENT_STATUS_TRANSITIONS: Record<
  PaymentStatus,
  PaymentStatus[]
> = {
  [PaymentStatus.PENDING]: [
    PaymentStatus.PROCESSING,
    PaymentStatus.COMPLETED,
    PaymentStatus.FAILED,
  ],
  [PaymentStatus.PROCESSING]: [
    PaymentStatus.COMPLETED,
    PaymentStatus.FAILED,
    PaymentStatus.PENDING,
  ],
  // The transfer turned up after all, or the operator re-checks it.
  [PaymentStatus.FAILED]: [
    PaymentStatus.PROCESSING,
    PaymentStatus.COMPLETED,
    PaymentStatus.PENDING,
  ],
  [PaymentStatus.COMPLETED]: [
    PaymentStatus.REFUNDED,
    PaymentStatus.PENDING,
    PaymentStatus.PROCESSING,
    PaymentStatus.FAILED,
  ],
  // A refund set by mistake.
  [PaymentStatus.REFUNDED]: [PaymentStatus.COMPLETED],
};

/** Order statuses in which a confirmed payment may still be taken back. */
export const PAYMENT_UNDO_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.AWAITING_COOK_ACCEPTANCE,
  OrderStatus.PENDING,
  OrderStatus.CANCELLED,
];

function transitionError(
  kind: string,
  from: string,
  to: string,
  allowed: readonly string[],
) {
  const hint = allowed.length
    ? `Допустимо: ${allowed.join(', ')}.`
    : 'Этот статус финальный.';
  return new BadRequestException(
    `Недопустимая смена статуса ${kind}: ${from} → ${to}. ${hint} Обновите страницу, если статус уже изменился.`,
  );
}

export function assertAdminOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
): void {
  const allowed = ADMIN_ORDER_STATUS_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw transitionError('заказа', from, to, allowed);
  }
}

export function assertAdminPaymentTransition(
  from: PaymentStatus,
  to: PaymentStatus,
  orderStatus: OrderStatus,
): void {
  const allowed = ADMIN_PAYMENT_STATUS_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw transitionError('оплаты', from, to, allowed);
  }
  // A refund while the cook is still working on the order would leave them unpaid.
  if (to === PaymentStatus.REFUNDED && orderStatus !== OrderStatus.CANCELLED) {
    throw new BadRequestException(
      'Возврат оплаты возможен только для отменённого заказа. Сначала отмените заказ.',
    );
  }
  // Taking back a confirmed payment once the cook is working would leave them cooking unpaid.
  if (
    from === PaymentStatus.COMPLETED &&
    to !== PaymentStatus.REFUNDED &&
    !PAYMENT_UNDO_ORDER_STATUSES.includes(orderStatus)
  ) {
    throw new BadRequestException(
      'Оплату можно вернуть в «не оплачено» только пока повар не начал готовить. Сначала верните заказ в статус «Ожидает принятия поваром».',
    );
  }
}
