import { BadRequestException } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '@prisma/client';

/**
 * Status changes a CRM operator may make by hand. Each status lists only the
 * next step(s) of the normal flow, so a misclick cannot jump an order forward,
 * send it back, or reopen a finished one. The CRM shows the same lists.
 *
 * Order: AWAITING_PAYMENT → (payment confirmed) → AWAITING_COOK_ACCEPTANCE →
 * COOKING → READY → ON_THE_WAY → DELIVERED → CONFIRMED. Cancelling goes through
 * POST /crm/orders/:id/cancel (it needs a reason), not through this map.
 */
export const ADMIN_ORDER_STATUS_TRANSITIONS: Record<
  OrderStatus,
  OrderStatus[]
> = {
  // Leaves this status only when payment is confirmed (mark-paid / payment-status).
  [OrderStatus.AWAITING_PAYMENT]: [],
  // The operator can accept on the cook's behalf.
  [OrderStatus.AWAITING_COOK_ACCEPTANCE]: [OrderStatus.COOKING],
  // Legacy status of old orders: treat it like waiting for the cook.
  [OrderStatus.PENDING]: [OrderStatus.COOKING],
  [OrderStatus.COOKING]: [OrderStatus.READY],
  [OrderStatus.READY]: [OrderStatus.ON_THE_WAY],
  [OrderStatus.ON_THE_WAY]: [OrderStatus.DELIVERED],
  // Normally the customer confirms receipt; the operator may do it for them.
  [OrderStatus.DELIVERED]: [OrderStatus.CONFIRMED],
  [OrderStatus.CONFIRMED]: [],
  [OrderStatus.CANCELLED]: [],
};

/** Order statuses that can no longer change (no cancel, no status change). */
export const FINAL_ORDER_STATUSES: readonly OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.CANCELLED,
];

/**
 * Payment: PENDING → PROCESSING → COMPLETED, with FAILED as a retryable dead end
 * and REFUNDED only after COMPLETED (and only for a cancelled order, see below).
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
  [PaymentStatus.PROCESSING]: [PaymentStatus.COMPLETED, PaymentStatus.FAILED],
  // The transfer turned up after all, or the operator re-checks it.
  [PaymentStatus.FAILED]: [PaymentStatus.PROCESSING, PaymentStatus.COMPLETED],
  [PaymentStatus.COMPLETED]: [PaymentStatus.REFUNDED],
  [PaymentStatus.REFUNDED]: [],
};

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
}
