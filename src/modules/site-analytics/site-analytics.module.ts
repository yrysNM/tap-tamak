import { Module } from '@nestjs/common';
import { CrmSiteAnalyticsController } from './crm-site-analytics.controller';
import { SiteAnalyticsService } from './site-analytics.service';
import { SiteEventsController } from './site-events.controller';

// SiteEventsController's rate limit uses the global ThrottlerModule set up in CookLeadModule.
@Module({
  controllers: [SiteEventsController, CrmSiteAnalyticsController],
  providers: [SiteAnalyticsService],
})
export class SiteAnalyticsModule {}
