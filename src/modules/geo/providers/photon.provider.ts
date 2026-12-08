import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GeoAddress,
  GeoProvider,
  GeoReverseParams,
  GeoSearchParams,
  joinParts,
} from '../geo.types';

interface PhotonProperties {
  name?: string;
  housenumber?: string;
  street?: string;
  district?: string;
  locality?: string;
  city?: string;
  countrycode?: string;
  type?: string;
}

interface PhotonResponse {
  features?: Array<{
    geometry: { coordinates: [number, number] };
    properties: PhotonProperties;
  }>;
}

/** Photon (komoot, OSM). Free, no key; used as fallback / second source. */
@Injectable()
export class PhotonProvider implements GeoProvider {
  readonly name = 'photon' as const;
  private readonly logger = new Logger(PhotonProvider.name);

  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string {
    return (
      this.config.get<string>('geo.photonBaseUrl') ?? 'https://photon.komoot.io'
    ).replace(/\/$/, '');
  }

  private get timeoutMs(): number {
    return this.config.get<number>('geo.timeoutMs') ?? 4000;
  }

  isEnabled(): boolean {
    return true;
  }

  async search(p: GeoSearchParams): Promise<GeoAddress[]> {
    const { bbox } = p;
    const params = new URLSearchParams({
      q: p.q,
      lat: String(p.lat),
      lon: String(p.lng),
      limit: String(p.limit),
      bbox: `${bbox.minLng},${bbox.minLat},${bbox.maxLng},${bbox.maxLat}`,
    });
    // Photon only supports a few languages; "default" returns local (ru/kk) names.
    if (p.lang === 'en') params.set('lang', 'en');
    const data = await this.get(`${this.baseUrl}/api/?${params}`);
    return this.mapAll(data);
  }

  async reverse(p: GeoReverseParams): Promise<GeoAddress | null> {
    const params = new URLSearchParams({
      lat: String(p.lat),
      lon: String(p.lng),
      limit: '1',
    });
    if (p.lang === 'en') params.set('lang', 'en');
    const data = await this.get(`${this.baseUrl}/reverse?${params}`);
    const first = this.mapAll(data)[0];
    return first ? { ...first, lat: p.lat, lng: p.lng } : null;
  }

  private async get(url: string): Promise<PhotonResponse> {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'TapTamak/1.0' },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      this.logger.warn(`Photon responded ${res.status}`);
      throw new Error(`photon_${res.status}`);
    }
    return (await res.json()) as PhotonResponse;
  }

  private mapAll(data: PhotonResponse): GeoAddress[] {
    const out: GeoAddress[] = [];
    for (const f of data.features ?? []) {
      const [lng, lat] = f.geometry?.coordinates ?? [];
      const props = f.properties ?? {};
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (props.countrycode && props.countrycode.toUpperCase() !== 'KZ') continue;
      const streetLine = [props.street, props.housenumber].filter(Boolean).join(' ');
      const district = props.district ?? props.locality;
      const displayName = joinParts([
        streetLine,
        props.name && props.name !== props.street ? props.name : undefined,
        district,
        props.city,
      ]);
      if (!displayName) continue;
      out.push({
        lat,
        lng,
        displayName,
        street: props.street,
        houseNumber: props.housenumber,
        district,
        city: props.city,
        precise: !!props.housenumber || props.type === 'house',
        source: this.name,
      });
    }
    return out;
  }
}
