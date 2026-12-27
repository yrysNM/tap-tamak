import { PrismaService } from '../../core/database/prisma.service';
import { MetricsCollectorService } from './metrics-collector.service';
import { RequestStatsService } from './request-stats.service';

describe('MetricsCollectorService', () => {
  const setup = () => {
    const serverMetric = {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    };
    const requests = new RequestStatsService();
    const collector = new MetricsCollectorService(
      { serverMetric } as unknown as PrismaService,
      requests,
    );
    return { serverMetric, requests, collector };
  };

  it('stores the requests of the minute and starts counting again', async () => {
    const { serverMetric, requests, collector } = setup();
    requests.record(200, 10);
    requests.record(404, 20);
    requests.record(500, 30);

    await collector.storeMinute(new Date('2026-12-27T10:06:00.100Z'));
    await collector.storeMinute(new Date('2026-12-27T10:07:00.100Z'));

    const rows = serverMetric.createMany.mock.calls.map(([arg]) => arg.data);
    expect(rows[0]).toMatchObject({
      at: new Date('2026-12-27T10:05:00.000Z'),
      requests: 3,
      errors: 1,
      p95Ms: 30,
    });
    expect(rows[1]).toMatchObject({ requests: 0, errors: 0, p95Ms: null });
  });

  it('deletes rows older than 8 days, at most once an hour', async () => {
    const { serverMetric, collector } = setup();
    await collector.storeMinute(new Date('2026-12-27T10:05:00.000Z'));
    await collector.storeMinute(new Date('2026-12-27T10:06:00.000Z'));
    expect(serverMetric.deleteMany).toHaveBeenCalledTimes(1);
    expect(serverMetric.deleteMany).toHaveBeenCalledWith({
      where: { at: { lt: new Date('2026-12-19T10:05:00.000Z') } },
    });
    await collector.storeMinute(new Date('2026-12-27T11:05:00.000Z'));
    expect(serverMetric.deleteMany).toHaveBeenCalledTimes(2);
  });

  it('survives a database failure', async () => {
    const { serverMetric, collector } = setup();
    jest.spyOn(collector['logger'], 'error').mockImplementation();
    serverMetric.createMany.mockRejectedValue(new Error('db down'));
    await expect(collector.storeMinute()).resolves.toBeUndefined();
  });
});
