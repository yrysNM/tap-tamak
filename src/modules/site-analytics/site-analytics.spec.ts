import { SiteEventType } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../../core/database/prisma.service';
import { CreateSiteEventDto } from './dto/create-site-event.dto';
import { rangeStart, SiteAnalyticsService } from './site-analytics.service';

const view = {
  visitorId: '3f0c1f8e-6c3b-4b7e-9d0a-0d8a3c1b2e4f',
  type: 'VIEW',
  page: 'home',
  lang: 'kk',
  source: ' Instagram ',
};
const click = {
  ...view,
  type: 'CLICK',
  source: undefined,
  button: 'app_store',
  place: 'hero',
};

const parse = async (body: Record<string, unknown>) => {
  const dto = plainToInstance(CreateSiteEventDto, body);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return { dto, wrong: errors.map((e) => e.property) };
};

describe('site analytics', () => {
  it('accepts a view and a click', async () => {
    const { dto, wrong } = await parse(view);
    expect(wrong).toEqual([]);
    expect(dto.source).toBe('instagram');
    expect((await parse(click)).wrong).toEqual([]);
  });

  it.each([
    ['visitorId', 'me'],
    ['type', 'SCROLL'],
    ['page', '/admin'],
    ['lang', 'en'],
    ['button', 'unknown'],
    ['button', undefined],
    ['place', undefined],
  ])('refuses a click with %s = %s', async (key, value) => {
    expect((await parse({ ...click, [key]: value })).wrong).toEqual([key]);
  });

  it.each([
    ['l.instagram.com', 'instagram'],
    ['IG', 'instagram'],
    ['google.kz', 'google'],
    ['t.me', 'telegram'],
    ['direct', 'direct'],
    ['Example.com', 'example.com'],
  ])('names the source %s as %s', async (source, name) => {
    expect((await parse({ ...view, source })).dto.source).toBe(name);
  });

  it('keeps a button only on clicks', async () => {
    const create = jest.fn();
    const service = new SiteAnalyticsService({
      siteEvent: { create },
    } as unknown as PrismaService);
    await service.record({
      ...(click as CreateSiteEventDto),
      type: SiteEventType.VIEW,
    });
    expect(create.mock.calls[0][0].data).not.toHaveProperty('button');
  });

  it('starts days at midnight in Kazakhstan', () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const before = at('2027-01-02T18:59:59Z');
    const after = at('2027-01-02T19:00:00Z');
    expect(rangeStart('today', before)).toBe(at('2027-01-01T19:00:00Z'));
    expect(rangeStart('today', after)).toBe(at('2027-01-02T19:00:00Z'));
    expect(rangeStart('7d', after)).toBe(at('2026-12-27T19:00:00Z'));
  });
});
