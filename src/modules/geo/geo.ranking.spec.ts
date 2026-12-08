import { parseQuery, queryVariants, rankResults, scoreResult } from './geo.ranking';
import { GeoAddress } from './geo.types';

const addr = (over: Partial<GeoAddress>): GeoAddress => ({
  lat: 43.24,
  lng: 76.9,
  displayName: 'проспект Абая 150, Алматы',
  street: 'проспект Абая',
  houseNumber: '150',
  city: 'Алматы',
  precise: true,
  source: 'geoapify',
  ...over,
});

describe('geo parseQuery', () => {
  it('splits name, street type and house number', () => {
    expect(parseQuery('Абая 150')).toEqual({ name: 'абая', houseNumber: '150', hasStreetType: false });
    expect(parseQuery('проспект Достык 97')).toEqual({ name: 'достык', houseNumber: '97', hasStreetType: true });
    expect(parseQuery('Толе би 286/4').houseNumber).toBe('286/4');
    expect(parseQuery('Абай даңғылы 10').hasStreetType).toBe(true);
    expect(parseQuery('Сәтпаев көшесі 30').hasStreetType).toBe(true);
    expect(parseQuery('Abay avenue 10').hasStreetType).toBe(true);
    expect(parseQuery('микрорайон Самал-2 33')).toMatchObject({ houseNumber: '33', hasStreetType: true });
  });
});

describe('geo queryVariants', () => {
  it('adds avenue and street variants for a bare "Name 123"', () => {
    expect(queryVariants('Абая 150')).toEqual(['Абая 150', 'проспект Абая 150', 'улица Абая 150']);
    expect(queryVariants('Толе би 59')).toEqual(['Толе би 59', 'проспект Толе би 59', 'улица Толе би 59']);
  });

  it('keeps the query alone when the type or house number is given or missing', () => {
    expect(queryVariants('проспект Достык 97')).toEqual(['проспект Достык 97']);
    expect(queryVariants('микрорайон Самал-2 33')).toEqual(['микрорайон Самал-2 33']);
    expect(queryVariants('Абая')).toEqual(['Абая']);
  });
});

describe('geo rankResults', () => {
  it('puts the Almaty avenue building before villages and garden cooperatives', () => {
    const village = addr({
      displayName: 'Абая ул. 150, Карасайский район, Кокозек',
      street: 'Абая ул.',
      city: 'Кокозек',
    });
    const coop = addr({
      displayName: 'Достык СТ 97, Бостандыкский район, Алматы',
      street: 'Достык СТ',
      houseNumber: '97',
    });
    const avenue = addr({
      displayName: 'проспект Достык 97, Медеуский район, Алматы',
      street: 'проспект Достык',
      houseNumber: '97',
    });
    expect(rankResults([coop, avenue], 'Достык 97')[0]).toBe(avenue);

    const almaty = addr({});
    const ranked = rankResults([village, almaty], 'Абая 150');
    expect(ranked).toEqual([almaty]); // non-Almaty dropped when the city has a match
  });

  it('keeps results outside the city when nothing in Almaty was found', () => {
    const village = addr({ displayName: 'улица Абая 150, Абай', city: 'Абай' });
    expect(rankResults([village], 'Абая 150')).toEqual([village]);
  });

  it('prefers the exact house number, then the street without a number', () => {
    const exact = addr({ houseNumber: '150' });
    const other = addr({ houseNumber: '15' });
    const streetOnly = addr({ houseNumber: undefined, precise: false });
    const q = parseQuery('Абая 150');
    expect(scoreResult(exact, q)).toBeGreaterThan(scoreResult(other, q));
    expect(rankResults([streetOnly, other, exact], 'Абая 150')[0]).toBe(exact);
  });
});
