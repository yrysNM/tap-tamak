import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/** Whole days including today; one day is shown by the hour. */
export const SITE_RANGES = {
  today: { days: 1, bucketSeconds: 3600 },
  '7d': { days: 7, bucketSeconds: 86400 },
  '30d': { days: 30, bucketSeconds: 86400 },
  '90d': { days: 90, bucketSeconds: 86400 },
} as const;

export type SiteRange = keyof typeof SITE_RANGES;

export class SiteAnalyticsQueryDto {
  @ApiPropertyOptional({ enum: Object.keys(SITE_RANGES), default: '7d' })
  @IsOptional()
  @IsIn(Object.keys(SITE_RANGES))
  range: SiteRange = '7d';
}
