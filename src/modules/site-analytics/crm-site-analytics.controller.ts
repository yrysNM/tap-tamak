import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../core/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../core/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/auth/guards/roles.guard';
import { SiteAnalyticsQueryDto } from './dto/site-analytics-query.dto';
import { SiteAnalyticsService } from './site-analytics.service';

@ApiTags('crm')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('crm/site-analytics')
export class CrmSiteAnalyticsController {
  constructor(private readonly analytics: SiteAnalyticsService) {}

  @Get()
  @ApiOperation({
    summary: 'Landing site visitors and button clicks (admin)',
    description: 'Totals, history, buttons, pages and sources for the range.',
  })
  getAnalytics(@Query() query: SiteAnalyticsQueryDto) {
    return this.analytics.getAnalytics(query.range);
  }
}
