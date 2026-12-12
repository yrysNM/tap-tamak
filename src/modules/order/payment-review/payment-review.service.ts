import { Injectable, Logger } from '@nestjs/common';
import { OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service';
import { AdminNotifierService } from './admin-notifier.service';
import { effectivePayAmount } from './pay-amount';
import { ReceiptReaderBusyError, ReceiptReaderService, receiptOcrEnabled, type ReceiptText } from './receipt-reader.service';
import { evaluateReceipt, parseReceiptText, type ReceiptCheckResult } from './receipt-text';

const DEFAULT_REVIEW_MINUTES = 15;

/** Minutes an operator has to review an uploaded receipt before a reminder goes out. Env: RECEIPT_REVIEW_MINUTES. */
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

function formatKzt(amount: number): string {
  return `${amount.toLocaleString('ru-RU').replace(/ /g, ' ')} ₸`;
}

@Injectable()
export class PaymentReviewService {
  private readonly logger = new Logger(PaymentReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: ReceiptReaderService,
    private readonly notifier: AdminNotifierService,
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

    // Tell the operator at once; the automatic check can take a while and only adds a hint.
    await this.notifyNewReceipt(order.id, order.orderNumber, payAmount);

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

    if (check.verdict === 'SUSPICIOUS' && (await stillCurrent())) {
      await this.notifySuspicious(order.id, order.orderNumber, check);
    }
    return check;
  }

  private async notifyNewReceipt(orderId: string, orderNumber: string, payAmount: number) {
    const link = this.notifier.orderLink(orderId);
    await this.notifier.send(
      [
        `🧾 Новый чек: ${orderNumber}`,
        `Найдите в Kaspi Pay перевод на ${formatKzt(payAmount)} и подтвердите за ${receiptReviewMinutes()} мин.`,
        ...(link ? [link] : []),
      ].join('\n'),
    );
  }

  private async notifySuspicious(orderId: string, orderNumber: string, check: ReceiptCheckResult) {
    const lines = [`⚠️ Подозрительный чек: ${orderNumber}`];
    if (check.duplicateOrderNumbers.length) {
      lines.push(`Этот чек уже был в заказе: ${check.duplicateOrderNumbers.join(', ')}`);
    }
    if (check.amount === 'MISMATCH' && check.amountsFound.length) {
      lines.push(`В чеке сумма ${check.amountsFound.map(formatKzt).join(', ')}, ждём ${formatKzt(check.expectedAmount)}`);
    }
    if (check.time === 'BEFORE_ORDER') lines.push('Чек сделан раньше заказа.');
    const link = this.notifier.orderLink(orderId);
    if (link) lines.push(link);
    await this.notifier.send(lines.join('\n'));
  }

  /** One reminder per receipt that waited longer than RECEIPT_REVIEW_MINUTES. Returns how many were sent. */
  async remindOverdueReviews(now = new Date()): Promise<number> {
    const minutes = receiptReviewMinutes();
    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const overdue = await this.prisma.order.findMany({
      // Receipts uploaded before this feature have no hash: no burst of reminders for them on the first deploy.
      where: {
        ...receiptAwaitingReviewWhere,
        receiptHash: { not: null },
        paymentReceiptUploadedAt: { lt: cutoff },
        receiptReviewRemindedAt: null,
      },
      select: { id: true, orderNumber: true, payAmount: true, totalAmount: true, paymentReceiptUploadedAt: true },
      orderBy: { paymentReceiptUploadedAt: 'asc' },
      take: 50,
    });

    let sent = 0;
    for (const order of overdue) {
      const { count } = await this.prisma.order.updateMany({
        where: { id: order.id, ...receiptAwaitingReviewWhere, receiptReviewRemindedAt: null },
        data: { receiptReviewRemindedAt: now },
      });
      if (count === 0) continue;
      const waited = Math.round((now.getTime() - (order.paymentReceiptUploadedAt ?? now).getTime()) / 60_000);
      const link = this.notifier.orderLink(order.id);
      await this.notifier.send(
        [
          `⏰ Чек ждёт проверки ${waited} мин: ${order.orderNumber}`,
          `К оплате: ${formatKzt(effectivePayAmount(order))}`,
          'Клиент ждёт, повар ещё не видит заказ.',
          ...(link ? [link] : []),
        ].join('\n'),
      );
      sent += 1;
    }
    return sent;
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
