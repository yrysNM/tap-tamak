import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../../core/database/prisma.service';
import { normalizeKzPhone } from './cook-application';
import { CookLeadService } from './cook-lead.service';
import { CreateCookApplicationDto } from './dto/create-cook-application.dto';
import { SiteLeadsController } from './site-leads.controller';

const valid = {
  name: ' Айгүл ',
  phone: '8 701 123-45-67',
  email: '',
  city: 'Алматы',
  experience: 'home',
  foods: ['homemade', 'bakery'],
  lang: 'kk',
  website: '',
};

const parse = async (over: Record<string, unknown> = {}) => {
  const dto = plainToInstance(CreateCookApplicationDto, { ...valid, ...over });
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return { dto, wrong: errors.map((e) => e.property) };
};

describe('cook questionnaire', () => {
  const create = jest.fn();
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const service = new CookLeadService({
    cookLead: { create, findMany, count },
  } as unknown as PrismaService);
  const controller = new SiteLeadsController(service);

  beforeEach(() => jest.clearAllMocks());

  it.each([
    '8 701 123-45-67',
    '+7 (701) 123 45 67',
    '7011234567',
    '77011234567',
  ])('reads the phone %s', (phone) =>
    expect(normalizeKzPhone(phone)).toBe('+77011234567'),
  );

  it('accepts a filled form without an email', async () => {
    const { dto, wrong } = await parse();
    expect(wrong).toEqual([]);
    expect(dto).toMatchObject({ name: 'Айгүл', phone: '+77011234567' });
    expect(dto.email).toBeUndefined();
  });

  it.each([
    ['name', '  '],
    ['phone', '12345'],
    ['phone', undefined],
    ['email', 'not-an-email'],
    ['experience', 'chef'],
    ['foods', []],
    ['foods', ['sushi']],
    ['foods', 'bakery'],
    ['extra', 'x'],
  ])('rejects %s = %j', async (field, value) => {
    expect((await parse({ [field]: value })).wrong).toEqual([field]);
  });

  it('stores readable answers and the phone where the CRM looks for it', async () => {
    await controller.createCookApplication((await parse()).dto);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fullName: 'Айгүл',
        email: '',
        source: 'site-cook',
        message:
          'Город: Алматы\nОпыт: Домашний повар / любитель\n' +
          'Будет продавать: Домашняя еда, Выпечка\nЯзык анкеты: казахский',
        rawPayload: expect.objectContaining({ phone: '+77011234567' }),
      }),
    });
  });

  it('does not store a form with the spam trap filled', async () => {
    const { dto } = await parse({ website: 'http://spam' });
    await expect(controller.createCookApplication(dto)).resolves.toEqual({
      ok: true,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('lists both questionnaires for the cook page and only messages for the site page', async () => {
    await service.findManyForCms({ source: 'tilda' });
    await service.findManyForCms({ source: 'site' });
    expect(findMany.mock.calls.map(([a]) => a.where.source.in)).toEqual([
      ['tilda', 'site-cook'],
      ['site'],
    ]);
  });
});
