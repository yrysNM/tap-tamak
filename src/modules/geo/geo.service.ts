import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GeoapifyProvider } from './providers/geoapify.provider';
import { PhotonProvider } from './providers/photon.provider';
import { NominatimProvider } from './providers/nominatim.provider';
import {
  GeoAddress,
  GeoBBox,
  GeoProvider,
  GeoSearchParams,
  insideBBox,
} from './geo.types';
import { queryVariants, rankResults } from './geo.ranking';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5000;
const DEDUPE_METERS = 40;

/** Common Almaty address abbreviations → full words the geocoders understand. */
const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/(^|[\s,])(г\.?\s*)?алматы(\s*қ\.?)?(?=$|[\s,])/giu, '$1'],
  [/(^|[\s,])мкр(?:-?н)?(?:\.\s*|\s+|(?=\d))/giu, '$1микрорайон '],
  [/(^|[\s,])ш\.?\s*а\.?(?=\s|\d)/giu, '$1шағын аудан '],
  [/(^|[\s,])ул\.?(?=\s)/giu, '$1улица'],
  [/(^|[\s,])пр-?т\.?(?=\s)/giu, '$1проспект'],
  [/(^|[\s,])пр\.(?=\s)/giu, '$1проспект'],
  [/(^|[\s,])даңғ\.(?=\s)/giu, '$1даңғылы'],
  [/(^|[\s,])ave\.?(?=\s)/giu, '$1avenue'],
  [/(^|[\s,])st\.(?=\s)/giu, '$1street'],
  [/(^|[\s,])д\.(?=\s*\d)/giu, '$1'],
  [/(^|[\s,])дом(?=\s*\d)/giu, '$1'],
];

export function normalizeQuery(raw: string): string {
  let q = raw.normalize('NFC');
  for (const [re, rep] of ABBREVIATIONS) q = q.replace(re, rep);
  return q
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();
}

/** Drop the house number so we can at least find the street. */
export function stripHouseNumber(q: string): string {
  return q
    .replace(/[,\s]+\d+[\p{L}]?([/\-]\d+[\p{L}]?)?(\s*(к|корп|кв)\.?\s*\d+)?\s*$/u, '')
    .trim();
}

function distanceMeters(a: GeoAddress, b: GeoAddress): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

export function mergeResults(lists: GeoAddress[][], limit: number): GeoAddress[] {
  const out: GeoAddress[] = [];
  for (const list of lists) {
    for (const item of list) {
      const dup = out.some(
        (o) =>
          o.displayName.toLowerCase() === item.displayName.toLowerCase() ||
          (distanceMeters(o, item) < DEDUPE_METERS &&
            (o.houseNumber ?? '') === (item.houseNumber ?? '')),
      );
      if (!dup) out.push(item);
    }
  }
  // Buildings first, keep provider order otherwise.
  return out
    .map((a, i) => ({ a, i }))
    .sort((x, y) => Number(y.a.precise) - Number(x.a.precise) || x.i - y.i)
    .map(({ a }) => a)
    .slice(0, limit);
}

@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  /** Queried in parallel for search. */
  private readonly primary: GeoProvider[];
  /** Rate-limited fallback, only when the primary ones found nothing. */
  private readonly fallback: GeoProvider;
  /** Order for reverse lookups (first non-empty wins). */
  private readonly reverseOrder: GeoProvider[];

  constructor(
    private readonly config: ConfigService,
    geoapify: GeoapifyProvider,
    photon: PhotonProvider,
    nominatim: NominatimProvider,
  ) {
    this.primary = [geoapify, photon];
    this.fallback = nominatim;
    // Nominatim before Photon: its reverse is building-level, Photon's often street-level.
    this.reverseOrder = [geoapify, nominatim, photon];
  }

  get center(): { lat: number; lng: number } {
    return {
      lat: this.config.get<number>('geo.centerLat') ?? 43.238949,
      lng: this.config.get<number>('geo.centerLng') ?? 76.889709,
    };
  }

  get bbox(): GeoBBox {
    return (
      this.config.get<GeoBBox>('geo.bbox') ?? {
        minLng: 76.7,
        minLat: 43.05,
        maxLng: 77.2,
        maxLat: 43.42,
      }
    );
  }

  async search(input: {
    q: string;
    lat?: number;
    lng?: number;
    limit?: number;
    lang?: string;
  }): Promise<GeoAddress[]> {
    const q = normalizeQuery(input.q);
    if (q.length < 2) return [];

    const params: GeoSearchParams = {
      q,
      lat: input.lat ?? this.center.lat,
      lng: input.lng ?? this.center.lng,
      limit: input.limit ?? 8,
      lang: input.lang ?? 'ru',
      bbox: this.bbox,
    };

    const key = `s|${params.lang}|${params.limit}|${params.lat.toFixed(3)},${params.lng.toFixed(3)}|${q.toLowerCase()}`;
    const cached = this.fromCache<GeoAddress[]>(key);
    if (cached) return cached;

    let results = await this.searchVariants(params);

    // Building not in any database → fall back to street level so the user
    // can at least land near the place and fine-tune with the map pin.
    if (!results.length) {
      const streetOnly = stripHouseNumber(q);
      if (streetOnly && streetOnly !== q && streetOnly.length >= 2) {
        results = (await this.searchVariants({ ...params, q: streetOnly })).map(
          (r) => ({ ...r, precise: false }),
        );
      }
    }

    this.toCache(key, results);
    return results;
  }

  async reverse(input: { lat: number; lng: number; lang?: string }): Promise<GeoAddress | null> {
    const params = { lat: input.lat, lng: input.lng, lang: input.lang ?? 'ru' };
    const key = `r|${params.lang}|${params.lat.toFixed(5)},${params.lng.toFixed(5)}`;
    const cached = this.fromCache<GeoAddress | null>(key);
    if (cached !== undefined) return cached;

    let lastError: unknown;
    for (const provider of this.reverseOrder.filter((p) => p.isEnabled())) {
      try {
        const r = await provider.reverse(params);
        if (r) {
          this.toCache(key, r);
          return r;
        }
      } catch (err) {
        lastError = err;
        this.logger.warn(`${provider.name} reverse failed: ${String(err)}`);
      }
    }
    if (lastError) throw new ServiceUnavailableException('geocoder_unavailable');
    this.toCache(key, null);
    return null;
  }

  /**
   * Searches the query and, for bare "Name 123" input, its avenue/street
   * variants, then ranks the union for Almaty (see geo.ranking.ts).
   */
  private async searchVariants(params: GeoSearchParams): Promise<GeoAddress[]> {
    const [, ...extra] = queryVariants(params.q);
    // The original query goes through the full chain (incl. the rate-limited
    // Nominatim fallback); the extra variants only hit the primary providers.
    const [original, ...others] = await Promise.allSettled([
      this.searchAll(params),
      ...extra.map((q) => this.searchPrimary({ ...params, q })),
    ]);
    const lists = [original!, ...others]
      .filter((r): r is PromiseFulfilledResult<GeoAddress[]> => r.status === 'fulfilled')
      .map((r) => r.value);
    if (original!.status === 'rejected' && !lists.some((l) => l.length)) {
      throw original!.reason;
    }
    const merged = mergeResults(lists, Number.MAX_SAFE_INTEGER);
    return rankResults(merged, params.q).slice(0, params.limit);
  }

  private searchPrimary(params: GeoSearchParams): Promise<GeoAddress[]> {
    return this.searchProviders(
      this.primary.filter((p) => p.isEnabled()),
      params,
    );
  }

  private async searchAll(params: GeoSearchParams): Promise<GeoAddress[]> {
    let primaryFailed = false;
    let merged: GeoAddress[] = [];
    try {
      merged = await this.searchPrimary(params);
    } catch (err) {
      primaryFailed = true;
      this.logger.warn(`primary geocoders failed: ${String(err)}`);
    }
    if (merged.length || !this.fallback.isEnabled()) {
      if (primaryFailed) throw new ServiceUnavailableException('geocoder_unavailable');
      return merged;
    }
    try {
      return await this.searchProviders([this.fallback], params);
    } catch (err) {
      if (primaryFailed) throw err;
      return [];
    }
  }

  private async searchProviders(
    enabled: GeoProvider[],
    params: GeoSearchParams,
  ): Promise<GeoAddress[]> {
    if (!enabled.length) return [];
    const settled = await Promise.allSettled(enabled.map((p) => p.search(params)));

    const lists: GeoAddress[][] = [];
    let failures = 0;
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') {
        lists.push(s.value.filter((a) => insideBBox(a.lat, a.lng, params.bbox)));
      } else {
        failures += 1;
        this.logger.warn(`${enabled[i]!.name} search failed: ${String(s.reason)}`);
      }
    });

    if (failures === enabled.length) {
      throw new ServiceUnavailableException('geocoder_unavailable');
    }
    return mergeResults(lists, params.limit);
  }

  private fromCache<T>(key: string): T | undefined {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      this.cache.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  private toCache(key: string, value: unknown): void {
    if (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { at: Date.now(), value });
  }
}
