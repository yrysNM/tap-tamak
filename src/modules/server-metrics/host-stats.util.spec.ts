import {
  cpuUsage,
  parseCpuTimes,
  parseLoadAverage,
  parseMemory,
  percentile,
  percentOf,
} from './host-stats.util';

describe('host stats', () => {
  it('splits CPU time into used and stolen shares', () => {
    const prev = parseCpuTimes('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 1 1 1');
    // +20 user, +10 system, +40 idle, +10 iowait, +20 steal = 100 ticks
    const next = parseCpuTimes('cpu  120 0 60 840 60 0 0 20 0 0\ncpu0 1 1 1 1');
    expect(cpuUsage(prev, next)).toEqual({ usedPercent: 30, stealPercent: 20 });
  });

  it('gives no CPU usage without two different readings', () => {
    const t = parseCpuTimes('cpu  100 0 50 800 50 0 0 0 0 0');
    expect(cpuUsage(null, t)).toBeNull();
    expect(cpuUsage(t, t)).toBeNull();
    expect(parseCpuTimes('intr 1 2 3')).toBeNull();
  });

  it('counts memory the kernel can free as available', () => {
    const m = parseMemory(
      'MemTotal:        1000 kB\nMemFree:          50 kB\nMemAvailable:    400 kB\nSwapTotal:       2000 kB\nSwapFree:        1500 kB\n',
    );
    expect(m).toEqual({
      memTotal: 1000 * 1024,
      memUsed: 600 * 1024,
      swapTotal: 2000 * 1024,
      swapUsed: 500 * 1024,
    });
    expect(parseMemory('')).toBeNull();
  });

  it('handles a machine without swap', () => {
    const m = parseMemory('MemTotal: 1000 kB\nMemAvailable: 400 kB\n');
    expect(m).toMatchObject({ swapTotal: 0, swapUsed: 0 });
    expect(percentOf(0, 0)).toBeNull();
  });

  it('parses the load average', () => {
    expect(parseLoadAverage('0.52 0.58 0.59 1/389 12345\n')).toEqual([
      0.52, 0.58, 0.59,
    ]);
    expect(parseLoadAverage('')).toBeNull();
  });

  it('takes the 95th percentile', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([7], 95)).toBe(7);
    expect(
      percentile(
        Array.from({ length: 100 }, (_, i) => 100 - i),
        95,
      ),
    ).toBe(95);
  });
});
