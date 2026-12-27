import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { readFile } from 'fs/promises';
import { PrismaService } from '../../core/database/prisma.service';
import {
  CpuTimes,
  CpuUsage,
  cpuUsage,
  MemoryUsage,
  parseCpuTimes,
  parseLoadAverage,
  parseMemory,
  percentOf,
} from './host-stats.util';
import { RequestStatsService } from './request-stats.service';

const LIVE_INTERVAL_MS = 10_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** The longest range on the page is 7 days; one more day keeps its first bucket whole. */
const KEEP_MS = 8 * 24 * HOUR_MS;

async function readProc(name: string): Promise<string> {
  // Not on Linux (local development): the page then shows no value.
  return readFile(`/proc/${name}`, 'utf8').catch(() => '');
}

/** Reads the host load every 10 seconds and stores one row per minute. */
@Injectable()
export class MetricsCollectorService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MetricsCollectorService.name);
  private liveTimer?: NodeJS.Timeout;
  private minuteTimer?: NodeJS.Timeout;
  private liveTimes: CpuTimes | null = null;
  private minuteTimes: CpuTimes | null = null;
  private lastCleanupAt = 0;

  /** CPU usage over the last 10 seconds. */
  liveCpu: CpuUsage | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: RequestStatsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    this.liveTimes = this.minuteTimes = await this.readCpuTimes();
    this.liveTimer = setInterval(
      () => void this.sampleLive(),
      LIVE_INTERVAL_MS,
    );
    this.liveTimer.unref();
    this.scheduleMinute();
  }

  onModuleDestroy(): void {
    clearInterval(this.liveTimer);
    clearTimeout(this.minuteTimer);
  }

  /** Runs just after each minute ends. A plain interval would drift and skip a minute now and then. */
  private scheduleMinute(): void {
    const delay = MINUTE_MS - (Date.now() % MINUTE_MS) + 100;
    this.minuteTimer = setTimeout(() => {
      this.scheduleMinute();
      void this.storeMinute();
    }, delay);
    this.minuteTimer.unref();
  }

  async readMemory(): Promise<MemoryUsage | null> {
    return parseMemory(await readProc('meminfo'));
  }

  async readLoadAverage(): Promise<[number, number, number] | null> {
    return parseLoadAverage(await readProc('loadavg'));
  }

  private async readCpuTimes(): Promise<CpuTimes | null> {
    return parseCpuTimes(await readProc('stat'));
  }

  private async sampleLive(): Promise<void> {
    const times = await this.readCpuTimes();
    this.liveCpu = cpuUsage(this.liveTimes, times);
    this.liveTimes = times;
  }

  /** Stores the minute that just ended. A failed write leaves a gap on the chart and never stops the API. */
  async storeMinute(now = new Date()): Promise<void> {
    const { requests, errors, p95Ms } = this.requests.take();
    try {
      const [times, memory] = await Promise.all([
        this.readCpuTimes(),
        this.readMemory(),
      ]);
      const cpu = cpuUsage(this.minuteTimes, times);
      this.minuteTimes = times;
      const at = new Date(
        (Math.floor(now.getTime() / MINUTE_MS) - 1) * MINUTE_MS,
      );
      await this.prisma.serverMetric.createMany({
        data: {
          at,
          cpuPercent: cpu?.usedPercent ?? null,
          cpuStealPercent: cpu?.stealPercent ?? null,
          memPercent: memory && percentOf(memory.memUsed, memory.memTotal),
          swapPercent: memory && percentOf(memory.swapUsed, memory.swapTotal),
          requests,
          errors,
          p95Ms,
        },
        skipDuplicates: true,
      });
      if (now.getTime() - this.lastCleanupAt >= HOUR_MS) {
        this.lastCleanupAt = now.getTime();
        await this.prisma.serverMetric.deleteMany({
          where: { at: { lt: new Date(now.getTime() - KEEP_MS) } },
        });
      }
    } catch (err) {
      this.logger.error(
        'Could not store server metrics',
        err instanceof Error ? err.stack : String(err),
      );
    }
  }
}
