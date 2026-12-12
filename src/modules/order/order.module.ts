import { Module } from '@nestjs/common';
import { OrderService } from './order.service';
import { OrderController } from './order.controller';
import { CrmOrdersController } from './crm-orders.controller';
import { PrismaModule } from '../../core/database/prisma.module';
import { PaymentTimeoutScheduler } from './payment-timeout.scheduler';
import { AdminNotifierService } from './payment-review/admin-notifier.service';
import { PaymentReviewService } from './payment-review/payment-review.service';
import { ReceiptReaderService } from './payment-review/receipt-reader.service';

@Module({
  imports: [PrismaModule],
  providers: [OrderService, PaymentTimeoutScheduler, PaymentReviewService, ReceiptReaderService, AdminNotifierService],
  controllers: [OrderController, CrmOrdersController],
  exports: [OrderService],
})
export class OrderModule {}
 
