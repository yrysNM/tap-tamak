import { evaluateReceipt, parseReceiptText, type ReceiptExpectation } from './receipt-text';
import { effectivePayAmount, pickPayAmount, uniqueDiscountMax } from './pay-amount';

// Real tesseract output (rus+kaz+eng, automatic layout) for two test receipts drawn locally.
const OCR_RU = `Перевод успешно выполнен
4497 т
Получатель Ырысбек Н.
Телефон +7 706 *** ** 44
Дата и время 12.12.2026 19:05
№ квитанции QR1234567890
Комиссия от`;

const OCR_KK = `Аударым сэтт! жасалды
3 000 Т
Алушы Ырысбек Н.
Күні мен уақыты 12 желтоқсан 2026, 19:20
Түбіртек № К788776655`;

// 19:00 Almaty time on 12.12.2026.
const ORDER_CREATED = new Date('2026-12-12T14:00:00.000Z');

function expectation(over: Partial<ReceiptExpectation> = {}): ReceiptExpectation {
  return {
    payAmount: 4497,
    totalAmount: 4500,
    orderCreatedAt: ORDER_CREATED,
    recipientPhone: '+77064080244',
    recipientName: 'Ырысбек',
    now: new Date('2026-12-12T14:10:00.000Z'),
    ...over,
  };
}

describe('parseReceiptText', () => {
  it('reads amount with OCR-mangled ₸, receipt number and local time', () => {
    const parsed = parseReceiptText(OCR_RU);
    expect(parsed.amounts).toContain(4497);
    expect(parsed.receiptNumber).toBe('QR1234567890');
    expect(parsed.paidAt?.toISOString()).toBe('2026-12-12T14:05:00.000Z');
  });

  it('reads a Kazakh receipt with a month name and spaced thousands', () => {
    const parsed = parseReceiptText(OCR_KK);
    expect(parsed.amounts).toEqual([3000]);
    expect(parsed.receiptNumber).toBe('788776655');
    expect(parsed.paidAt?.toISOString()).toBe('2026-12-12T14:20:00.000Z');
  });

  it('does not take a time split over a line break for an amount', () => {
    expect(parseReceiptText('12.12.2026, 19:20\nТүбіртек').amounts).toEqual([]);
  });

  it('reads PDF-style text with ₸ and a "Сумма" label', () => {
    const parsed = parseReceiptText('Сумма: 12 345,00 ₸\nКвитанция № 9988776655');
    expect(parsed.amounts).toEqual([12345]);
    expect(parsed.receiptNumber).toBe('9988776655');
  });
});

describe('evaluateReceipt', () => {
  it('looks fine when amount, recipient and time match', () => {
    const result = evaluateReceipt(parseReceiptText(OCR_RU), expectation(), [], 'ocr');
    expect(result).toMatchObject({ verdict: 'LOOKS_OK', amount: 'MATCH', recipient: 'MATCH', time: 'OK' });
  });

  it('asks for a manual check when the plain total was paid instead of the exact amount', () => {
    const result = evaluateReceipt(parseReceiptText(OCR_RU), expectation({ payAmount: 4490, totalAmount: 4497 }), [], 'ocr');
    expect(result.verdict).toBe('CHECK');
    expect(result.amount).toBe('TOTAL');
    expect(result.reasons).toContain('PAID_TOTAL_NOT_EXACT');
  });

  it('ignores the expected figure when it is only in a comment, not next to ₸', () => {
    const text = OCR_RU.replace('4497 т', 'Сумма 500 ₸').replace('Комиссия от', 'Комментарий 4497');
    const result = evaluateReceipt(parseReceiptText(text), expectation(), [], 'ocr');
    expect(result.amount).toBe('MISMATCH');
    expect(result.verdict).toBe('SUSPICIOUS');
  });

  it('does not call it fine when another sum stands beside the expected one', () => {
    const text = OCR_RU.replace('Комиссия от', 'Сумма 500 ₸');
    const result = evaluateReceipt(parseReceiptText(text), expectation(), [], 'ocr');
    expect(result.verdict).toBe('CHECK');
    expect(result.reasons).toContain('SEVERAL_AMOUNTS');
  });

  it('matches the masked recipient phone by its visible last digits, not by a year', () => {
    const noName = OCR_RU.replace('Ырысбек Н.', 'А. Б.');
    expect(evaluateReceipt(parseReceiptText(noName), expectation(), [], 'ocr').recipient).toBe('MATCH');
    const otherPhone = noName.replace('** 44', '** 17');
    expect(evaluateReceipt(parseReceiptText(otherPhone), expectation({ recipientPhone: '+77010002026' }), [], 'ocr').recipient).toBe('MISMATCH');
  });

  it('takes the first name from a configured "Name.A" form', () => {
    const text = OCR_RU.replace('Ырысбек Н.', 'Ерлан А.').replace('** 44', '** 00');
    const result = evaluateReceipt(parseReceiptText(text), expectation({ recipientName: 'Ерлан.A', recipientPhone: null }), [], 'ocr');
    expect(result.recipient).toBe('MATCH');
  });

  it('never says fine when no recipient is configured', () => {
    const result = evaluateReceipt(parseReceiptText(OCR_RU), expectation({ recipientPhone: null, recipientName: null }), [], 'ocr');
    expect(result.recipient).toBe('UNKNOWN');
    expect(result.verdict).toBe('CHECK');
    expect(result.reasons).toContain('RECIPIENT_NOT_CONFIGURED');
  });

  it('is suspicious when the receipt shows another amount', () => {
    const result = evaluateReceipt(parseReceiptText(OCR_KK), expectation(), [], 'ocr');
    expect(result.verdict).toBe('SUSPICIOUS');
    expect(result.amount).toBe('MISMATCH');
    expect(result.amountsFound).toEqual([3000]);
  });

  it('is suspicious when the receipt is older than the order', () => {
    const result = evaluateReceipt(
      parseReceiptText(OCR_RU),
      expectation({ orderCreatedAt: new Date('2026-12-12T15:00:00.000Z') }),
      [],
      'ocr',
    );
    expect(result.verdict).toBe('SUSPICIOUS');
    expect(result.reasons).toContain('RECEIPT_BEFORE_ORDER');
  });

  it('is suspicious when the same receipt was used on another order, even if unreadable', () => {
    expect(evaluateReceipt(parseReceiptText(OCR_RU), expectation(), ['ORD-1'], 'ocr').verdict).toBe('SUSPICIOUS');
    expect(evaluateReceipt(null, expectation(), ['ORD-1'], 'ocr').verdict).toBe('SUSPICIOUS');
  });

  it('asks for a manual check when only the recipient is missing', () => {
    const result = evaluateReceipt(parseReceiptText(OCR_RU), expectation({ recipientPhone: '+77010000000', recipientName: 'Айгуль' }), [], 'ocr');
    expect(result.verdict).toBe('CHECK');
    expect(result.recipient).toBe('MISMATCH');
  });

  it('reports unreadable and not-checked receipts', () => {
    expect(evaluateReceipt(parseReceiptText('...'), expectation(), [], 'ocr').verdict).toBe('UNREADABLE');
    expect(evaluateReceipt(null, expectation(), [], 'none').verdict).toBe('NOT_CHECKED');
  });
});

describe('pickPayAmount', () => {
  afterEach(() => {
    delete process.env.PAYMENT_UNIQUE_DISCOUNT_MAX;
  });

  it('keeps the total when nobody else uses it', () => {
    expect(pickPayAmount(4500, new Set([3000]))).toBe(4500);
  });

  it('takes the smallest free discount when the total is taken', () => {
    expect(pickPayAmount(4500, new Set([4500, 4499]))).toBe(4498);
  });

  it('never goes above the total and gives up at the limit', () => {
    expect(pickPayAmount(4500, new Set([4500, 4499, 4498]), 2)).toBe(4500);
    expect(pickPayAmount(1, new Set([1]), 99)).toBe(1);
  });

  it('reads the limit from the environment, 0 turns it off', () => {
    expect(uniqueDiscountMax()).toBe(99);
    process.env.PAYMENT_UNIQUE_DISCOUNT_MAX = '0';
    expect(uniqueDiscountMax()).toBe(0);
    expect(pickPayAmount(4500, new Set([4500]))).toBe(4500);
    process.env.PAYMENT_UNIQUE_DISCOUNT_MAX = 'abc';
    expect(uniqueDiscountMax()).toBe(99);
  });

  it('falls back to the total on legacy orders', () => {
    expect(effectivePayAmount({ payAmount: null, totalAmount: 4500 })).toBe(4500);
    expect(effectivePayAmount({ payAmount: 4497, totalAmount: 4500 })).toBe(4497);
  });
});
