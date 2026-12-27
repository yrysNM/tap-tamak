import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../core/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../core/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../core/auth/guards/roles.guard';
import { ServerMetricsQueryDto } from './dto/server-metrics-query.dto';
import { ServerMetricsService } from './server-metrics.service';

@ApiTags('crm')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('crm/server-metrics')
export class CrmServerMetricsController {
  constructor(private readonly metrics: ServerMetricsService) {}

  @Get()
  @ApiOperation({
    summary: 'Server load (admin)',
    description:
      'Current CPU, memory, disk and database state of the server, and its load history for the range.',
  })
  getMetrics(@Query() query: ServerMetricsQueryDto) {
    return this.metrics.getMetrics(query.range);
  }
}
