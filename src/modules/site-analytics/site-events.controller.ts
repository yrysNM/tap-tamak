import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../core/auth/decorators/public.decorator';
import { SiteLeadThrottlerGuard } from '../cook-lead/guards/site-lead-throttler.guard';
import { CreateSiteEventDto } from './dto/create-site-event.dto';
import { SiteAnalyticsService } from './site-analytics.service';

@ApiTags('site')
@Controller('site-events')
export class SiteEventsController {
  constructor(private readonly analytics: SiteAnalyticsService) {}

  // Phones of one mobile operator can share an address, so the limit is loose.
  @Public()
  @UseGuards(SiteLeadThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post()
  @HttpCode(202)
  @ApiOperation({
    summary: 'Page view or button click on the landing site',
    description:
      'Public, at most 120 requests a minute from one address (then 429).',
  })
  async create(@Body() dto: CreateSiteEventDto): Promise<{ ok: true }> {
    await this.analytics.record(dto);
    return { ok: true };
  }
}
