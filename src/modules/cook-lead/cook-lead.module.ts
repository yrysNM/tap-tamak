import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from '../../core/database/prisma.module';
import { CookLeadService } from './cook-lead.service';
import { TildaWebhookController } from './tilda-webhook.controller';
import { SiteLeadsController } from './site-leads.controller';
import { CrmCookLeadsController } from './crm-cook-leads.controller';
import { TildaWebhookSecretGuard } from './guards/tilda-webhook-secret.guard';

@Module({
  imports: [
    PrismaModule,
    // Applies only where SiteLeadThrottlerGuard is used.
    ThrottlerModule.forRoot([{ ttl: 10 * 60_000, limit: 5 }]),
  ],
  providers: [CookLeadService, TildaWebhookSecretGuard],
  controllers: [
    TildaWebhookController,
    SiteLeadsController,
    CrmCookLeadsController,
  ],
  exports: [CookLeadService],
})
export class CookLeadModule {}
