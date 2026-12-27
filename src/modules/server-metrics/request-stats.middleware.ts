import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { RequestStatsService } from './request-stats.service';

@Injectable()
export class RequestStatsMiddleware implements NestMiddleware {
  constructor(private readonly stats: RequestStatsService) {}

  use(_req: Request, res: Response, next: NextFunction): void {
    const startedAt = performance.now();
    res.once('finish', () =>
      this.stats.record(res.statusCode, performance.now() - startedAt),
    );
    next();
  }
}
