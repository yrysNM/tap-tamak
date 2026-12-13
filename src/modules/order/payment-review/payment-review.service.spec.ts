import { OrderStatus, PaymentStatus } from '@prisma/client';
import { PaymentReviewService } from './payment-review.service';
import { ReceiptReaderBusyError } from './receipt-reader.service';

const OCR_RU = `Перевод успешно выполнен
4497 т
Получатель Ырысбек Н.
Дата и время 12.12.2026 19:05
№ квитанции QR1234567890`;

function order(over: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    orderNumber: 'ORD-100-1',
    status: OrderStatus.AWAITING_PAYMENT,
    paymentStatus: PaymentStatus.PENDING,
    totalAmount: 4500,
    payAmount: 4497,
    receiptHash: 'h1',
    createdAt: new Date('2026-12-12T14:00:00.000Z'),
    paymentReceiptUploadedAt: new Date('2026-12-12T14:06:00.000Z'),
    contactPhone: '+77011112233',
    ...over,
  };
}

function setup(opts: { text?: string | null; duplicates?: { orderNumber: string }[]; updated?: number } = {}) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order()),
      findMany: jest.fn().mockResolvedValue(opts.duplicates ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: opts.updated ?? 1 }),
      count: jest.fn().mockResolvedValue(1),
    },
  };
  const reader = {
    read: jest.fn().mockResolvedValue(opts.text === null ? null : { text: opts.text ?? OCR_RU, engine: 'ocr' }),
  };
  const service = new PaymentReviewService(prisma as any, reader as any);
  return { prisma, reader, service };
}

describe('PaymentReviewService.analyze', () => {
  beforeEach(() => {
    process.env.PAYMENT_RECIPIENT_NAME = 'Ырысбек';
  });
  afterEach(() => {
    delete process.env.PAYMENT_RECIPIENT_NAME;
    delete process.env.RECEIPT_OCR_ENABLED;
  });

  it('stores the check for this receipt', async () => {
    const { prisma, service } = setup();
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');

    expect(check?.verdict).toBe('LOOKS_OK');
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', receiptHash: 'h1' },
      data: expect.objectContaining({ receiptNumber: 'QR1234567890' }),
    });
  });

  it('flags a receipt already used on another order, by file hash or receipt number', async () => {
    const { prisma, service } = setup({ duplicates: [{ orderNumber: 'ORD-99-1' }] });
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');

    expect(check?.verdict).toBe('SUSPICIOUS');
    expect(check?.duplicateOrderNumbers).toEqual(['ORD-99-1']);
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      id: { not: 'o1' },
      paymentReceiptUploadedAt: { lt: new Date('2026-12-12T14:06:00.000Z') },
      OR: [{ receiptHash: 'h1' }, { receiptNumber: 'QR1234567890' }],
    });
  });

  it('skips reading a receipt that was replaced or confirmed while it waited in the queue', async () => {
    const { prisma, reader, service } = setup();
    reader.read.mockImplementationOnce(async (_b: Buffer, _m: string, stillWanted: () => Promise<boolean>) => {
      prisma.order.count.mockResolvedValueOnce(0);
      return (await stillWanted()) ? { text: OCR_RU, engine: 'ocr' } : 'stale';
    });
    expect(await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png')).toBeNull();
    expect(prisma.order.count.mock.calls[0][0].where).toMatchObject({ id: 'o1', receiptHash: 'h1', status: 'AWAITING_PAYMENT' });
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('marks the receipt not checked when too many are already waiting to be read', async () => {
    const { reader, service } = setup();
    reader.read.mockRejectedValueOnce(new ReceiptReaderBusyError());
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');
    expect(check?.verdict).toBe('NOT_CHECKED');
    expect(check?.reasons).toContain('READER_BUSY');
  });

  it('does nothing when a newer receipt replaced this one', async () => {
    const { reader, service } = setup();
    expect(await service.analyze('o1', 'other-hash', Buffer.from('x'), 'image/png')).toBeNull();
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('drops the result when the receipt was replaced during reading', async () => {
    const { service } = setup({ updated: 0 });
    expect(await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png')).toBeNull();
  });

  it('marks the receipt not checked when reading is turned off', async () => {
    process.env.RECEIPT_OCR_ENABLED = 'false';
    const { reader, service } = setup();
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');
    expect(reader.read).not.toHaveBeenCalled();
    expect(check?.verdict).toBe('NOT_CHECKED');
  });

  it('survives a reader failure and reports the receipt as unreadable', async () => {
    const { reader, service } = setup();
    reader.read.mockRejectedValueOnce(new Error('boom'));
    expect((await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png'))?.verdict).toBe('UNREADABLE');
  });
});

describe('PaymentReviewService.summary', () => {
  afterEach(() => {
    delete process.env.RECEIPT_REVIEW_MINUTES;
  });

  it('counts receipts waiting and those past the review window', async () => {
    process.env.RECEIPT_REVIEW_MINUTES = '15';
    const now = new Date('2026-12-12T15:00:00.000Z');
    const prisma = {
      order: { count: jest.fn(), findFirst: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([3, 1, { paymentReceiptUploadedAt: now }]),
    };
    const service = new PaymentReviewService(prisma as any, {} as any);
    expect(await service.summary(now)).toEqual({ waiting: 3, overdue: 1, latestReceiptAt: now, reviewMinutes: 15 });
    expect(prisma.order.count.mock.calls[1][0].where.paymentReceiptUploadedAt).toEqual({ lt: new Date('2026-12-12T14:45:00.000Z') });
  });
});
