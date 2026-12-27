import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { CrmServerMetricsController } from './crm-server-metrics.controller';
import { MetricsCollectorService } from './metrics-collector.service';
import { RequestStatsMiddleware } from './request-stats.middleware';
import { RequestStatsService } from './request-stats.service';
import { ServerMetricsService } from './server-metrics.service';

@Module({
  controllers: [CrmServerMetricsController],
  providers: [
    RequestStatsService,
    MetricsCollectorService,
    ServerMetricsService,
  ],
})
export class ServerMetricsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestStatsMiddleware).forRoutes('*');
  }
}
