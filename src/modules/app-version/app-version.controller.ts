import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../core/auth/decorators/public.decorator';
import type { MinAppVersions } from './app-version.util';

@ApiTags('app-version')
@Public()
@Controller('app-version')
export class AppVersionController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  @ApiOperation({
    summary: 'Oldest mobile app version still allowed, per store',
    description: 'An app below `minVersion` shows a blocking update screen. null = no limit.',
  })
  get() {
    const min = this.config.getOrThrow<MinAppVersions>('mobileMinVersion');
    return {
      android: { minVersion: min.android },
      ios: { minVersion: min.ios },
    };
  }
}
