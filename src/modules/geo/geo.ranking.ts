import { GeoAddress } from './geo.types';

/**
 * Almaty-aware query variants and result ranking.
 *
 * Geocoders return plenty of look-alike addresses around the city
 * (villages in Karasay/Talgar/Ili districts, garden cooperatives "СТ ...")
 * which share street names with Almaty's main avenues. We search a few
 * query variants and rank results so the Almaty building comes first.
 */

/** Words that already say what kind of street it is (ru / kk / en). */
const STREET_TYPE_RE =
  /(^|[\s,])(проспект|пр-т|пр\.|улица|ул\.|көше(?:сі)?|даңғыл(?:ы)?|даңғ\.|микрорайон|мкр|шағын\s+аудан|переулок|пер\.|бульвар|шоссе|тракт|avenue|ave\.?|street|st\.)(?=$|[\s,.\d])/iu;

const AVENUE_RE = /(проспект|даңғыл|avenue)/iu;
const STREET_RE = /(улица|көше|street)/iu;

/** Garden cooperatives, cottage towns and rural settlements around Almaty. */
const OUTSKIRTS_RE =
  /((^|[\s,(])ст([\s,)]|$)|садовод|садоводческ|коттеджн|дачн|ауылдық\s+округ|сельск(ий|ого)\s+округ|карасайск|талгарск|илийск|қарасай|талғар|іле\s+аудан|(^|[\s,])село(\s|,|$)|(^|[\s,])аул(\s|,|$)|(^|[\s,])ауылы(\s|,|$))/iu;

const ALMATY_RE = /(алматы|almaty|алма-ата)/iu;

const HOUSE_RE = /(?:^|[\s,])(\d+[\p{L}]?(?:[/-]\d+[\p{L}]?)?)\s*$/u;

export interface QueryParts {
  /** The street / place name without type words and house number, lower-case. */
  name: string;
  houseNumber?: string;
  hasStreetType: boolean;
}

const normHouse = (h: string): string => h.toLowerCase().replace(/\s+/g, '').replace(/-/g, '/');

export function parseQuery(q: string): QueryParts {
  const m = q.match(HOUSE_RE);
  const houseNumber = m?.[1];
  const withoutHouse = houseNumber ? q.slice(0, q.length - m![0].length) : q;
  const hasStreetType = STREET_TYPE_RE.test(q);
  const name = withoutHouse
    .replace(new RegExp(STREET_TYPE_RE.source, 'giu'), ' ')
    .replace(/[,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return { name, houseNumber, hasStreetType };
}

/**
 * "Абая 150" → ["Абая 150", "проспект Абая 150", "улица Абая 150"].
 * Only when the user typed a bare name + house number; otherwise the query as is.
 */
export function queryVariants(q: string): string[] {
  const { name, houseNumber, hasStreetType } = parseQuery(q);
  if (hasStreetType || !houseNumber || name.length < 2 || /\d/.test(name.slice(-1))) {
    return [q];
  }
  const base = q.slice(0, q.length - (q.match(HOUSE_RE)?.[0].length ?? 0)).trim();
  return [q, `проспект ${base} ${houseNumber}`, `улица ${base} ${houseNumber}`];
}

export function isAlmaty(a: GeoAddress): boolean {
  return ALMATY_RE.test(a.city ?? '') || ALMATY_RE.test(a.displayName);
}

export function isOutskirts(a: GeoAddress): boolean {
  return OUTSKIRTS_RE.test(`${a.street ?? ''}, ${a.displayName}`);
}

/** Higher is better. Exposed for tests. */
export function scoreResult(a: GeoAddress, parts: QueryParts): number {
  let s = 0;
  if (isAlmaty(a)) s += 100;
  if (isOutskirts(a)) s -= 80;

  if (parts.houseNumber && a.houseNumber) {
    const want = normHouse(parts.houseNumber);
    const got = normHouse(a.houseNumber);
    if (got === want) s += 50;
    else if (got.startsWith(want) || want.startsWith(got)) s += 15;
  }

  const street = (a.street ?? a.displayName).toLowerCase();
  const stem = parts.name.split(' ').filter((w) => w.length >= 3)[0];
  if (stem && street.includes(stem.slice(0, Math.max(3, stem.length - 2)))) s += 20;

  if (!parts.hasStreetType) {
    // Bare names like "Абая", "Достык" in Almaty almost always mean the avenue.
    if (AVENUE_RE.test(street)) s += 6;
    else if (STREET_RE.test(street)) s += 3;
  }
  if (a.precise) s += 5;
  return s;
}

/**
 * Rank results for an Almaty user. Keeps provider order for ties.
 * When Almaty results exist, results clearly outside the city are dropped.
 */
export function rankResults(list: GeoAddress[], q: string): GeoAddress[] {
  const parts = parseQuery(q);
  const scored = list.map((a, i) => ({ a, i, s: scoreResult(a, parts) }));
  const hasCity = scored.some((x) => isAlmaty(x.a) && !isOutskirts(x.a));
  return scored
    .filter((x) => !hasCity || isAlmaty(x.a))
    .sort((x, y) => y.s - x.s || x.i - y.i)
    .map((x) => x.a);
}
