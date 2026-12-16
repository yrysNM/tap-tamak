import { BadRequestException } from '@nestjs/common';
import {
  assertCookWithinReach,
  deliveryDistrictAt,
  distanceKm,
  isDistanceExemptUser,
  MAX_COOK_DISTANCE_KM,
  requireDeliveryCoords,
  resolveDeliveryPoint,
} from './delivery-zone.util';

// Checked against the live /geo/reverse district names on 2026-12-09.
const TIMIRYAZEV_42 = { lat: 43.218, lng: 76.905 }; // Bostandyk
const MKR_4 = { lat: 43.228, lng: 76.853 }; // Auezov
const KABLUKOVA_270 = { lat: 43.2, lng: 76.89 }; // Bostandyk (geocoder gives no district)
const KARASAI_BATYR_82 = { lat: 43.25, lng: 76.93 }; // Almaly
const LUGANSKOGO_5 = { lat: 43.24, lng: 76.96 }; // Medeu

describe('delivery-zone.util', () => {
  it('finds the delivery district by boundary', () => {
    expect(deliveryDistrictAt(TIMIRYAZEV_42)).toBe('bostandyk');
    expect(deliveryDistrictAt(KABLUKOVA_270)).toBe('bostandyk');
    expect(deliveryDistrictAt(MKR_4)).toBe('auezov');
    expect(deliveryDistrictAt(KARASAI_BATYR_82)).toBeNull();
    expect(deliveryDistrictAt(LUGANSKOGO_5)).toBeNull();
  });

  it('computes haversine distance', () => {
    expect(distanceKm(TIMIRYAZEV_42, TIMIRYAZEV_42)).toBe(0);
    // 0.01° of latitude is ~1.11 km everywhere.
    expect(distanceKm({ lat: 43.2, lng: 76.9 }, { lat: 43.21, lng: 76.9 })).toBeCloseTo(1.112, 2);
  });

  it('reads REQUIRE_DELIVERY_COORDS, off by default', () => {
    expect(requireDeliveryCoords({})).toBe(false);
    expect(requireDeliveryCoords({ REQUIRE_DELIVERY_COORDS: 'false' })).toBe(false);
    expect(requireDeliveryCoords({ REQUIRE_DELIVERY_COORDS: 'true' })).toBe(true);
  });

  describe('resolveDeliveryPoint', () => {
    it('lets legacy clients through without coordinates while not required', () => {
      expect(resolveDeliveryPoint({}, false)).toBeNull();
    });

    it('rejects missing coordinates once required', () => {
      expect(() => resolveDeliveryPoint({}, true)).toThrow(/^DELIVERY_COORDS_REQUIRED:/);
    });

    it('accepts a point inside a delivery district', () => {
      expect(
        resolveDeliveryPoint(
          { deliveryLatitude: MKR_4.lat, deliveryLongitude: MKR_4.lng },
          false,
        ),
      ).toEqual(MKR_4);
    });

    it('rejects a point outside the districts even when not required', () => {
      expect(() =>
        resolveDeliveryPoint(
          { deliveryLatitude: KARASAI_BATYR_82.lat, deliveryLongitude: KARASAI_BATYR_82.lng },
          false,
        ),
      ).toThrow(/^DELIVERY_OUTSIDE_ZONE:/);
    });
  });

  describe('assertCookWithinReach', () => {
    const cook = (lat: number | null, lng: number | null) => ({
      businessName: 'Aliya',
      latitude: lat,
      longitude: lng,
    });

    it('skips the check without a delivery point', () => {
      expect(() => assertCookWithinReach(cook(null, null), null)).not.toThrow();
    });

    it(`accepts a cook within ${MAX_COOK_DISTANCE_KM} km`, () => {
      expect(() => assertCookWithinReach(cook(43.22, 76.91), TIMIRYAZEV_42)).not.toThrow();
    });

    it(`rejects a cook farther than ${MAX_COOK_DISTANCE_KM} km`, () => {
      expect(() =>
        assertCookWithinReach(cook(KARASAI_BATYR_82.lat, KARASAI_BATYR_82.lng), TIMIRYAZEV_42),
      ).toThrow(/^COOK_TOO_FAR: Cook "Aliya"/);
    });

    it('rejects a cook without a location', () => {
      expect(() => assertCookWithinReach(cook(null, 76.9), TIMIRYAZEV_42)).toThrow(
        BadRequestException,
      );
      expect(() => assertCookWithinReach(cook(null, 76.9), TIMIRYAZEV_42)).toThrow(
        /^COOK_LOCATION_UNKNOWN:/,
      );
    });
  });

  it('exempts only the user ids listed in DISTANCE_EXEMPT_USER_IDS', () => {
    const env = { DISTANCE_EXEMPT_USER_IDS: 'a-1, b-2' };
    expect(isDistanceExemptUser('a-1', env)).toBe(true);
    expect(isDistanceExemptUser('b-2', env)).toBe(true);
    expect(isDistanceExemptUser('c-3', env)).toBe(false);
    expect(isDistanceExemptUser('a-1', {})).toBe(false);
    expect(isDistanceExemptUser('', { DISTANCE_EXEMPT_USER_IDS: '' })).toBe(false);
  });
});
