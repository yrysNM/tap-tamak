import { Injectable } from '@nestjs/common';
import { statfs } from 'fs/promises';
import { cpus, uptime } from 'os';
import { PrismaService } from '../../core/database/prisma.service';
import { METRIC_RANGES, MetricRange } from './dto/server-metrics-query.dto';
import { round1 } from './host-stats.util';
import { MetricsCollectorService } from './metrics-collector.service';

export type MetricPoint = {
  /** Start of the bucket, unix seconds */
  t: number;
  cpu: number | null;
  /** Busiest minute of the bucket: an average over an hour hides short peaks */
  cpuMax: number | null;
  steal: number | null;
  mem: number | null;
  memMax: number | null;
  swap: number | null;
  /** Average, so a bucket that is still filling is comparable to the others */
  requestsPerMinute: number;
  requestsMax: number;
  errors: number;
  p95Ms: number | null;
};

@Injectable()
export class ServerMetricsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly collector: MetricsCollectorService,
  ) {}

  async getMetrics(range: MetricRange) {
    const [current, history] = await Promise.all([
      this.getCurrent(),
      this.getHistory(range),
    ]);
    return { current, history };
  }

  private async getCurrent() {
    const [memory, loadAverage, disk, database] = await Promise.all([
      this.collector.readMemory(),
      this.collector.readLoadAverage(),
      this.readDisk(),
      this.readDatabase(),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      cpu: this.collector.liveCpu,
      cpuCount: cpus().length,
      loadAverage,
      memory,
      disk,
      database,
      hostUptimeSeconds: Math.floor(uptime()),
      apiUptimeSeconds: Math.floor(process.uptime()),
      apiMemoryBytes: process.memoryUsage().rss,
    };
  }

  /** Disk that holds the app; in Docker this is the host disk. */
  private async readDisk() {
    try {
      const s = await statfs(process.cwd());
      const used = (s.blocks - s.bfree) * s.bsize;
      // Like df: space reserved for root is neither used nor free.
      return { used, total: used + s.bavail * s.bsize };
    } catch {
      return null;
    }
  }

  private async readDatabase() {
    const startedAt = performance.now();
    await this.prisma.$queryRaw`SELECT 1`;
    const pingMs = round1(performance.now() - startedAt);
    const [row] = await this.prisma.$queryRaw<
      { size: bigint; connections: number; maxConnections: number }[]
    >`
      SELECT pg_database_size(current_database()) AS "size",
             (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS "connections",
             current_setting('max_connections')::int AS "maxConnections"`;
    return {
      pingMs,
      sizeBytes: Number(row.size),
      connections: row.connections,
      maxConnections: row.maxConnections,
    };
  }

  /**
   * Load is averaged and the response time takes the worst minute of each bucket.
   * Buckets with no rows (the API was down) are missing, so the chart shows a gap.
   */
  private async getHistory(range: MetricRange) {
    const { seconds, bucketSeconds } = METRIC_RANGES[range];
    const to = Math.floor(Date.now() / 1000);
    const from =
      Math.floor((to - seconds) / bucketSeconds) * bucketSeconds +
      bucketSeconds;
    const points = await this.prisma.$queryRaw<MetricPoint[]>`
      SELECT (floor(extract(epoch FROM "at") / ${bucketSeconds}::int) * ${bucketSeconds}::int)::float8 AS "t",
             round(avg("cpuPercent")::numeric, 1)::float8 AS "cpu",
             max("cpuPercent") AS "cpuMax",
             round(avg("cpuStealPercent")::numeric, 1)::float8 AS "steal",
             round(avg("memPercent")::numeric, 1)::float8 AS "mem",
             max("memPercent") AS "memMax",
             round(avg("swapPercent")::numeric, 1)::float8 AS "swap",
             round(avg("requests"), 1)::float8 AS "requestsPerMinute",
             max("requests") AS "requestsMax",
             sum("errors")::int AS "errors",
             round(max("p95Ms")::numeric)::float8 AS "p95Ms"
      FROM "ServerMetric"
      WHERE "at" >= ${new Date(from * 1000)}
      GROUP BY 1
      ORDER BY 1`;
    return { range, bucketSeconds, from, to, points };
  }
}
