/**
 * Parsers for Linux /proc files. Inside a Docker container /proc/stat, /proc/meminfo and
 * /proc/loadavg describe the whole host machine, which is what the CRM page shows.
 */

export type CpuTimes = { total: number; idle: number; steal: number };

export type CpuUsage = { usedPercent: number; stealPercent: number };

export type MemoryUsage = {
  memTotal: number;
  memUsed: number;
  swapTotal: number;
  swapUsed: number;
};

export function parseCpuTimes(procStat: string): CpuTimes | null {
  const line = procStat.split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return null;
  // user nice system idle iowait irq softirq steal (guest time is already inside user)
  const t = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (t.length < 4 || t.some((n) => !Number.isFinite(n))) return null;
  const [, , , idle, iowait = 0, , , steal = 0] = t;
  return {
    total: t.reduce((sum, n) => sum + n, 0),
    idle: idle + iowait,
    steal,
  };
}

/** CPU usage between two readings, or null when no time has passed between them. */
export function cpuUsage(
  prev: CpuTimes | null,
  next: CpuTimes | null,
): CpuUsage | null {
  if (!prev || !next) return null;
  const total = next.total - prev.total;
  if (total <= 0) return null;
  // The kernel may correct idle time down a little, so keep both shares within 0..100.
  const share = (ticks: number) =>
    round1(Math.min(100, Math.max(0, (ticks / total) * 100)));
  const steal = next.steal - prev.steal;
  return {
    usedPercent: share(total - (next.idle - prev.idle) - steal),
    stealPercent: share(steal),
  };
}

/** Sizes in bytes. */
export function parseMemory(procMeminfo: string): MemoryUsage | null {
  const bytes = (key: string): number | null => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(procMeminfo);
    return m ? Number(m[1]) * 1024 : null;
  };
  const memTotal = bytes('MemTotal');
  const memAvailable = bytes('MemAvailable');
  if (!memTotal || memAvailable === null) return null;
  const swapTotal = bytes('SwapTotal') ?? 0;
  return {
    memTotal,
    memUsed: memTotal - memAvailable,
    swapTotal,
    swapUsed: swapTotal - (bytes('SwapFree') ?? swapTotal),
  };
}

export function parseLoadAverage(
  procLoadavg: string,
): [number, number, number] | null {
  const v = procLoadavg.trim().split(/\s+/).slice(0, 3).map(Number);
  return v.length === 3 && v.every(Number.isFinite)
    ? (v as [number, number, number])
    : null;
}

export function percentOf(used: number, total: number): number | null {
  return total > 0 ? round1((used / total) * 100) : null;
}

/** Nearest-rank percentile; null for an empty list. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return round1(sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]);
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
