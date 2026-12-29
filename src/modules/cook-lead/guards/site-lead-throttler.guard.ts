import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { Request } from 'express';

/**
 * Counts requests per visitor. The API runs behind Caddy, so the socket address
 * is always Caddy's. The last X-Forwarded-For entry is the one Caddy added;
 * earlier entries can be made up by the sender.
 */
@Injectable()
export class SiteLeadThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Request): Promise<string> {
    const header = req.headers['x-forwarded-for'];
    const forwarded = (Array.isArray(header) ? header.join(',') : header)
      ?.split(',')
      .pop()
      ?.trim();
    return forwarded || req.ip || 'unknown';
  }
}
