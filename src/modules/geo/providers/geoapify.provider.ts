import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GeoAddress,
  GeoProvider,
  GeoReverseParams,
  GeoSearchParams,
  joinParts,
} from '../geo.types';

const BASE_URL = 'https://api.geoapify.com/v1/geocode';

interface GeoapifyResult {
  lat: number;
  lon: number;
  formatted?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  district?: string;
  suburb?: string;
  city?: string;
  country_code?: string;
  result_type?: string;
}

/**
 * Geoapify (OSM + OpenAddresses + interpolation).
 * Free plan: 3000 requests/day. Needs GEOAPIFY_API_KEY.
 */
@Injectable()
export class GeoapifyProvider implements GeoProvider {
  readonly name = 'geoapify' as const;
  private readonly logger = new Logger(GeoapifyProvider.name);

  constructor(private readonly config: ConfigService) {}

  private get apiKey(): string | undefined {
    return this.config.get<string>('geo.geoapifyApiKey') || undefined;
  }

  private get timeoutMs(): number {
    return this.config.get<number>('geo.timeoutMs') ?? 4000;
  }

  isEnabled(): boolean {
    return !!this.apiKey;
  }

  async search(p: GeoSearchParams): Promise<GeoAddress[]> {
    const { bbox } = p;
    const params = new URLSearchParams({
      text: p.q,
      filter: `rect:${bbox.minLng},${bbox.minLat},${bbox.maxLng},${bbox.maxLat}`,
      bias: `proximity:${p.lng},${p.lat}`,
      lang: p.lang,
      limit: String(p.limit),
      format: 'json',
      apiKey: this.apiKey!,
    });
    const data = await this.get(`${BASE_URL}/autocomplete?${params}`);
    return (data?.results ?? [])
      .map((r) => this.map(r))
      .filter((a): a is GeoAddress => a !== null);
  }

  async reverse(p: GeoReverseParams): Promise<GeoAddress | null> {
    const params = new URLSearchParams({
      lat: String(p.lat),
      lon: String(p.lng),
      lang: p.lang,
      format: 'json',
      apiKey: this.apiKey!,
    });
    const data = await this.get(`${BASE_URL}/reverse?${params}`);
    const first = data?.results?.[0];
    if (!first) return null;
    const mapped = this.map(first);
    // Keep the exact point the user picked, not the snapped building centroid.
    return mapped ? { ...mapped, lat: p.lat, lng: p.lng } : null;
  }

  private async get(url: string): Promise<{ results?: GeoapifyResult[] } | null> {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      this.logger.warn(`Geoapify responded ${res.status}`);
      throw new Error(`geoapify_${res.status}`);
    }
    return (await res.json()) as { results?: GeoapifyResult[] };
  }

  private map(r: GeoapifyResult): GeoAddress | null {
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) return null;
    if (r.country_code && r.country_code.toLowerCase() !== 'kz') return null;
    const streetLine = joinParts([r.street, r.housenumber]).replace(', ', ' ');
    const district = r.district ?? r.suburb;
    const displayName =
      joinParts([
        streetLine || r.name,
        r.name && r.name !== r.street ? r.name : undefined,
        district,
        r.city,
      ]) || r.formatted || '';
    if (!displayName) return null;
    return {
      lat: r.lat,
      lng: r.lon,
      displayName,
      street: r.street,
      houseNumber: r.housenumber,
      district,
      city: r.city,
      precise: !!r.housenumber || r.result_type === 'building',
      source: this.name,
    };
  }
}
