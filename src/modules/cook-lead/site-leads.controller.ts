import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../core/auth/decorators/public.decorator';
import { CookLeadService } from './cook-lead.service';
import { CreateCookApplicationDto } from './dto/create-cook-application.dto';
import { CreateSiteLeadDto } from './dto/create-site-lead.dto';
import { SiteLeadThrottlerGuard } from './guards/site-lead-throttler.guard';

@ApiTags('site')
@Controller('site-leads')
export class SiteLeadsController {
  constructor(private readonly cookLeadService: CookLeadService) {}

  @Public()
  @UseGuards(SiteLeadThrottlerGuard)
  @Post()
  @ApiOperation({
    summary: 'Contact form of the landing site',
    description:
      'Public, at most 5 requests per 10 minutes from one address (then 429). ' +
      'Shown in the CRM on the "Заявки с сайта" page.',
  })
  async create(@Body() dto: CreateSiteLeadDto): Promise<{ ok: true }> {
    // A bot gets the same answer as a person, so it does not learn to skip the trap.
    if (!dto.website) {
      await this.cookLeadService.createFromSite(dto);
    }
    return { ok: true };
  }

  @Public()
  @UseGuards(SiteLeadThrottlerGuard)
  @Post('cook')
  @ApiOperation({
    summary: 'Cook questionnaire of the landing site',
    description:
      'Public, at most 5 requests per 10 minutes from one address (then 429). ' +
      'Shown in the CRM on the "Заявки поваров" page.',
  })
  async createCookApplication(
    @Body() dto: CreateCookApplicationDto,
  ): Promise<{ ok: true }> {
    if (!dto.website) {
      await this.cookLeadService.createCookApplication(dto);
    }
    return { ok: true };
  }
}
