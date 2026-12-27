import { Injectable } from '@nestjs/common';
import { percentile } from './host-stats.util';

/** Plenty for one minute; caps memory if traffic suddenly jumps. */
const MAX_DURATIONS = 5000;

export type RequestStats = {
  requests: number;
  errors: number;
  p95Ms: number | null;
};

/** Counts API responses since the last take(). */
@Injectable()
export class RequestStatsService {
  private requests = 0;
  private errors = 0;
  private durations: number[] = [];

  record(statusCode: number, durationMs: number): void {
    this.requests++;
    if (statusCode >= 500) this.errors++;
    if (this.durations.length < MAX_DURATIONS) this.durations.push(durationMs);
  }

  /** Returns the counters and starts again from zero. */
  take(): RequestStats {
    const stats = {
      requests: this.requests,
      errors: this.errors,
      p95Ms: percentile(this.durations, 95),
    };
    this.requests = 0;
    this.errors = 0;
    this.durations = [];
    return stats;
  }
}
