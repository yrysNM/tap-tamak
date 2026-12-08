import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GeoAddress,
  GeoProvider,
  GeoReverseParams,
  GeoSearchParams,
  joinParts,
} from '../geo.types';

interface NominatimAddress {
  road?: string;
  pedestrian?: string;
  house_number?: string;
  building?: string;
  amenity?: string;
  shop?: string;
  neighbourhood?: string;
  suburb?: string;
  city_district?: string;
  district?: string;
  city?: string;
  town?: string;
  village?: string;
  country_code?: string;
}

interface NominatimPlace {
  lat: string;
  lon: string;
  display_name?: string;
  name?: string;
  type?: string;
  addresstype?: string;
  address?: NominatimAddress;
}

/**
 * OSM Nominatim. Free, no key, but the public server allows max 1 request/second
 * and requires an identifying User-Agent, so calls are serialized here and it is
 * used only as a fallback (reverse when others return nothing, search when the
 * others found nothing). PHOTON-like self-hosting possible via NOMINATIM_BASE_URL.
 */
@Injectable()
export class NominatimProvider implements GeoProvider {
  readonly name = 'nominatim' as const;
  private readonly logger = new Logger(NominatimProvider.name);
  private queue: Promise<unknown> = Promise.resolve();
  private lastCallAt = 0;

  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string {
    return (
      this.config.get<string>('geo.nominatimBaseUrl') ??
      'https://nominatim.openstreetmap.org'
    ).replace(/\/$/, '');
  }

  private get userAgent(): string {
    return this.config.get<string>('geo.userAgent') ?? 'TapTamak/1.0 (address search)';
  }

  private get timeoutMs(): number {
    return this.config.get<number>('geo.timeoutMs') ?? 4000;
  }

  isEnabled(): boolean {
    return this.config.get<boolean>('geo.nominatimEnabled') ?? true;
  }

  async search(p: GeoSearchParams): Promise<GeoAddress[]> {
    const { bbox } = p;
    const params = new URLSearchParams({
      q: p.q,
      format: 'jsonv2',
      addressdetails: '1',
      limit: String(p.limit),
      countrycodes: 'kz',
      viewbox: `${bbox.minLng},${bbox.maxLat},${bbox.maxLng},${bbox.minLat}`,
      bounded: '1',
      'accept-language': p.lang,
    });
    const data = await this.get<NominatimPlace[]>(`${this.baseUrl}/search?${params}`);
    return (Array.isArray(data) ? data : [])
      .map((r) => this.map(r))
      .filter((a): a is GeoAddress => a !== null);
  }

  async reverse(p: GeoReverseParams): Promise<GeoAddress | null> {
    const params = new URLSearchParams({
      lat: String(p.lat),
      lon: String(p.lng),
      format: 'jsonv2',
      addressdetails: '1',
      zoom: '18',
      'accept-language': p.lang,
    });
    const data = await this.get<NominatimPlace & { error?: string }>(
      `${this.baseUrl}/reverse?${params}`,
    );
    if (!data || data.error) return null;
    const mapped = this.map(data);
    return mapped ? { ...mapped, lat: p.lat, lng: p.lng } : null;
  }

  /** Serialize requests: at most one per ~1.1 s (public server policy). */
  private get<T>(url: string): Promise<T> {
    const run = async (): Promise<T> => {
      const wait = this.lastCallAt + 1100 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.lastCallAt = Date.now();
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.logger.warn(`Nominatim responded ${res.status}`);
        throw new Error(`nominatim_${res.status}`);
      }
      return (await res.json()) as T;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private map(r: NominatimPlace): GeoAddress | null {
    const lat = Number(r.lat);
    const lng = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const a = r.address ?? {};
    if (a.country_code && a.country_code.toLowerCase() !== 'kz') return null;
    const street = a.road ?? a.pedestrian;
    const city = a.city ?? a.town ?? a.village;
    const district = a.city_district ?? a.district ?? a.suburb;
    const poi = a.amenity ?? a.shop ?? a.building ?? r.name;
    const streetLine = [street, a.house_number].filter(Boolean).join(' ');
    const displayName =
      joinParts([
        streetLine || poi || a.neighbourhood || a.suburb,
        streetLine && poi && poi !== street ? poi : undefined,
        district,
        city,
      ]) ||
      r.display_name ||
      '';
    if (!displayName) return null;
    return {
      lat,
      lng,
      displayName,
      street,
      houseNumber: a.house_number,
      district,
      city,
      precise: !!a.house_number,
      source: this.name,
    };
  }
}
