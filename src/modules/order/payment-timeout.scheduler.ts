import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { OrderService } from './order.service';

const SWEEP_INTERVAL_MS = 30_000;

/** Cancels unpaid orders whose payment window has passed, so the client app no longer has to. */
@Injectable()
export class PaymentTimeoutScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PaymentTimeoutScheduler.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly orders: OrderService) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async sweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const cancelled = await this.orders.cancelExpiredUnpaidOrders();
      if (cancelled > 0) {
        this.logger.log(`Cancelled ${cancelled} unpaid order(s) after the payment window`);
      }
    } catch (err) {
      this.logger.error('Payment timeout sweep failed', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }
}
