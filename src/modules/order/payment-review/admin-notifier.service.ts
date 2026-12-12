import { Injectable, Logger } from '@nestjs/common';

const SEND_TIMEOUT_MS = 10_000;

/**
 * Sends short operator alerts to a Telegram chat. Off unless TELEGRAM_BOT_TOKEN and
 * TELEGRAM_ADMIN_CHAT_ID are set. Messages carry order numbers and amounts only, never customer data.
 */
@Injectable()
export class AdminNotifierService {
  private readonly logger = new Logger(AdminNotifierService.name);

  get enabled(): boolean {
    return !!(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_ADMIN_CHAT_ID?.trim());
  }

  /** CRM link to the order, when CRM_PUBLIC_URL is set. */
  orderLink(orderId: string): string | null {
    const base = process.env.CRM_PUBLIC_URL?.trim().replace(/\/+$/, '');
    return base ? `${base}/orders?order=${encodeURIComponent(orderId)}` : null;
  }

  async send(text: string): Promise<boolean> {
    if (!this.enabled) return false;
    const token = process.env.TELEGRAM_BOT_TOKEN!.trim();
    const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID!.trim();
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`Telegram alert failed: HTTP ${res.status}`);
        return false;
      }
      return true;
    } catch (err) {
      this.logger.warn(`Telegram alert failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
}
