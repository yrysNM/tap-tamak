/**
 * Provider-neutral geocoding types.
 * The JSON shape of GeoAddress is the public contract for both the Nuxt app
 * and the Flutter app — keep it stable.
 */
export interface GeoAddress {
  lat: number;
  lng: number;
  /** Human readable one-line address, e.g. "улица Абая, 150, Бостандыкский район, Алматы" */
  displayName: string;
  street?: string;
  houseNumber?: string;
  district?: string;
  city?: string;
  /** true when the result points to a building (has a house number). */
  precise: boolean;
  source: 'geoapify' | 'photon' | 'nominatim';
}

export interface GeoBBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export interface GeoSearchParams {
  q: string;
  lat: number;
  lng: number;
  limit: number;
  lang: string;
  bbox: GeoBBox;
}

export interface GeoReverseParams {
  lat: number;
  lng: number;
  lang: string;
}

export interface GeoProvider {
  readonly name: GeoAddress['source'];
  isEnabled(): boolean;
  search(params: GeoSearchParams): Promise<GeoAddress[]>;
  reverse(params: GeoReverseParams): Promise<GeoAddress | null>;
}

export function joinParts(parts: Array<string | undefined | null>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const p = raw?.trim();
    if (!p) continue;
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out.join(', ');
}

export function insideBBox(lat: number, lng: number, b: GeoBBox): boolean {
  return lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng;
}
