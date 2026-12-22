export type MobilePlatform = 'android' | 'ios';

/** Oldest allowed app version per store; null = no limit. */
export type MinAppVersions = Record<MobilePlatform, string | null>;

function parse(version: string): number[] | null {
  // "1.1.7+28" → [1, 1, 7]; the build number differs between the stores.
  const core = version.trim().split('+')[0];
  return /^\d+(\.\d+)*$/.test(core) ? core.split('.').map(Number) : null;
}

/** True when `version` is lower than `min`. An unreadable version counts as old. */
export function isOlderVersion(version: string, min: string): boolean {
  const wanted = parse(min);
  if (!wanted) return false; // a typo in the setting must not lock everyone out
  const actual = parse(version);
  if (!actual) return true;
  for (let i = 0; i < Math.max(actual.length, wanted.length); i++) {
    const diff = (actual[i] ?? 0) - (wanted[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

/**
 * Apps before 1.1.7 send neither header, so their platform is unknown: they are
 * refused only once both stores have a limit, i.e. an update exists for everyone.
 */
export function isUpdateRequired(
  min: MinAppVersions,
  platform: string | undefined,
  version: string | undefined,
): boolean {
  if (platform === 'android' || platform === 'ios') {
    const limit = min[platform];
    return limit !== null && isOlderVersion(version ?? '', limit);
  }
  return min.android !== null && min.ios !== null;
}
