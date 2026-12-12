import { OrderStatus, PaymentStatus } from '@prisma/client';
import { AdminNotifierService } from './admin-notifier.service';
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
  const notifier = { send: jest.fn().mockResolvedValue(true), orderLink: jest.fn().mockReturnValue('https://crm.test/orders?order=o1') };
  const service = new PaymentReviewService(prisma as any, reader as any, notifier as any);
  return { prisma, reader, notifier, service };
}

describe('PaymentReviewService.analyze', () => {
  beforeEach(() => {
    process.env.PAYMENT_RECIPIENT_NAME = 'Ырысбек';
  });
  afterEach(() => {
    delete process.env.PAYMENT_RECIPIENT_NAME;
    delete process.env.RECEIPT_OCR_ENABLED;
  });

  it('stores the check for this receipt and alerts operators without customer data', async () => {
    const { prisma, notifier, service } = setup();
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');

    expect(check?.verdict).toBe('LOOKS_OK');
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', receiptHash: 'h1' },
      data: expect.objectContaining({ receiptNumber: 'QR1234567890' }),
    });
    const text = notifier.send.mock.calls[0][0] as string;
    expect(text).toContain('ORD-100-1');
    expect(text).toContain('4 497 ₸');
    expect(text).toContain('https://crm.test/orders?order=o1');
    expect(text).not.toContain('+77011112233');
  });

  it('flags a receipt already used on another order, by file hash or receipt number', async () => {
    const { prisma, notifier, service } = setup({ duplicates: [{ orderNumber: 'ORD-99-1' }] });
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');

    expect(check?.verdict).toBe('SUSPICIOUS');
    expect(check?.duplicateOrderNumbers).toEqual(['ORD-99-1']);
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      id: { not: 'o1' },
      paymentReceiptUploadedAt: { lt: new Date('2026-12-12T14:06:00.000Z') },
      OR: [{ receiptHash: 'h1' }, { receiptNumber: 'QR1234567890' }],
    });
    expect(notifier.send).toHaveBeenCalledTimes(2);
    expect(notifier.send.mock.calls[1][0]).toContain('Подозрительный чек: ORD-100-1');
    expect(notifier.send.mock.calls[1][0]).toContain('ORD-99-1');
  });

  it('alerts about the new receipt before reading it, and sends no follow-up for a clean one', async () => {
    const { reader, notifier, service } = setup();
    reader.read.mockImplementationOnce(async () => {
      expect(notifier.send).toHaveBeenCalledTimes(1);
      return { text: OCR_RU, engine: 'ocr' };
    });
    await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');
    expect(notifier.send).toHaveBeenCalledTimes(1);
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
    const { reader, notifier, service } = setup();
    expect(await service.analyze('o1', 'other-hash', Buffer.from('x'), 'image/png')).toBeNull();
    expect(reader.read).not.toHaveBeenCalled();
    expect(notifier.send).not.toHaveBeenCalled();
  });

  it('drops the result and sends no follow-up when the receipt was replaced during reading', async () => {
    const { notifier, service } = setup({ updated: 0, duplicates: [{ orderNumber: 'ORD-99-1' }] });
    expect(await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png')).toBeNull();
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('still alerts, marked not checked, when reading is turned off', async () => {
    process.env.RECEIPT_OCR_ENABLED = 'false';
    const { reader, notifier, service } = setup();
    const check = await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png');
    expect(reader.read).not.toHaveBeenCalled();
    expect(check?.verdict).toBe('NOT_CHECKED');
    expect(notifier.send).toHaveBeenCalled();
  });

  it('survives a reader failure and reports the receipt as unreadable', async () => {
    const { reader, service } = setup();
    reader.read.mockRejectedValueOnce(new Error('boom'));
    expect((await service.analyze('o1', 'h1', Buffer.from('x'), 'image/png'))?.verdict).toBe('UNREADABLE');
  });
});

describe('PaymentReviewService.remindOverdueReviews', () => {
  afterEach(() => {
    delete process.env.RECEIPT_REVIEW_MINUTES;
  });

  it('reminds once per receipt waiting longer than the review window', async () => {
    process.env.RECEIPT_REVIEW_MINUTES = '15';
    const now = new Date('2026-12-12T15:00:00.000Z');
    const { prisma, notifier, service } = setup();
    prisma.order.findMany.mockResolvedValueOnce([
      { id: 'o1', orderNumber: 'ORD-1', payAmount: 4497, totalAmount: 4500, paymentReceiptUploadedAt: new Date('2026-12-12T14:40:00.000Z') },
      { id: 'o2', orderNumber: 'ORD-2', payAmount: null, totalAmount: 3000, paymentReceiptUploadedAt: new Date('2026-12-12T14:30:00.000Z') },
    ]);
    prisma.order.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    expect(await service.remindOverdueReviews(now)).toBe(1);

    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.paymentReceiptUploadedAt).toEqual({ lt: new Date('2026-12-12T14:45:00.000Z') });
    expect(where.receiptReviewRemindedAt).toBeNull();
    expect(where.receiptHash).toEqual({ not: null });
    expect(prisma.order.updateMany.mock.calls[0][0].where).toMatchObject({ id: 'o1', receiptReviewRemindedAt: null });
    expect(notifier.send).toHaveBeenCalledTimes(1);
    expect(notifier.send.mock.calls[0][0]).toContain('20 мин: ORD-1');
  });
});

describe('AdminNotifierService', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('stays off without a bot token and chat id', async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_ADMIN_CHAT_ID;
    const fetchSpy = jest.spyOn(global, 'fetch');
    const notifier = new AdminNotifierService();
    expect(await notifier.send('hi')).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts to the configured chat and reports failures without throwing', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'token';
    process.env.TELEGRAM_ADMIN_CHAT_ID = '42';
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: true } as Response);
    const notifier = new AdminNotifierService();
    expect(await notifier.send('hi')).toBe(true);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.telegram.org/bottoken/sendMessage');
    expect(JSON.parse(fetchSpy.mock.calls[0][1]!.body as string)).toMatchObject({ chat_id: '42', text: 'hi' });

    fetchSpy.mockRejectedValueOnce(new Error('network'));
    expect(await notifier.send('hi')).toBe(false);
  });

  it('builds the CRM link only when CRM_PUBLIC_URL is set', () => {
    delete process.env.CRM_PUBLIC_URL;
    expect(new AdminNotifierService().orderLink('o1')).toBeNull();
    process.env.CRM_PUBLIC_URL = 'https://crm.example.kz/';
    expect(new AdminNotifierService().orderLink('o1')).toBe('https://crm.example.kz/orders?order=o1');
  });
});
