import { Injectable } from '@nestjs/common';
import { SiteEventType } from '@prisma/client';
import { PrismaService } from '../../core/database/prisma.service';
import { CreateSiteEventDto } from './dto/create-site-event.dto';
import { SITE_RANGES, SiteRange } from './dto/site-analytics-query.dto';

const DAY = 86400;
/** Kazakhstan is UTC+5 all year, so days start at 19:00 UTC. */
const UTC_OFFSET = 5 * 3600;

type Totals = {
  visitors: number;
  views: number;
  /** Visitors who pressed at least one button */
  clickers: number;
  clicks: number;
};
/** `t` is the start of the hour or day, unix seconds */
type Point = Totals & { t: number };

/** First moment of the range, unix seconds: midnight in Kazakhstan. */
export function rangeStart(range: SiteRange, now: number): number {
  const today = Math.floor((now + UTC_OFFSET) / DAY) * DAY - UTC_OFFSET;
  return today - (SITE_RANGES[range].days - 1) * DAY;
}

@Injectable()
export class SiteAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async record(dto: CreateSiteEventDto): Promise<void> {
    const { visitorId, type, page, lang } = dto;
    const details =
      type === SiteEventType.CLICK
        ? { button: dto.button, place: dto.place }
        : { source: dto.source || null };
    await this.prisma.siteEvent.create({
      data: { visitorId, type, page, lang, ...details },
    });
  }

  async getAnalytics(range: SiteRange) {
    const now = Math.floor(Date.now() / 1000);
    const from = rangeStart(range, now);
    const since = new Date(from * 1000);
    const { days, bucketSeconds } = SITE_RANGES[range];

    const [[totals], rows, buttons, pages, sources] = await Promise.all([
      this.prisma.$queryRaw<Totals[]>`
        SELECT count(DISTINCT "visitorId")::int AS "visitors",
               count(*) FILTER (WHERE "type" = 'VIEW')::int AS "views",
               count(DISTINCT "visitorId") FILTER (WHERE "type" = 'CLICK')::int AS "clickers",
               count(*) FILTER (WHERE "type" = 'CLICK')::int AS "clicks"
        FROM "SiteEvent" WHERE "at" >= ${since}`,
      this.prisma.$queryRaw<Point[]>`
        SELECT (floor((extract(epoch FROM "at") - ${from}::int) / ${bucketSeconds}::int) * ${bucketSeconds}::int + ${from}::int)::float8 AS "t",
               count(DISTINCT "visitorId")::int AS "visitors",
               count(*) FILTER (WHERE "type" = 'VIEW')::int AS "views",
               count(DISTINCT "visitorId") FILTER (WHERE "type" = 'CLICK')::int AS "clickers",
               count(*) FILTER (WHERE "type" = 'CLICK')::int AS "clicks"
        FROM "SiteEvent" WHERE "at" >= ${since}
        GROUP BY 1`,
      // `place` is null on the row that sums a button over the whole site:
      // one person may press it in two places, so the places do not add up.
      this.prisma.$queryRaw<
        {
          button: string;
          place: string | null;
          clicks: number;
          visitors: number;
        }[]
      >`
        SELECT "button", "place", count(*)::int AS "clicks",
               count(DISTINCT "visitorId")::int AS "visitors"
        FROM "SiteEvent" WHERE "at" >= ${since} AND "type" = 'CLICK'
        GROUP BY GROUPING SETS (("button"), ("button", "place"))
        ORDER BY "clicks" DESC, "button", "place"`,
      this.prisma.$queryRaw<
        { page: string; lang: string; views: number; visitors: number }[]
      >`
        SELECT "page", "lang", count(*)::int AS "views",
               count(DISTINCT "visitorId")::int AS "visitors"
        FROM "SiteEvent" WHERE "at" >= ${since} AND "type" = 'VIEW'
        GROUP BY 1, 2 ORDER BY "visitors" DESC, 1, 2`,
      this.prisma.$queryRaw<{ source: string; visitors: number }[]>`
        SELECT "source", count(DISTINCT "visitorId")::int AS "visitors"
        FROM "SiteEvent" WHERE "at" >= ${since} AND "source" IS NOT NULL
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20`,
    ]);

    // Empty hours and days are real zeros; those still ahead are left out.
    const byTime = new Map(rows.map((r) => [r.t, r]));
    const points: Point[] = [];
    for (let t = from; t <= now; t += bucketSeconds) {
      points.push(
        byTime.get(t) ?? { t, visitors: 0, views: 0, clickers: 0, clicks: 0 },
      );
    }
    return {
      range,
      from,
      to: from + days * DAY,
      bucketSeconds,
      totals,
      points,
      buttons,
      pages,
      sources,
    };
  }
}
