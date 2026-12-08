import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../core/auth/decorators/public.decorator';
import { GeoReverseQueryDto, GeoSearchQueryDto } from './dto/geo-query.dto';
import { GeoService } from './geo.service';

@ApiTags('geo')
@Public()
@Controller('geo')
export class GeoController {
  constructor(private readonly geo: GeoService) {}

  @Get('search')
  @ApiOperation({
    summary: 'Address search / autocomplete (Almaty)',
    description:
      'Geoapify (when GEOAPIFY_API_KEY is set) + Photon, merged and deduplicated. ' +
      'Returns GeoAddress[]; buildings (precise=true) first. Falls back to street-level ' +
      'results when the house number is unknown.',
  })
  search(@Query() query: GeoSearchQueryDto) {
    return this.geo.search(query);
  }

  @Get('reverse')
  @ApiOperation({
    summary: 'Coordinates → address (for the map pin)',
    description: 'Returns GeoAddress or null. lat/lng in the response are the requested point.',
  })
  reverse(@Query() query: GeoReverseQueryDto) {
    return this.geo.reverse(query);
  }
}
