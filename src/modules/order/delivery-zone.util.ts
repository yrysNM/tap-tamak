import { BadRequestException } from '@nestjs/common';
import {
  AUEZOV_BOUNDARY,
  BOSTANDYK_BOUNDARY,
  type LatLngTuple,
} from './delivery-districts.data';

/**
 * Delivery rules, kept in one place (the mobile app has the same values in
 * lib/features/geo/data/delivery_zone.dart):
 * - the delivery address must lie in one of DELIVERY_DISTRICTS;
 * - every cook in the order must be within MAX_COOK_DISTANCE_KM of it.
 */
export const MAX_COOK_DISTANCE_KM = 2;

export const DELIVERY_DISTRICTS: ReadonlyArray<{
  id: string;
  name: string;
  boundary: readonly LatLngTuple[];
}> = [
  { id: 'auezov', name: 'Auezov', boundary: AUEZOV_BOUNDARY },
  { id: 'bostandyk', name: 'Bostandyk', boundary: BOSTANDYK_BOUNDARY },
];

/**
 * Stable codes at the start of the 400 message (the global exception filter
 * only forwards `message`), e.g. "DELIVERY_OUTSIDE_ZONE: ...".
 */
export const DeliveryZoneError = {
  COORDS_REQUIRED: 'DELIVERY_COORDS_REQUIRED',
  OUTSIDE_ZONE: 'DELIVERY_OUTSIDE_ZONE',
  COOK_TOO_FAR: 'COOK_TOO_FAR',
  COOK_LOCATION_UNKNOWN: 'COOK_LOCATION_UNKNOWN',
} as const;

export interface GeoPoint {
  lat: number;
  lng: number;
}

/** When true, checkout without delivery coordinates is rejected. */
export function requireDeliveryCoords(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.REQUIRE_DELIVERY_COORDS === 'true';
}

/**
 * Test accounts that may order from a cook at any distance (the district rule
 * still applies): comma-separated user ids in DISTANCE_EXEMPT_USER_IDS.
 */
export function isDistanceExemptUser(
  userId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!userId) return false;
  return (env.DISTANCE_EXEMPT_USER_IDS ?? '')
    .split(',')
    .some((id) => id.trim() === userId);
}

/** Ray casting; the districts are small enough to treat lat/lng as planar. */
export function isInsideRing(p: GeoPoint, ring: readonly LatLngTuple[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [aLat, aLng] = ring[i];
    const [bLat, bLng] = ring[j];
    if (
      aLat > p.lat !== bLat > p.lat &&
      p.lng < ((bLng - aLng) * (p.lat - aLat)) / (bLat - aLat) + aLng
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Id of the delivery district containing [p], or null outside all of them. */
export function deliveryDistrictAt(p: GeoPoint): string | null {
  return DELIVERY_DISTRICTS.find((d) => isInsideRing(p, d.boundary))?.id ?? null;
}

/** Great-circle distance (haversine), same formula as the app. */
export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const r = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

/**
 * The checked delivery point, or null when the client sent no coordinates and
 * they are not required yet (older apps, web). Throws 400 when coordinates are
 * required but missing, or when the point is outside the delivery districts.
 */
export function resolveDeliveryPoint(
  dto: { deliveryLatitude?: number; deliveryLongitude?: number },
  required: boolean = requireDeliveryCoords(),
): GeoPoint | null {
  const { deliveryLatitude: lat, deliveryLongitude: lng } = dto;
  if (lat == null || lng == null) {
    if (required) {
      throw new BadRequestException(
        `${DeliveryZoneError.COORDS_REQUIRED}: Delivery coordinates are required`,
      );
    }
    return null;
  }
  const point = { lat, lng };
  if (!deliveryDistrictAt(point)) {
    throw new BadRequestException(
      `${DeliveryZoneError.OUTSIDE_ZONE}: We deliver only in ${DELIVERY_DISTRICTS.map((d) => d.name).join(' and ')} districts`,
    );
  }
  return point;
}

/**
 * Throws 400 when the cook is farther than MAX_COOK_DISTANCE_KM from [point].
 * A cook without coordinates cannot be shown to be close enough and is
 * rejected too. No check when [point] is null (legacy client, flag off).
 */
export function assertCookWithinReach(
  cook: { businessName: string; latitude: number | null; longitude: number | null },
  point: GeoPoint | null,
): void {
  if (!point) return;
  if (cook.latitude == null || cook.longitude == null) {
    throw new BadRequestException(
      `${DeliveryZoneError.COOK_LOCATION_UNKNOWN}: Cook "${cook.businessName}" has no location set`,
    );
  }
  const km = distanceKm(point, { lat: cook.latitude, lng: cook.longitude });
  if (km > MAX_COOK_DISTANCE_KM) {
    throw new BadRequestException(
      `${DeliveryZoneError.COOK_TOO_FAR}: Cook "${cook.businessName}" is farther than ${MAX_COOK_DISTANCE_KM} km from the delivery address`,
    );
  }
}
