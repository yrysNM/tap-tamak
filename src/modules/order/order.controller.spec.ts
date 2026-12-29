import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { ROLES_KEY } from '../../core/auth/decorators/roles.decorator';
import { BasketController } from '../basket/basket.controller';
import { OrderController } from './order.controller';

describe('OrderController for cooks', () => {
  const cook = { id: 'cook-user', role: Role.COOK, cook: { id: 'cook-1' } } as any;
  const page = { items: [], meta: { total: 0, page: 1, limit: 20 } };

  function setup() {
    const service = {
      listForCook: jest.fn().mockResolvedValue(page),
      listForUser: jest.fn().mockResolvedValue(page),
    };
    return { service, controller: new OrderController(service as any) };
  }

  it('lists kitchen orders by default, as app versions without client mode expect', async () => {
    const { service, controller } = setup();
    await controller.list(cook, {});
    expect(service.listForCook).toHaveBeenCalledWith('cook-1', 1, 20, undefined);
    expect(service.listForUser).not.toHaveBeenCalled();
  });

  it('lists the orders the cook placed with as=customer', async () => {
    const { service, controller } = setup();
    await controller.list(cook, { as: 'customer' });
    expect(service.listForUser).toHaveBeenCalledWith('cook-user', 1, 20, undefined);
    expect(service.listForCook).not.toHaveBeenCalled();
  });

  it('lets cooks use the basket and every customer order action', () => {
    const roles = (target: object) => new Reflector().get<Role[]>(ROLES_KEY, target as any);
    const p = OrderController.prototype;
    for (const target of [
      BasketController,
      p.createFromCart,
      p.prepareFromCart,
      p.createFromCartMultipart,
      p.acceptDeliveredOrder,
      p.rejectDeliveredOrder,
      p.uploadPaymentReceipt,
    ]) {
      expect(roles(target)).toContain(Role.COOK);
    }
  });
});
