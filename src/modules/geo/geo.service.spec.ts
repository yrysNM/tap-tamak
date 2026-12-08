import { mergeResults, normalizeQuery, stripHouseNumber } from './geo.service';
import { GeoAddress } from './geo.types';

const addr = (over: Partial<GeoAddress>): GeoAddress => ({
  lat: 43.2389,
  lng: 76.8897,
  displayName: 'улица Абая 150, Алматы',
  precise: true,
  source: 'geoapify',
  ...over,
});

describe('geo normalizeQuery', () => {
  it('expands common abbreviations and drops the city name', () => {
    expect(normalizeQuery('г. Алматы, ул. Абая 150')).toBe('улица Абая 150');
    expect(normalizeQuery('мкр Самал-2, д. 58')).toBe('микрорайон Самал-2, 58');
    expect(normalizeQuery('мкр.Аксай-4 12')).toBe('микрорайон Аксай-4 12');
    expect(normalizeQuery('пр-т Достык 5')).toBe('проспект Достык 5');
  });

  it('keeps unrelated words intact', () => {
    expect(normalizeQuery('Розыбакиева 247')).toBe('Розыбакиева 247');
    expect(normalizeQuery('Толе би 286/4')).toBe('Толе би 286/4');
  });
});

describe('geo stripHouseNumber', () => {
  it('removes trailing house numbers', () => {
    expect(stripHouseNumber('улица Абая 150')).toBe('улица Абая');
    expect(stripHouseNumber('Толе би, 286/4')).toBe('Толе би');
    expect(stripHouseNumber('Жандосова 98а')).toBe('Жандосова');
  });
});

describe('geo mergeResults', () => {
  it('deduplicates the same building across providers and puts buildings first', () => {
    const street = addr({ displayName: 'улица Абая, Алматы', houseNumber: undefined, precise: false, lat: 43.25 });
    const a = addr({ houseNumber: '150' });
    const b = addr({ houseNumber: '150', source: 'photon', displayName: 'Абая 150', lat: 43.23891 });
    const merged = mergeResults([[street, a], [b]], 10);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toBe(a);
  });
});

describe('GeoService provider order', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { GeoService } = require('./geo.service');
  const config = { get: () => undefined };
  const provider = (name: string, enabled: boolean, search: GeoAddress[], rev: GeoAddress | null) => ({
    name,
    isEnabled: () => enabled,
    search: jest.fn().mockResolvedValue(search),
    reverse: jest.fn().mockResolvedValue(rev),
  });

  it('uses Nominatim for search only when the primary providers found nothing', async () => {
    const geoapify = provider('geoapify', false, [], null);
    const photon = provider('photon', true, [], null);
    const nominatim = provider('nominatim', true, [addr({ source: 'nominatim' })], null);
    const svc = new GeoService(config, geoapify, photon, nominatim);
    const res = await svc.search({ q: 'Абая 150' });
    expect(res).toHaveLength(1);
    expect(nominatim.search).toHaveBeenCalledTimes(1);
    expect(geoapify.search).not.toHaveBeenCalled();
  });

  it('reverse tries Nominatim before Photon', async () => {
    const geoapify = provider('geoapify', false, [], null);
    const photon = provider('photon', true, [], addr({ source: 'photon' }));
    const nominatim = provider('nominatim', true, [], addr({ source: 'nominatim' }));
    const svc = new GeoService(config, geoapify, photon, nominatim);
    const res = await svc.reverse({ lat: 43.2, lng: 76.9 });
    expect(res.source).toBe('nominatim');
    expect(photon.reverse).not.toHaveBeenCalled();
  });
});
