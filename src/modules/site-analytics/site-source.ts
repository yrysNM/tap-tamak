const KNOWN: [RegExp, string][] = [
  [/instagram|^ig$/, 'instagram'],
  [/facebook|^fb$/, 'facebook'],
  [/tiktok/, 'tiktok'],
  [/whatsapp|^wa\.me$/, 'whatsapp'],
  [/telegram|^t\.me$/, 'telegram'],
  [/google/, 'google'],
  [/yandex|^ya\.ru$/, 'yandex'],
  [/2gis/, '2gis'],
];

/** One name for all addresses of a service: l.instagram.com and utm_source=ig are both "instagram". */
export function siteSource(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const source = value.trim().toLowerCase();
  return KNOWN.find(([pattern]) => pattern.test(source))?.[1] ?? source;
}
