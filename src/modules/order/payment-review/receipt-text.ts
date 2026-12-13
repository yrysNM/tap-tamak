/**
 * Reads a Kaspi transfer receipt (OCR or PDF text) and compares it with the order.
 * The result only helps the operator: a screenshot is easy to fake, so it never proves payment.
 */

/** Kazakhstan has used a single UTC+5 zone since 2024; receipts show local time. */
const KZ_UTC_OFFSET_MINUTES = 5 * 60;
/** Receipt time may be a little before the order (clock drift, slow checkout). */
const RECEIPT_TIME_GRACE_MS = 10 * 60_000;
const MIN_READABLE_TEXT = 20;

export type ReceiptVerdict = 'LOOKS_OK' | 'CHECK' | 'SUSPICIOUS' | 'UNREADABLE' | 'NOT_CHECKED';
export type AmountCheck = 'MATCH' | 'TOTAL' | 'MISMATCH' | 'NOT_FOUND';
export type RecipientCheck = 'MATCH' | 'MISMATCH' | 'UNKNOWN';
export type TimeCheck = 'OK' | 'BEFORE_ORDER' | 'NOT_FOUND';

export interface ParsedReceipt {
  /** Amounts written next to a currency mark (₸, тг, KZT) or a "Сумма/Сома" label. */
  amounts: number[];
  receiptNumber: string | null;
  /** Receipt date/time converted to UTC. */
  paidAt: Date | null;
  text: string;
}

export interface ReceiptExpectation {
  payAmount: number;
  totalAmount: number;
  orderCreatedAt: Date;
  recipientPhone?: string | null;
  recipientName?: string | null;
  now?: Date;
}

export interface ReceiptCheckResult {
  verdict: ReceiptVerdict;
  amount: AmountCheck;
  recipient: RecipientCheck;
  time: TimeCheck;
  amountsFound: number[];
  expectedAmount: number;
  receiptNumber: string | null;
  paidAt: string | null;
  duplicateOrderNumbers: string[];
  reasons: string[];
  engine: 'pdf' | 'ocr' | 'none';
  checkedAt: string;
}

const AMOUNT = String.raw`(\d{1,3}(?:[ \u00a0\u202f\u2009]\d{3})+|\d{2,7})(?:[.,]\d{1,2})?`;
// OCR often reads ₸ as a Latin or Cyrillic T. `\b` does not work next to Cyrillic, hence the letter lookahead.
const CURRENCY_AFTER = new RegExp(
  String.raw`(?<![\d.,])${AMOUNT}[ \t\u00a0]*(?:₸|тг|т|t|kzt|тенге|теңге)(?!\p{L})`,
  'giu',
);
const LABEL_BEFORE = new RegExp(String.raw`(?:сумма|сома|итого|барлығы|amount)[^\d\n]{0,20}?(?<![\d.,])${AMOUNT}`, 'giu');
const RECEIPT_NO = /(?:квитанц\w*|чек\w*|түбіртек\w*|транзакц\w*|transaction|номер|№)[^\n\dA-Za-z]{0,30}([A-Za-z]{0,4}\d[\dA-Za-z-]{5,})/i;
const DOTTED_DATE = /(\d{2})[./](\d{2})[./](\d{4})\D{1,6}(\d{1,2}):(\d{2})/;
const WORD_DATE = /(\d{1,2})\s+([а-яёәіңғүұқөһ]+)\s+(\d{4})\D{1,6}(\d{1,2}):(\d{2})/i;

const MONTHS: Record<string, number> = {
  январ: 1, феврал: 2, март: 3, апрел: 4, мая: 5, май: 5, июн: 6, июл: 7, август: 8, сентябр: 9, октябр: 10, ноябр: 11, декабр: 12,
  қаңтар: 1, ақпан: 2, наурыз: 3, сәуір: 4, мамыр: 5, маусым: 6, шілде: 7, тамыз: 8, қыркүйек: 9, қазан: 10, қараша: 11, желтоқсан: 12,
};

function toInt(raw: string): number {
  return Number(raw.replace(/[^\d]/g, ''));
}

function collect(re: RegExp, text: string): number[] {
  return [...text.matchAll(re)].map((m) => toInt(m[1])).filter((n) => n >= 10);
}

function monthOf(word: string): number | null {
  const lower = word.toLowerCase();
  const key = Object.keys(MONTHS).find((k) => lower.startsWith(k));
  return key ? MONTHS[key] : null;
}

function localToUtc(year: number, month: number, day: number, hour: number, minute: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - KZ_UTC_OFFSET_MINUTES * 60_000);
}

function parsePaidAt(text: string): Date | null {
  const dotted = text.match(DOTTED_DATE);
  if (dotted) {
    const [, d, m, y, h, min] = dotted;
    return localToUtc(+y, +m, +d, +h, +min);
  }
  const worded = text.match(WORD_DATE);
  if (worded) {
    const month = monthOf(worded[2]);
    if (month) return localToUtc(+worded[3], month, +worded[1], +worded[4], +worded[5]);
  }
  return null;
}

export function parseReceiptText(raw: string): ParsedReceipt {
  const text = raw.replace(/\r/g, '');
  const amounts = [...new Set([...collect(CURRENCY_AFTER, text), ...collect(LABEL_BEFORE, text)])];
  return {
    amounts,
    receiptNumber: text.match(RECEIPT_NO)?.[1]?.toUpperCase() ?? null,
    paidAt: parsePaidAt(text),
    text,
  };
}

// Only an amount next to ₸ or a "Сумма" label counts: the same digits in a comment or a receipt number prove nothing.
function checkAmount(parsed: ParsedReceipt, exp: ReceiptExpectation): AmountCheck {
  if (parsed.amounts.includes(exp.payAmount)) return 'MATCH';
  if (parsed.amounts.includes(exp.totalAmount)) return 'TOTAL';
  return parsed.amounts.length ? 'MISMATCH' : 'NOT_FOUND';
}

/** Other sums of 100 ₸ or more beside the expected one: a comment could carry the expected figure. */
function hasOtherAmounts(parsed: ParsedReceipt, exp: ReceiptExpectation): boolean {
  return parsed.amounts.some((a) => a !== exp.payAmount && a !== exp.totalAmount && a >= 100);
}

// Kaspi masks the recipient's number (+7 706 *** ** 44): compare the digits that stay visible at its end.
const PHONE_LIKE = /(?:\+7|(?<!\d)8)[\s(-]*\d{3}[\s)-]*[\d*•xх\s-]{5,}/giu;

function phoneShown(parsed: ParsedReceipt, phone: string): boolean {
  const want = phone.replace(/\D/g, '');
  if (want.length < 10) return false;
  return [...parsed.text.matchAll(PHONE_LIKE)].some((m) => {
    const tail = m[0].match(/(\d[\d\s-]*)$/)?.[1].replace(/\D/g, '') ?? '';
    return tail.length >= 2 && want.endsWith(tail);
  });
}

function checkRecipient(parsed: ParsedReceipt, exp: ReceiptExpectation): RecipientCheck {
  const phone = exp.recipientPhone ?? '';
  const nameToken = (exp.recipientName ?? '').trim().split(/[\s.,]+/)[0]?.toLowerCase() ?? '';
  if (!phone.trim() && nameToken.length < 3) return 'UNKNOWN';
  const byPhone = !!phone.trim() && phoneShown(parsed, phone);
  const byName = nameToken.length >= 3 && parsed.text.toLowerCase().includes(nameToken);
  return byPhone || byName ? 'MATCH' : 'MISMATCH';
}

function checkTime(parsed: ParsedReceipt, exp: ReceiptExpectation): TimeCheck {
  if (!parsed.paidAt) return 'NOT_FOUND';
  return parsed.paidAt.getTime() < exp.orderCreatedAt.getTime() - RECEIPT_TIME_GRACE_MS ? 'BEFORE_ORDER' : 'OK';
}

/** Verdict for the operator. Duplicates come from the database, everything else from the text. */
export function evaluateReceipt(
  parsed: ParsedReceipt | null,
  exp: ReceiptExpectation,
  duplicateOrderNumbers: string[],
  engine: ReceiptCheckResult['engine'],
): ReceiptCheckResult {
  const base = {
    expectedAmount: exp.payAmount,
    duplicateOrderNumbers,
    engine,
    checkedAt: (exp.now ?? new Date()).toISOString(),
  };
  const reasons: string[] = [];
  if (duplicateOrderNumbers.length) reasons.push('DUPLICATE');

  const readable = !!parsed && parsed.text.replace(/\s/g, '').length >= MIN_READABLE_TEXT;
  if (!parsed || !readable) {
    if (engine !== 'none') reasons.push('UNREADABLE');
    return {
      ...base,
      verdict: duplicateOrderNumbers.length ? 'SUSPICIOUS' : engine === 'none' ? 'NOT_CHECKED' : 'UNREADABLE',
      amount: 'NOT_FOUND',
      recipient: 'UNKNOWN',
      time: 'NOT_FOUND',
      amountsFound: [],
      receiptNumber: parsed?.receiptNumber ?? null,
      paidAt: null,
      reasons,
    };
  }

  const amount = checkAmount(parsed, exp);
  const recipient = checkRecipient(parsed, exp);
  const time = checkTime(parsed, exp);
  if (amount === 'MISMATCH') reasons.push('AMOUNT_MISMATCH');
  if (amount === 'NOT_FOUND') reasons.push('AMOUNT_NOT_FOUND');
  if (amount === 'TOTAL') reasons.push('PAID_TOTAL_NOT_EXACT');
  const otherAmounts = amount === 'MATCH' && hasOtherAmounts(parsed, exp);
  if (otherAmounts) reasons.push('SEVERAL_AMOUNTS');
  if (recipient === 'UNKNOWN') reasons.push('RECIPIENT_NOT_CONFIGURED');
  if (recipient === 'MISMATCH') reasons.push('RECIPIENT_MISMATCH');
  if (time === 'BEFORE_ORDER') reasons.push('RECEIPT_BEFORE_ORDER');
  if (time === 'NOT_FOUND') reasons.push('TIME_NOT_FOUND');

  let verdict: ReceiptVerdict = 'CHECK';
  // OCR misreads names and digits, so a missing recipient only asks for a closer look.
  // The plain total is not "OK": another open order may have been given exactly that amount.
  if (duplicateOrderNumbers.length || amount === 'MISMATCH' || time === 'BEFORE_ORDER') {
    verdict = 'SUSPICIOUS';
  } else if (amount === 'MATCH' && !otherAmounts && time === 'OK' && recipient === 'MATCH') {
    verdict = 'LOOKS_OK';
  }

  return {
    ...base,
    verdict,
    amount,
    recipient,
    time,
    amountsFound: parsed.amounts,
    receiptNumber: parsed.receiptNumber,
    paidAt: parsed.paidAt?.toISOString() ?? null,
    reasons,
  };
}
