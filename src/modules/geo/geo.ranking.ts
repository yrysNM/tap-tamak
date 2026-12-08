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

/** Kazakh letters folded to their closest Russian ones for name matching. */
const KK_FOLD: Record<string, string> = {
  ә: 'а', і: 'и', ү: 'у', ұ: 'у', қ: 'к', ғ: 'г', ң: 'н', ө: 'о', һ: 'х', ё: 'е',
};
export function foldName(s: string): string {
  return s.toLowerCase().replace(/[әіүұқғңөһё]/g, (c) => KK_FOLD[c] ?? c);
}

/**
 * Almaty streets whose Russian name differs from the one in OSM
 * (Kazakh spelling or renamed). Key: folded Russian stem, value: OSM name.
 */
const STREET_ALIASES: Record<string, string> = {
  сатпаев: 'Сәтбаев',
  байтурсынов: 'Байтұрсынұлы',
  фурманов: 'Назарбаев',
  ленин: 'Достық',
  коммунистическ: 'Абылай хан',
};

/** "Сатпаева" → "сатпаев", "Толе би" → "толе би" (folded, without genitive ending). */
export function nameStem(name: string): string {
  return foldName(name)
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 4 ? w.replace(/(ова|ева|ина|ына|ого|ая|ий)$/u, (e) => e.slice(0, -1)).replace(/[ая]$/u, '') : w))
    .join(' ');
}

function aliasFor(name: string): string | undefined {
  const stem = nameStem(name);
  const key = Object.keys(STREET_ALIASES).find((k) => stem.startsWith(k));
  return key ? STREET_ALIASES[key] : undefined;
}

/** "самал-2" → { base: "самал", num: "2" } */
function microParts(name: string): { base: string; num: string } | undefined {
  const m = foldName(name).match(/^([\p{L}]+)[\s-]*(\d+)$/u);
  return m ? { base: m[1]!, num: m[2]! } : undefined;
}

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
  if (!houseNumber || name.length < 2) return [q];

  // "микрорайон Самал-2 33" → also "Самал 2 33" (how OSM names Almaty microdistricts).
  const micro = microParts(name);
  if (micro) {
    const base = name.replace(/[\s-]*\d+$/u, '');
    const pretty = base.charAt(0).toUpperCase() + base.slice(1);
    return [q, `${pretty} ${micro.num} ${houseNumber}`];
  }
  if (/\d/.test(name.slice(-1))) return [q];

  const alias = aliasFor(name);
  if (hasStreetType) return alias ? [q, `${alias} ${houseNumber}`] : [q];

  const base = q.slice(0, q.length - (q.match(HOUSE_RE)?.[0].length ?? 0)).trim();
  return [
    q,
    alias ? `${alias} ${houseNumber}` : `проспект ${base} ${houseNumber}`,
    `улица ${base} ${houseNumber}`,
  ];
}

/** Does the result's street carry the name the user typed (or its OSM alias)? */
export function nameMatches(a: GeoAddress, parts: QueryParts): boolean | undefined {
  if (!parts.name) return undefined;
  const text = foldName(`${a.street ?? ''} ${a.displayName}`);
  const micro = microParts(parts.name);
  if (micro) {
    const re = new RegExp(`${micro.base}[\\s-]*${micro.num}(?!\\d)|${micro.num}-?й?\\s*микрорайон\\s*${micro.base}|${micro.base}\\s*${micro.num}-?й?\\s*микрорайон`, 'u');
    return re.test(text);
  }
  const stems = [nameStem(parts.name)];
  const alias = aliasFor(parts.name);
  if (alias) stems.push(nameStem(alias));
  return stems.some((s) => {
    const word = s.split(' ').find((w) => w.length >= 3) ?? s;
    return word.length >= 2 && text.includes(word);
  });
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
  const match = nameMatches(a, parts);
  if (match === true) s += 40;
  else if (match === false) s -= 150; // another street entirely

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
  const hasCity = scored.some(
    (x) => isAlmaty(x.a) && !isOutskirts(x.a) && nameMatches(x.a, parts) !== false,
  );
  return scored
    .filter((x) => !hasCity || isAlmaty(x.a))
    .sort((x, y) => y.s - x.s || x.i - y.i)
    .map((x) => x.a);
}
