import { Module } from '@nestjs/common';
import { GeoController } from './geo.controller';
import { GeoService } from './geo.service';
import { GeoapifyProvider } from './providers/geoapify.provider';
import { PhotonProvider } from './providers/photon.provider';
import { NominatimProvider } from './providers/nominatim.provider';

@Module({
  controllers: [GeoController],
  providers: [GeoService, GeoapifyProvider, PhotonProvider, NominatimProvider],
  exports: [GeoService],
})
export class GeoModule {}
