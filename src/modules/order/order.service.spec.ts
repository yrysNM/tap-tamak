import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrderStatus, PaymentStatus, Role, VerificationStatus } from '@prisma/client';
import { OrderService } from './order.service';
import { CheckoutOrderDto } from './dto/checkout-order.dto';
import { CheckoutMultipartFormDto } from './dto/checkout-multipart-form.dto';

function paymentReviewMock() {
  return { analyzeInBackground: jest.fn(), summary: jest.fn() };
}

function storageMock() {
  return {
    saveOrderCheckoutPhoto: jest.fn().mockResolvedValue('orders/user-1/checkout-test.jpg'),
  };
}

function checkoutDto(over: Partial<CheckoutOrderDto> = {}): CheckoutOrderDto {
  return {
    addressLine: 'ул. Абая, 1',
    contactPhone: '+77000000000',
    saveAddress: false,
    ...over,
  };
}

describe('OrderService', () => {
  it('blocks order creation when cook schedule is inactive', async () => {
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cart-1',
          cookId: 'cook-1',
          items: [
            {
              dishId: 'dish-1',
              quantity: 1,
              dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 1000, name: 'Plov' },
            },
          ],
        }),
      },
      cook: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cook-1',
          businessName: 'Test',
          rating: 5,
          verificationStatus: VerificationStatus.APPROVED,
          isAvailable: true,
          workStartAt: new Date('2000-01-01T08:00:00.000Z'),
          workEndAt: new Date('2000-01-01T09:00:00.000Z'),
          user: { firstName: 'A', lastName: 'B' },
        }),
      },
      $transaction: jest.fn(),
    };

    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);

    await expect(service.createFromCart('user-1', checkoutDto())).rejects.toThrow(
      /is not active at this time/,
    );
  });

  it('prepareFromCart returns dish-only totals without persisting', async () => {
    const now = Date.now();
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cart-1',
          cookId: 'cook-1',
          items: [
            {
              dishId: 'dish-1',
              quantity: 2,
              dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 1500, name: 'Soup' },
            },
          ],
        }),
      },
      cook: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cook-1',
          businessName: 'Aliya',
          rating: 4.8,
          verificationStatus: VerificationStatus.APPROVED,
          isAvailable: true,
          workStartAt: new Date(now - 3600000),
          workEndAt: new Date(now + 3600000),
          user: { firstName: 'Aliya', lastName: 'K' },
        }),
      },
      $transaction: jest.fn(),
    };

    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const dto = checkoutDto({ city: 'Almaty', discountAmount: 0 });
    const result = await service.prepareFromCart('user-1', dto);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(result.itemsTotal).toBe(3000);
    expect(result.totalAmount).toBe(4500);
    expect(result.deliveryFee).toBe(1500);
    expect(result.platformFeePercent).toBe(12);
    expect(result.platformFee).toBe(360);
    expect(result.discountAmount).toBe(0);
    expect(result.cook.businessName).toBe('Aliya');
    expect(result.basketId).toBe('cart-1');
    expect(result.delivery.addressLine).toBe('ул. Абая, 1');
    expect(result.delivery.city).toBe('Almaty');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].lineSubtotal).toBe(3000);
  });

  it('prepareFromCart applies flat delivery fee and ignores discount in final total', async () => {
    const now = Date.now();
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cart-1',
          cookId: 'cook-1',
          items: [
            {
              dishId: 'dish-1',
              quantity: 1,
              dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 3000, name: 'Set' },
            },
          ],
        }),
      },
      cook: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cook-1',
          businessName: 'Chef',
          rating: 5,
          verificationStatus: VerificationStatus.APPROVED,
          isAvailable: true,
          workStartAt: new Date(now - 3600000),
          workEndAt: new Date(now + 3600000),
          user: { firstName: 'A', lastName: 'B' },
        }),
      },
      $transaction: jest.fn(),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const result = await service.prepareFromCart('user-1', checkoutDto({ discountAmount: 800 }));
    expect(result.itemsTotal).toBe(3000);
    expect(result.deliveryFee).toBe(1500);
    expect(result.discountAmount).toBe(0);
    expect(result.totalAmount).toBe(4500);
  });

  it('prepareFromCart rejects empty cart', async () => {
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.prepareFromCart('user-1', checkoutDto())).rejects.toThrow(BadRequestException);
  });

  describe('delivery zone', () => {
    // Timiryazev 42, Bostandyk district; Karasai Batyr 82 is in Almaly district.
    const inZone = { deliveryLatitude: 43.218, deliveryLongitude: 76.905 };
    const outOfZone = { deliveryLatitude: 43.25, deliveryLongitude: 76.93 };

    function serviceWithCook(location: { latitude: number | null; longitude: number | null }) {
      const now = Date.now();
      const prisma = {
        cart: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cart-1',
            items: [
              {
                dishId: 'dish-1',
                quantity: 1,
                dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 1000, name: 'Plov' },
              },
            ],
          }),
        },
        cook: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cook-1',
            businessName: 'Aliya',
            rating: 5,
            verificationStatus: VerificationStatus.APPROVED,
            isAvailable: true,
            workStartAt: new Date(now - 3600000),
            workEndAt: new Date(now + 3600000),
            ...location,
            user: { firstName: 'A', lastName: 'B' },
          }),
        },
        $transaction: jest.fn(),
      };
      return new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    }

    afterEach(() => {
      delete process.env.REQUIRE_DELIVERY_COORDS;
    });

    it('accepts an address in a delivery district with a cook within 2 km', async () => {
      const service = serviceWithCook({ latitude: 43.22, longitude: 76.91 });
      const result = await service.prepareFromCart('user-1', checkoutDto(inZone));
      expect(result.itemsTotal).toBe(1000);
    });

    it('rejects an address outside the delivery districts', async () => {
      const service = serviceWithCook({ latitude: 43.22, longitude: 76.91 });
      await expect(service.prepareFromCart('user-1', checkoutDto(outOfZone))).rejects.toThrow(
        /^DELIVERY_OUTSIDE_ZONE:/,
      );
    });

    it('rejects a cook farther than 2 km from the address', async () => {
      const service = serviceWithCook({ latitude: 43.25, longitude: 76.93 });
      await expect(service.createFromCart('user-1', checkoutDto(inZone))).rejects.toThrow(
        /^COOK_TOO_FAR:/,
      );
    });

    it('rejects a cook without a location when the address is known', async () => {
      const service = serviceWithCook({ latitude: null, longitude: null });
      await expect(service.prepareFromCart('user-1', checkoutDto(inZone))).rejects.toThrow(
        /^COOK_LOCATION_UNKNOWN:/,
      );
    });

    it('keeps legacy clients without coordinates working while the flag is off', async () => {
      const service = serviceWithCook({ latitude: null, longitude: null });
      const result = await service.prepareFromCart('user-1', checkoutDto());
      expect(result.itemsTotal).toBe(1000);
    });

    it('rejects checkout without coordinates when REQUIRE_DELIVERY_COORDS=true', async () => {
      process.env.REQUIRE_DELIVERY_COORDS = 'true';
      const service = serviceWithCook({ latitude: 43.22, longitude: 76.91 });
      await expect(service.prepareFromCart('user-1', checkoutDto())).rejects.toThrow(
        /^DELIVERY_COORDS_REQUIRED:/,
      );
    });
  });

  it('listForCook excludes pre-kitchen statuses', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const prisma = {
      order: { findMany, count },
      $transaction: jest.fn((ops: [Promise<unknown>, Promise<unknown>]) => Promise.all(ops)),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await service.listForCook('cook-1', 1, 20);
    expect(findMany).toHaveBeenCalled();
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      cookId: 'cook-1',
      AND: expect.arrayContaining([
        { status: { notIn: [OrderStatus.AWAITING_PAYMENT] } },
      ]),
    });
  });

  it('updateStatus rejects cook action on AWAITING_PAYMENT', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_PAYMENT,
        }),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(
      service.updateStatus('o1', 'cook-1', OrderStatus.CONFIRMED),
    ).rejects.toThrow(BadRequestException);
  });

  it('markOrderPaidByAdmin from AWAITING_PAYMENT moves to AWAITING_COOK_ACCEPTANCE', async () => {
    const orders: Record<
      string,
      { id: string; userId: string; status: OrderStatus; paymentStatus: PaymentStatus }
    > = {
      o1: {
        id: 'o1',
        userId: 'u1',
        status: OrderStatus.AWAITING_PAYMENT,
        paymentStatus: PaymentStatus.PENDING,
      },
    };

    const orderApi = {
      findUnique: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve(orders[id] ? { ...orders[id] } : null),
      ),
      findUniqueOrThrow: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve({ ...orders[id], items: [], user: {}, cook: {} }),
      ),
      update: jest.fn(
        ({
          where: { id },
          data,
        }: {
          where: { id: string };
          data: { status?: OrderStatus; paymentStatus?: PaymentStatus; paymentProvider?: null };
        }) => {
          orders[id] = { ...orders[id], ...data };
          return Promise.resolve({ ...orders[id] });
        },
      ),
    };

    const prisma = {
      order: orderApi,
      $transaction: jest.fn(),
    };

    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await service.markOrderPaidByAdmin('o1');
    expect(orders.o1.status).toBe(OrderStatus.AWAITING_COOK_ACCEPTANCE);
    expect(orders.o1.paymentStatus).toBe(PaymentStatus.COMPLETED);
  });

  it('markOrderPaidByAdmin is idempotent when already completed', async () => {
    const orders: Record<string, { id: string; status: OrderStatus; paymentStatus: PaymentStatus }> = {
      o1: {
        id: 'o1',
        status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
        paymentStatus: PaymentStatus.COMPLETED,
      },
    };
    const orderApi = {
      findUnique: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve(orders[id] ? { ...orders[id] } : null),
      ),
      findUniqueOrThrow: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve({ ...orders[id], items: [], user: {}, cook: {} }),
      ),
      update: jest.fn(),
    };
    const prisma = { order: orderApi, $transaction: jest.fn() };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await service.markOrderPaidByAdmin('o1');
    expect(orderApi.update).not.toHaveBeenCalled();
  });

  it('markOrderPaidByAdmin rejects non-payable order state', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          status: OrderStatus.COOKING,
          paymentStatus: PaymentStatus.PENDING,
        }),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.markOrderPaidByAdmin('o1')).rejects.toThrow(BadRequestException);
  });

  it('setOrderPaymentStatusByAdmin updates payment and releases cook queue', async () => {
    const orders: Record<string, { id: string; status: OrderStatus; paymentStatus: PaymentStatus }> = {
      o1: { id: 'o1', status: OrderStatus.AWAITING_PAYMENT, paymentStatus: PaymentStatus.PENDING },
    };
    const orderApi = {
      findUnique: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve(orders[id] ? { ...orders[id] } : null),
      ),
      findUniqueOrThrow: jest.fn(({ where: { id } }: { where: { id: string } }) =>
        Promise.resolve({ ...orders[id], items: [], user: {}, cook: {} }),
      ),
      update: jest.fn(
        ({
          where: { id },
          data,
        }: {
          where: { id: string };
          data: { status?: OrderStatus; paymentStatus?: PaymentStatus };
        }) => {
          orders[id] = { ...orders[id], ...data };
          return Promise.resolve({ ...orders[id] });
        },
      ),
    };
    const prisma = { order: orderApi, $transaction: jest.fn() };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await service.setOrderPaymentStatusByAdmin('o1', { paymentStatus: PaymentStatus.COMPLETED });
    expect(orders.o1.paymentStatus).toBe(PaymentStatus.COMPLETED);
    expect(orders.o1.status).toBe(OrderStatus.AWAITING_COOK_ACCEPTANCE);
  });

  it('setOrderStatusByAdmin rejects when payment is not completed', async () => {
    const prisma = {
      order: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'o1',
          paymentStatus: PaymentStatus.PENDING,
        }),
        update: jest.fn(),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(
      service.setOrderStatusByAdmin('o1', OrderStatus.READY),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('acceptCookOrder rejects when payment is not completed', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          userId: 'u1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
          paymentStatus: PaymentStatus.PENDING,
        }),
      },
      $transaction: jest.fn(),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.acceptCookOrder('o1', 'cook-1', 30)).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('getOrderById forbids cook for AWAITING_PAYMENT', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          userId: 'u1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_PAYMENT,
        }),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.getOrderById('o1', 'u1', Role.COOK, 'cook-1')).rejects.toThrow(ForbiddenException);
  });

  it('getOrderById allows cook for AWAITING_COOK_ACCEPTANCE without customer details', async () => {
    const order = {
      id: 'o1',
      userId: 'u1',
      cookId: 'cook-1',
      status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
      totalAmount: 5000,
      deliveryAddress: 'Almaty, Abay 1',
      contactPhone: '+77001234567',
      items: [],
      user: { firstName: 'Client', phone: '+77001234567' },
      cook: {},
    };
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue(order),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const { user: _user, userId: _userId, contactPhone: _phone, ...cookVisible } = order;
    await expect(service.getOrderById('o1', 'u1', Role.COOK, 'cook-1')).resolves.toEqual({
      ...cookVisible,
      commissionPercent: 12,
      commission: 600,
      platformFee: 600,
      platformFeePercent: 12,
      cookPayout: 4400,
    });
  });

  it('createFromCart persists order basketId with items total plus delivery fee', async () => {
    const now = Date.now();
    let createData: { basketId?: string; totalAmount?: number; status?: OrderStatus } = {};
    const mockTx = {
      order: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(({ data }: { data: typeof createData }) => {
          createData = data;
          return Promise.resolve({ id: 'ord-json', ...data });
        }),
      },
      orderItem: { createMany: jest.fn() },
      cartItem: { deleteMany: jest.fn() },
      cart: { delete: jest.fn() },
      address: { updateMany: jest.fn(), create: jest.fn() },
    };
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cart-1',
          cookId: 'cook-1',
          items: [
            {
              dishId: 'dish-1',
              quantity: 2,
              dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 1200, name: 'Lagman' },
            },
          ],
        }),
      },
      cook: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cook-1',
          businessName: 'Chef',
          rating: 5,
          verificationStatus: VerificationStatus.APPROVED,
          isAvailable: true,
          workStartAt: new Date(now - 3600000),
          workEndAt: new Date(now + 3600000),
          user: { firstName: 'A', lastName: 'B' },
        }),
      },
      $transaction: jest.fn(async (fn: (tx: typeof mockTx) => Promise<{ id: string }>) => fn(mockTx)),
    };

    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const result = await service.createFromCart('user-1', checkoutDto({ discountAmount: 300 }));
    expect(result.orderId).toBe('ord-json');
    expect(createData.basketId).toBe('cart-1');
    expect(createData.totalAmount).toBe(3900);
    expect(createData.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect((createData as { payAmount?: number }).payAmount).toBe(3900);

    // Another open order already asks for 3900 (and a legacy one for 3899): the new one gets 3898.
    mockTx.order.findMany.mockResolvedValueOnce([
      { payAmount: 3900, totalAmount: 3900 },
      { payAmount: null, totalAmount: 3899 },
    ]);
    await service.createFromCart('user-1', checkoutDto({ discountAmount: 300 }));
    expect((createData as { payAmount?: number }).payAmount).toBe(3898);
    expect(createData.totalAmount).toBe(3900);
    expect(mockTx.order.findMany.mock.calls[1][0].where).toMatchObject({
      status: OrderStatus.AWAITING_PAYMENT,
      paymentStatus: { not: PaymentStatus.COMPLETED },
    });
  });

  it('createFromCartMultipart creates AWAITING_PAYMENT and saves photo', async () => {
    const storage = storageMock();
    const now = Date.now();
    let createData: {
      status?: OrderStatus;
      basketId?: string;
      totalAmount?: number;
      checkoutPhotoPath?: string | null;
      courierComment?: null;
    } =
      {};
    const mockTx = {
      order: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(({ data }: { data: typeof createData }) => {
          createData = data;
          return Promise.resolve({ id: 'ord-new', ...data });
        }),
      },
      orderItem: { createMany: jest.fn() },
      cartItem: { deleteMany: jest.fn() },
      cart: { delete: jest.fn() },
      address: { updateMany: jest.fn(), create: jest.fn() },
    };
    const prisma = {
      cart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cart-1',
          cookId: 'cook-1',
          items: [
            {
              dishId: 'd1',
              quantity: 1,
              dish: { id: 'd1', cookId: 'cook-1', isAvailable: true, price: 100, name: 'Soup' },
            },
          ],
        }),
      },
      cook: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cook-1',
          businessName: 'Chef',
          rating: 5,
          verificationStatus: VerificationStatus.APPROVED,
          isAvailable: true,
          workStartAt: new Date(now - 3600000),
          workEndAt: new Date(now + 3600000),
          user: { firstName: 'A', lastName: 'B' },
        }),
      },
      $transaction: jest.fn(async (fn: (tx: typeof mockTx) => Promise<{ id: string }>) => fn(mockTx)),
    };
    const service = new OrderService(prisma as any, storage as any, paymentReviewMock() as any);
    const form: CheckoutMultipartFormDto = {
      addressLine: 'ул. Тест, 1',
      contactPhone: '+77000000000',
      saveAddress: false,
    };
    const photo = { buffer: Buffer.from('fake'), mimetype: 'image/jpeg', size: 4 } as any;
    const result = await service.createFromCartMultipart('user-1', form, photo);
    expect(result.orderId).toBe('ord-new');
    expect(createData.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(createData.basketId).toBe('cart-1');
    expect(createData.totalAmount).toBe(1600);
    expect(createData.checkoutPhotoPath).toBe('orders/user-1/checkout-test.jpg');
    expect(createData.courierComment).toBeNull();
    expect(storage.saveOrderCheckoutPhoto).toHaveBeenCalled();
  });

  it('acceptCookOrder moves to COOKING with cook preparation time', async () => {
    const notifications: unknown[] = [];
    let updatePayload: { status?: OrderStatus; preparationTimeMinutes?: number } = {};
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValueOnce({
          id: 'o1',
          userId: 'u1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
          paymentStatus: PaymentStatus.COMPLETED,
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'o1',
          preparationTimeMinutes: 35,
          items: [],
          user: {},
          cook: { user: {} },
        }),
      },
      $transaction: jest.fn(async (fn: (tx: { order: { update: jest.Mock }; notification: { create: jest.Mock } }) => Promise<void>) => {
        await fn({
          order: {
            update: jest.fn(({ data }: { data: typeof updatePayload }) => {
              updatePayload = data;
              return Promise.resolve({});
            }),
          },
          notification: {
            create: jest.fn((args: { data: unknown }) => {
              notifications.push(args.data);
              return Promise.resolve({});
            }),
          },
        });
      }),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const out = await service.acceptCookOrder('o1', 'cook-1', 35);
    expect(out.preparationTimeMinutes).toBe(35);
    expect(out.order.id).toBe('o1');
    expect(updatePayload.status).toBe(OrderStatus.COOKING);
    expect(updatePayload.preparationTimeMinutes).toBe(35);
    expect(notifications).toHaveLength(1);
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('rejectCookOrder cancels with reason', async () => {
    const notifications: unknown[] = [];
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          userId: 'u1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'o1',
          status: OrderStatus.CANCELLED,
          rejectionReason: 'Too busy',
          items: [],
          user: {},
          cook: { user: {} },
        }),
      },
      $transaction: jest.fn(async (fn: (tx: { order: { update: jest.Mock }; notification: { create: jest.Mock } }) => Promise<void>) => {
        await fn({
          order: { update: jest.fn() },
          notification: {
            create: jest.fn((args: { data: unknown }) => {
              notifications.push(args.data);
              return Promise.resolve({});
            }),
          },
        });
      }),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const order = await service.rejectCookOrder('o1', 'cook-1', 'Too busy');
    expect(order.rejectionReason).toBe('Too busy');
    expect(notifications).toHaveLength(1);
  });

  it('updateStatus rejects AWAITING_COOK_ACCEPTANCE', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          cookId: 'cook-1',
          status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
        }),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.updateStatus('o1', 'cook-1', OrderStatus.CONFIRMED)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('updateStatus lets the cook mark a COOKING order READY and stamps readyAt', async () => {
    const update = jest.fn().mockResolvedValue({ id: 'o1', cookId: 'cook-1', status: OrderStatus.READY });
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({ id: 'o1', cookId: 'cook-1', status: OrderStatus.COOKING }),
        update,
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const out = await service.updateStatus('o1', 'cook-1', OrderStatus.READY);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { status: OrderStatus.READY, readyAt: expect.any(Date) },
    });
    expect(out.status).toBe(OrderStatus.READY);
  });

  it('acceptDeliveredOrder moves DELIVERED to CONFIRMED', async () => {
    const notifications: unknown[] = [];
    let updatePayload: { status?: OrderStatus } = {};
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValueOnce({
          id: 'o1',
          userId: 'u1',
          status: OrderStatus.DELIVERED,
          cook: { userId: 'cook-user-1' },
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'o1',
          status: OrderStatus.CONFIRMED,
          items: [],
          cook: {},
        }),
      },
      $transaction: jest.fn(async (fn: (tx: { order: { update: jest.Mock }; notification: { create: jest.Mock } }) => Promise<void>) => {
        await fn({
          order: {
            update: jest.fn(({ data }: { data: typeof updatePayload }) => {
              updatePayload = data;
              return Promise.resolve({});
            }),
          },
          notification: {
            create: jest.fn((args: { data: unknown }) => {
              notifications.push(args.data);
              return Promise.resolve({});
            }),
          },
        });
      }),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const order = await service.acceptDeliveredOrder('o1', 'u1');
    expect(order.status).toBe(OrderStatus.CONFIRMED);
    expect(updatePayload.status).toBe(OrderStatus.CONFIRMED);
    expect(notifications).toHaveLength(1);
    expect((notifications[0] as { userId: string }).userId).toBe('cook-user-1');
  });

  it('rejectDeliveredOrder cancels with reason', async () => {
    const notifications: unknown[] = [];
    let updatePayload: { status?: OrderStatus; rejectionReason?: string } = {};
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          userId: 'u1',
          status: OrderStatus.DELIVERED,
          cook: { userId: 'cook-user-1' },
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'o1',
          status: OrderStatus.CANCELLED,
          rejectionReason: 'Wrong items',
          items: [],
          cook: {},
        }),
      },
      $transaction: jest.fn(async (fn: (tx: { order: { update: jest.Mock }; notification: { create: jest.Mock } }) => Promise<void>) => {
        await fn({
          order: {
            update: jest.fn(({ data }: { data: typeof updatePayload }) => {
              updatePayload = data;
              return Promise.resolve({});
            }),
          },
          notification: {
            create: jest.fn((args: { data: unknown }) => {
              notifications.push(args.data);
              return Promise.resolve({});
            }),
          },
        });
      }),
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const order = await service.rejectDeliveredOrder('o1', 'u1', 'Wrong items');
    expect(order.rejectionReason).toBe('Wrong items');
    expect(updatePayload.status).toBe(OrderStatus.CANCELLED);
    expect(updatePayload.rejectionReason).toBe('Wrong items');
    expect(notifications).toHaveLength(1);
  });

  it('acceptDeliveredOrder rejects non-DELIVERED status', async () => {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          userId: 'u1',
          status: OrderStatus.COOKING,
          cook: { userId: 'cook-user-1' },
        }),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    await expect(service.acceptDeliveredOrder('o1', 'u1')).rejects.toThrow(BadRequestException);
  });

  it('setOrderStatusByAdmin moves to the next step', async () => {
    const fullOrder = {
      id: 'o1',
      status: OrderStatus.COOKING,
      items: [],
      user: {},
      cook: { user: { firstName: 'a', lastName: 'b', phone: '1' } },
    };
    const prisma = {
      order: {
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'o1',
            status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
            paymentStatus: PaymentStatus.COMPLETED,
          })
          .mockResolvedValueOnce(fullOrder),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
    const out = await service.setOrderStatusByAdmin('o1', OrderStatus.COOKING);
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: expect.objectContaining({ status: OrderStatus.COOKING }),
    });
    expect(out.status).toBe(OrderStatus.COOKING);
  });
  describe('payment window', () => {
    const now = new Date('2026-12-12T10:00:00.000Z');

    function sweepPrisma(expired: { id: string; userId: string }[], updatedCount = 1) {
      const tx = {
        order: { updateMany: jest.fn().mockResolvedValue({ count: updatedCount }) },
        notification: { create: jest.fn().mockResolvedValue({}) },
      };
      return {
        tx,
        order: { findMany: jest.fn().mockResolvedValue(expired) },
        $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      };
    }

    it('cancels unpaid orders without a receipt once the window has passed', async () => {
      const prisma = sweepPrisma([{ id: 'o1', userId: 'u1' }]);
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);

      await expect(service.cancelExpiredUnpaidOrders(now)).resolves.toBe(1);

      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: OrderStatus.AWAITING_PAYMENT,
            paymentStatus: { not: PaymentStatus.COMPLETED },
            paymentReceiptPath: null,
            createdAt: { lt: new Date('2026-12-12T09:45:00.000Z') },
            updatedAt: { lt: new Date('2026-12-12T09:45:00.000Z') },
          },
        }),
      );
      expect(prisma.tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'o1',
          status: OrderStatus.AWAITING_PAYMENT,
          paymentStatus: { not: PaymentStatus.COMPLETED },
          paymentReceiptPath: null,
        },
        data: expect.objectContaining({ status: OrderStatus.CANCELLED }),
      });
      expect(prisma.tx.notification.create).toHaveBeenCalledTimes(1);
    });

    it('skips an order that got paid or a receipt between the read and the cancel', async () => {
      const prisma = sweepPrisma([{ id: 'o1', userId: 'u1' }], 0);
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);

      await expect(service.cancelExpiredUnpaidOrders(now)).resolves.toBe(0);
      expect(prisma.tx.notification.create).not.toHaveBeenCalled();
    });

    it('honours PAYMENT_TIMEOUT_MINUTES', async () => {
      process.env.PAYMENT_TIMEOUT_MINUTES = '20';
      try {
        const prisma = sweepPrisma([]);
        const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
        await service.cancelExpiredUnpaidOrders(now);
        expect(prisma.order.findMany.mock.calls[0][0].where.createdAt).toEqual({
          lt: new Date('2026-12-12T09:40:00.000Z'),
        });
      } finally {
        delete process.env.PAYMENT_TIMEOUT_MINUTES;
      }
    });

    it('getOrderById gives the customer the server payment deadline, none once a receipt is attached', async () => {
      const createdAt = new Date('2026-12-12T10:00:00.000Z');
      const base = {
        id: 'o1',
        userId: 'u1',
        cookId: 'cook-1',
        status: OrderStatus.AWAITING_PAYMENT,
        paymentStatus: PaymentStatus.PENDING,
        createdAt,
        totalAmount: 5000,
        deliveryFee: 1000,
        items: [],
      };
      const findUnique = jest
        .fn()
        .mockResolvedValueOnce({ ...base, paymentReceiptPath: null })
        .mockResolvedValueOnce({ ...base, paymentReceiptPath: 'orders/u1/receipt.jpg' });
      const service = new OrderService({ order: { findUnique } } as any, storageMock() as any, paymentReviewMock() as any);

      const open = await service.getOrderById('o1', 'u1', Role.USER);
      expect((open as any).paymentDeadlineAt).toEqual(new Date('2026-12-12T10:15:00.000Z'));
      const withReceipt = await service.getOrderById('o1', 'u1', Role.USER);
      expect((withReceipt as any).paymentDeadlineAt).toBeNull();
    });

    it('uploadPaymentReceipt refuses when the order left AWAITING_PAYMENT meanwhile', async () => {
      const prisma = {
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'o1',
            userId: 'u1',
            status: OrderStatus.AWAITING_PAYMENT,
            paymentStatus: PaymentStatus.PENDING,
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };
      const storage = { saveOrderPaymentReceipt: jest.fn().mockResolvedValue('orders/u1/r.jpg') };
      const service = new OrderService(prisma as any, storage as any, paymentReviewMock() as any);
      const file = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', size: 1 } as any;

      await expect(service.uploadPaymentReceipt('o1', 'u1', file)).rejects.toThrow(BadRequestException);
    });

    it('uploadPaymentReceipt stores the file hash, restarts the review and starts the check', async () => {
      const stored = {
        id: 'o1',
        userId: 'u1',
        status: OrderStatus.AWAITING_PAYMENT,
        paymentStatus: PaymentStatus.PENDING,
        paymentReceiptPath: 'orders/u1/r.jpg',
        paymentReceiptUploadedAt: new Date(),
        createdAt: new Date(),
        totalAmount: 4500,
        deliveryFee: 0,
        payAmount: 4497,
        receiptHash: 'abc',
        receiptNumber: 'QR1',
        receiptCheck: { verdict: 'LOOKS_OK' },
      };
      const prisma = {
        order: {
          findUnique: jest.fn().mockResolvedValue({ ...stored, paymentReceiptPath: null }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(stored),
        },
      };
      const storage = { saveOrderPaymentReceipt: jest.fn().mockResolvedValue('orders/u1/r.jpg') };
      const review = paymentReviewMock();
      const service = new OrderService(prisma as any, storage as any, review as any);
      const file = { buffer: Buffer.from('receipt-bytes'), mimetype: 'image/png', size: 13 } as any;

      const result = await service.uploadPaymentReceipt('o1', 'u1', file);

      const hash = require('crypto').createHash('sha256').update('receipt-bytes').digest('hex');
      expect(prisma.order.updateMany.mock.calls[0][0].data).toMatchObject({
        receiptHash: hash,
        receiptNumber: null,
      });
      expect(review.analyzeInBackground).toHaveBeenCalledWith('o1', hash, file.buffer, 'image/png');
      expect(result.payAmount).toBe(4497);
      expect(result.receiptReviewDueAt).toBeInstanceOf(Date);
      for (const key of ['receiptHash', 'receiptNumber', 'receiptCheck']) {
        expect(result).not.toHaveProperty(key);
      }
    });
  });

  describe('CRM status changes follow the flow', () => {
    function adminPrisma(order: { status: OrderStatus; paymentStatus: PaymentStatus }) {
      return {
        order: {
          findUnique: jest.fn().mockResolvedValue({ id: 'o1', ...order }),
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'o1',
            ...order,
            items: [],
            user: {},
            cook: { user: { firstName: 'a', lastName: 'b', phone: '1' } },
          }),
          update: jest.fn().mockResolvedValue({}),
        },
      };
    }

    it.each([
      [OrderStatus.COOKING, OrderStatus.DELIVERED],
      [OrderStatus.AWAITING_COOK_ACCEPTANCE, OrderStatus.READY],
      [OrderStatus.COOKING, OrderStatus.CANCELLED],
      [OrderStatus.COOKING, OrderStatus.AWAITING_PAYMENT],
      [OrderStatus.CANCELLED, OrderStatus.CONFIRMED],
      [OrderStatus.CANCELLED, OrderStatus.AWAITING_PAYMENT],
    ])('rejects order status %s → %s', async (from, to) => {
      const prisma = adminPrisma({ status: from, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.setOrderStatusByAdmin('o1', to)).rejects.toThrow(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it.each([
      [OrderStatus.COOKING, OrderStatus.READY],
      [OrderStatus.READY, OrderStatus.ON_THE_WAY],
      [OrderStatus.ON_THE_WAY, OrderStatus.DELIVERED],
      [OrderStatus.DELIVERED, OrderStatus.CONFIRMED],
      [OrderStatus.READY, OrderStatus.COOKING],
      [OrderStatus.DELIVERED, OrderStatus.COOKING],
      [OrderStatus.CONFIRMED, OrderStatus.DELIVERED],
      [OrderStatus.COOKING, OrderStatus.AWAITING_COOK_ACCEPTANCE],
      [OrderStatus.CANCELLED, OrderStatus.READY],
    ])('allows order status %s → %s', async (from, to) => {
      const prisma = adminPrisma({ status: from, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderStatusByAdmin('o1', to);
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: expect.objectContaining({ status: to }),
      });
    });

    it('going back clears the times of the undone steps', async () => {
      const prisma = adminPrisma({ status: OrderStatus.READY, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderStatusByAdmin('o1', OrderStatus.COOKING);
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: { status: OrderStatus.COOKING, readyAt: null },
      });
    });

    it('restoring a cancelled order drops the cancel reason', async () => {
      const prisma = adminPrisma({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderStatusByAdmin('o1', OrderStatus.AWAITING_COOK_ACCEPTANCE);
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: {
          status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
          rejectionReason: null,
          cookingStartedAt: null,
          readyAt: null,
        },
      });
    });

    it('taking back a confirmed payment sends the order back to awaiting payment', async () => {
      const prisma = adminPrisma({
        status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
        paymentStatus: PaymentStatus.COMPLETED,
      });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderPaymentStatusByAdmin('o1', { paymentStatus: PaymentStatus.PENDING });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: expect.objectContaining({
          paymentStatus: PaymentStatus.PENDING,
          status: OrderStatus.AWAITING_PAYMENT,
        }),
      });
    });

    it('allows undoing a refund set by mistake', async () => {
      const prisma = adminPrisma({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.REFUNDED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderPaymentStatusByAdmin('o1', { paymentStatus: PaymentStatus.COMPLETED });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: expect.objectContaining({ paymentStatus: PaymentStatus.COMPLETED }),
      });
    });

    it.each([
      [PaymentStatus.COMPLETED, PaymentStatus.FAILED, OrderStatus.COOKING],
      [PaymentStatus.COMPLETED, PaymentStatus.PENDING, OrderStatus.COOKING],
      [PaymentStatus.COMPLETED, PaymentStatus.PENDING, OrderStatus.DELIVERED],
      [PaymentStatus.REFUNDED, PaymentStatus.PENDING, OrderStatus.CANCELLED],
      [PaymentStatus.PENDING, PaymentStatus.REFUNDED, OrderStatus.AWAITING_PAYMENT],
      [PaymentStatus.COMPLETED, PaymentStatus.REFUNDED, OrderStatus.COOKING],
    ])('rejects payment %s → %s (order %s)', async (from, to, status) => {
      const prisma = adminPrisma({ status, paymentStatus: from });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(
        service.setOrderPaymentStatusByAdmin('o1', { paymentStatus: to }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('allows refunding a cancelled paid order', async () => {
      const prisma = adminPrisma({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.setOrderPaymentStatusByAdmin('o1', { paymentStatus: PaymentStatus.REFUNDED });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: expect.objectContaining({ paymentStatus: PaymentStatus.REFUNDED }),
      });
    });

    it.each(Object.values(OrderStatus).filter((s) => s !== OrderStatus.CANCELLED))(
      'admin can cancel a %s order with a reason',
      async (status) => {
        const prisma = adminPrisma({ status, paymentStatus: PaymentStatus.COMPLETED });
        const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
        await service.cancelOrderByAdmin('o1', '  клиент отказался ');
        expect(prisma.order.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 'o1' },
            data: { status: OrderStatus.CANCELLED, rejectionReason: 'клиент отказался' },
          }),
        );
      },
    );

    it('admin cannot cancel an already cancelled order', async () => {
      const prisma = adminPrisma({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.cancelOrderByAdmin('o1', 'x')).rejects.toThrow(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('admin cannot cancel without a reason', async () => {
      const prisma = adminPrisma({ status: OrderStatus.COOKING, paymentStatus: PaymentStatus.COMPLETED });
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.cancelOrderByAdmin('o1', '   ')).rejects.toThrow(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });

  describe('CONFIRMED is final', () => {
    const confirmed = {
      id: 'o1',
      userId: 'u1',
      cookId: 'cook-1',
      status: OrderStatus.CONFIRMED,
      paymentStatus: PaymentStatus.COMPLETED,
    };

    it('cook cannot move a confirmed order back to COOKING', async () => {
      const prisma = { order: { findUnique: jest.fn().mockResolvedValue(confirmed), update: jest.fn() } };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.updateStatus('o1', 'cook-1', OrderStatus.COOKING)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('neither customer nor cook can cancel a confirmed order', async () => {
      const prisma = { order: { findUnique: jest.fn().mockResolvedValue(confirmed), update: jest.fn() } };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.cancel('o1', 'u1', Role.USER)).rejects.toThrow(BadRequestException);
      await expect(service.cancel('o1', 'cook-user', Role.COOK, 'cook-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });

  describe('admin ordering as a customer', () => {
    const pending = {
      id: 'o2',
      userId: 'admin-1',
      cookId: 'cook-1',
      status: OrderStatus.AWAITING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      paymentReceiptPath: null,
    };

    it('admin can cancel their own order by customer rules', async () => {
      const prisma = {
        order: {
          findUnique: jest.fn().mockResolvedValue(pending),
          update: jest.fn().mockResolvedValue({ ...pending, status: OrderStatus.CANCELLED }),
        },
      };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await service.cancel('o2', 'admin-1', Role.ADMIN);
      expect(prisma.order.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: OrderStatus.CANCELLED }) }),
      );
    });

    it("admin still cannot cancel someone else's order here", async () => {
      const prisma = {
        order: { findUnique: jest.fn().mockResolvedValue(pending), update: jest.fn() },
      };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.cancel('o2', 'admin-2', Role.ADMIN)).rejects.toThrow(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });

  describe('cook ordering as a customer', () => {
    const purchase = {
      id: 'o3',
      userId: 'cook-user',
      cookId: 'cook-2',
      status: OrderStatus.AWAITING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      paymentReceiptPath: null as string | null,
      totalAmount: 2500,
      deliveryFee: 1000,
      createdAt: new Date(),
      items: [],
    };
    const serviceFor = (order: object) => {
      const prisma = {
        order: {
          findUnique: jest.fn().mockResolvedValue(order),
          update: jest.fn().mockResolvedValue({ ...order, status: OrderStatus.CANCELLED }),
        },
      };
      return {
        prisma,
        service: new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any),
      };
    };

    it('sees and cancels an unpaid order placed in another kitchen', async () => {
      const { prisma, service } = serviceFor(purchase);
      const view = await service.getOrderById('o3', 'cook-user', Role.COOK, 'cook-1');
      expect(view).toMatchObject({ id: 'o3', paymentDeadlineAt: expect.anything() });
      await service.cancel('o3', 'cook-user', Role.COOK, 'cook-1');
      expect(prisma.order.update).toHaveBeenCalledTimes(1);
    });

    it('follows customer cancel rules: not once cooking or with a receipt', async () => {
      for (const over of [
        { status: OrderStatus.COOKING },
        { paymentReceiptPath: 'orders/r.pdf' },
      ]) {
        const { prisma, service } = serviceFor({ ...purchase, ...over });
        await expect(service.cancel('o3', 'cook-user', Role.COOK, 'cook-1')).rejects.toThrow(
          BadRequestException,
        );
        expect(prisma.order.update).not.toHaveBeenCalled();
      }
    });

    it("cannot see or cancel someone else's order in another kitchen", async () => {
      const { prisma, service } = serviceFor({ ...purchase, userId: 'stranger' });
      await expect(service.getOrderById('o3', 'cook-user', Role.COOK, 'cook-1')).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.cancel('o3', 'cook-user', Role.COOK, 'cook-1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('cannot order from their own kitchen', async () => {
      const now = Date.now();
      const prisma = {
        cart: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cart-1',
            items: [
              {
                dishId: 'dish-1',
                quantity: 1,
                dish: { id: 'dish-1', cookId: 'cook-1', isAvailable: true, price: 1000, name: 'Plov' },
              },
            ],
          }),
        },
        cook: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cook-1',
            userId: 'cook-user',
            businessName: 'Aliya',
            verificationStatus: VerificationStatus.APPROVED,
            workStartAt: new Date(now - 3600000),
            workEndAt: new Date(now + 3600000),
            user: { firstName: 'A', lastName: 'B' },
          }),
        },
        $transaction: jest.fn(),
      };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      await expect(service.createFromCart('cook-user', checkoutDto())).rejects.toThrow(
        /own kitchen/,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      // Everyone else still can.
      await expect(service.prepareFromCart('user-1', checkoutDto())).resolves.toMatchObject({
        itemsTotal: 1000,
      });
    });
  });

  describe('admin order edit keeps money in sync', () => {
    const base = {
      id: 'o9',
      totalAmount: 4800,
      payAmount: 4800,
      deliveryFee: 1000,
      discountAmount: 0,
      commissionPercent: 12 as number | null,
      commissionAmount: 456 as number | null,
      status: OrderStatus.AWAITING_PAYMENT as OrderStatus,
      paymentStatus: PaymentStatus.PENDING as PaymentStatus,
      items: [
        { price: 1500, quantity: 2 },
        { price: 800, quantity: 1 },
      ],
    };

    function setup(order: typeof base, openAmounts: number[] = []) {
      const tx = {
        order: {
          findMany: jest.fn().mockResolvedValue(openAmounts.map((a) => ({ payAmount: a, totalAmount: a }))),
          update: jest.fn().mockResolvedValue({}),
        },
      };
      const prisma = {
        order: {
          findUniqueOrThrow: jest
            .fn()
            .mockResolvedValueOnce(order)
            .mockResolvedValue({ ...order, items: [], status: order.status, createdAt: new Date() }),
          update: jest.fn().mockResolvedValue({}),
        },
        $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
      };
      const service = new OrderService(prisma as any, storageMock() as any, paymentReviewMock() as any);
      return { service, prisma, tx };
    }

    it('recomputes the total and the pay amount when delivery changes on an unpaid order', async () => {
      const { service, prisma, tx } = setup(base, [3800]);
      await service.patchOrderByAdmin('o9', { deliveryFee: 0 });
      expect(tx.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ id: { not: 'o9' } }) }),
      );
      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o9' },
        data: { deliveryFee: 0, totalAmount: 3800, commissionPercent: 12, commissionAmount: 456, payAmount: 3799 },
      });
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it('ignores a typed total when the order has dishes', async () => {
      const { service, tx } = setup(base);
      await service.patchOrderByAdmin('o9', { totalAmount: 9999, discountAmount: 300 });
      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o9' },
        data: { discountAmount: 300, totalAmount: 4500, commissionPercent: 12, commissionAmount: 420, payAmount: 4500 },
      });
    });

    it('leaves the pay amount alone on a paid order', async () => {
      const paid = { ...base, paymentStatus: PaymentStatus.COMPLETED, status: OrderStatus.COOKING };
      const { service, prisma } = setup(paid);
      await service.patchOrderByAdmin('o9', { deliveryFee: 500 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o9' },
        data: { deliveryFee: 500, totalAmount: 4300, commissionPercent: 12, commissionAmount: 456 },
      });
    });

    it('keeps the rate the order was placed with when its money is edited', async () => {
      const atTen = { ...base, commissionPercent: 10, commissionAmount: 380 };
      const { service, tx } = setup(atTen);
      await service.patchOrderByAdmin('o9', { discountAmount: 300 });
      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o9' },
        data: { discountAmount: 300, totalAmount: 4500, commissionPercent: 10, commissionAmount: 350, payAmount: 4500 },
      });
    });

    it('does not touch money when only the address changes', async () => {
      const { service, prisma } = setup(base);
      await service.patchOrderByAdmin('o9', { deliveryAddress: ' New street 1 ' });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 'o9' },
        data: { deliveryAddress: 'New street 1' },
      });
    });
  });
});
