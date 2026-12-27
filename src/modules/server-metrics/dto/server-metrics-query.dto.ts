import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export const METRIC_RANGES = {
  '1h': { seconds: 3600, bucketSeconds: 60 },
  '24h': { seconds: 24 * 3600, bucketSeconds: 600 },
  '7d': { seconds: 7 * 24 * 3600, bucketSeconds: 3600 },
} as const;

export type MetricRange = keyof typeof METRIC_RANGES;

export class ServerMetricsQueryDto {
  @ApiPropertyOptional({ enum: Object.keys(METRIC_RANGES), default: '1h' })
  @IsOptional()
  @IsIn(Object.keys(METRIC_RANGES))
  range: MetricRange = '1h';
}
