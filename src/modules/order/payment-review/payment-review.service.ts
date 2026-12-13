import { Injectable, Logger } from '@nestjs/common';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service';
import { effectivePayAmount } from './pay-amount';
import { ReceiptReaderBusyError, ReceiptReaderService, receiptOcrEnabled, type ReceiptText } from './receipt-reader.service';
import { evaluateReceipt, parseReceiptText, type ReceiptCheckResult } from './receipt-text';

const DEFAULT_REVIEW_MINUTES = 15;

/** Minutes an operator has to review an uploaded receipt before the CRM marks it overdue. Env: RECEIPT_REVIEW_MINUTES. */
export function receiptReviewMinutes(): number {
  const parsed = Number(process.env.RECEIPT_REVIEW_MINUTES);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_REVIEW_MINUTES;
}

/** Receipt uploaded, payment not yet confirmed: what the operator still has to review. */
export const receiptAwaitingReviewWhere: Prisma.OrderWhereInput = {
  status: OrderStatus.AWAITING_PAYMENT,
  paymentStatus: { not: PaymentStatus.COMPLETED },
  paymentReceiptPath: { not: null },
};

@Injectable()
export class PaymentReviewService {
  private readonly logger = new Logger(PaymentReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: ReceiptReaderService,
  ) {}

  /** Runs after the upload response; never throws into the request. */
  analyzeInBackground(orderId: string, receiptHash: string, buffer: Buffer, mimetype: string): void {
    void this.analyze(orderId, receiptHash, buffer, mimetype).catch((err) =>
      this.logger.error(`Receipt check failed for ${orderId}`, err instanceof Error ? err.stack : String(err)),
    );
  }

  async analyze(orderId: string, receiptHash: string, buffer: Buffer, mimetype: string): Promise<ReceiptCheckResult | null> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.receiptHash !== receiptHash) return null;
    const payAmount = effectivePayAmount(order);

    const stillCurrent = async () =>
      (await this.prisma.order.count({ where: { id: orderId, receiptHash, ...receiptAwaitingReviewWhere } })) > 0;
    let text: ReceiptText | null = null;
    let busy = false;
    if (receiptOcrEnabled()) {
      try {
        const result = await this.reader.read(buffer, mimetype, stillCurrent);
        if (result === 'stale') return null;
        text = result;
      } catch (err) {
        busy = err instanceof ReceiptReaderBusyError;
        this.logger.warn(`Could not read receipt for ${order.orderNumber}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const parsed = text ? parseReceiptText(text.text) : null;

    // Only receipts attached earlier count: the first order with a receipt keeps its clean result,
    // the later one that reuses it is flagged.
    const duplicates = await this.prisma.order.findMany({
      where: {
        id: { not: orderId },
        paymentReceiptUploadedAt: { lt: order.paymentReceiptUploadedAt ?? new Date() },
        OR: [
          { receiptHash },
          ...(parsed?.receiptNumber ? [{ receiptNumber: parsed.receiptNumber }] : []),
        ],
      },
      select: { orderNumber: true },
      take: 5,
    });

    // A failed or timed-out read still counts as attempted: the operator sees "unreadable", not "off".
    const engine: ReceiptCheckResult['engine'] =
      text?.engine ?? (receiptOcrEnabled() && !busy ? (mimetype === 'application/pdf' ? 'pdf' : 'ocr') : 'none');
    const check = evaluateReceipt(
      parsed,
      {
        payAmount,
        totalAmount: order.totalAmount,
        orderCreatedAt: order.createdAt,
        recipientPhone: process.env.PAYMENT_RECIPIENT_PHONE,
        recipientName: process.env.PAYMENT_RECIPIENT_NAME,
      },
      duplicates.map((d) => d.orderNumber),
      engine,
    );
    if (busy) check.reasons.push('READER_BUSY');

    // Only the receipt this check was made for: a newer upload replaces it.
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, receiptHash },
      data: {
        receiptCheck: check as unknown as Prisma.InputJsonValue,
        receiptNumber: check.receiptNumber,
      },
    });
    if (count === 0) return null;
    return check;
  }

  /** Counts for the CRM badge. */
  async summary(now = new Date()) {
    const cutoff = new Date(now.getTime() - receiptReviewMinutes() * 60_000);
    const [waiting, overdue, latest] = await this.prisma.$transaction([
      this.prisma.order.count({ where: receiptAwaitingReviewWhere }),
      this.prisma.order.count({ where: { ...receiptAwaitingReviewWhere, paymentReceiptUploadedAt: { lt: cutoff } } }),
      this.prisma.order.findFirst({
        where: receiptAwaitingReviewWhere,
        orderBy: { paymentReceiptUploadedAt: 'desc' },
        select: { paymentReceiptUploadedAt: true },
      }),
    ]);
    return {
      waiting,
      overdue,
      latestReceiptAt: latest?.paymentReceiptUploadedAt ?? null,
      reviewMinutes: receiptReviewMinutes(),
    };
  }
}
