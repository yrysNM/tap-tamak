import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Prisma,
  Role,
  NotificationType,
} from '@prisma/client';
import type { Express } from 'express';
import { PrismaService } from '../../core/database/prisma.service';
import { StorageService } from '../../core/storage/storage.service';
import { isCookActiveNow } from '../cook/cook-availability.util';
import {
  assertCookWithinReach,
  isDistanceExemptUser,
  resolveDeliveryPoint,
} from './delivery-zone.util';
import { CheckoutOrderDto } from './dto/checkout-order.dto';
import { CheckoutMultipartFormDto } from './dto/checkout-multipart-form.dto';
import { AdminPatchOrderDto } from './dto/admin-patch-order.dto';
import { AdminSetPaymentStatusDto } from './dto/admin-set-payment-status.dto';
import {
  assertAdminOrderTransition,
  assertAdminPaymentTransition,
  isAdminOrderRollback,
  restoreTimestamps,
  rollbackTimestamps,
} from './admin-status-transitions';
import type { PrepareFromCartResponseDto } from './dto/prepare-from-cart-response.dto';
import {
  attachCommissionFields,
  commissionSnapshot,
  computeOrderCommission,
  orderCommissionPercent,
  orderFoodSubtotal,
  DELIVERY_FEE,
  orderTotalFromItems,
  type OrderCommissionBreakdown,
} from '../../common/order-commission.util';
import { paymentDeadlineFor, paymentTimeoutMinutes } from './payment-timeout';
import { createHash } from 'crypto';
import { effectivePayAmount, pickPayAmount } from './payment-review/pay-amount';
import { PaymentReviewService, receiptReviewMinutes } from './payment-review/payment-review.service';

export interface CreateOrderResult {
  orderId: string;
  orderIds: string[];
}

interface CheckoutCookSummary {
  id: string;
  businessName: string;
  rating: number;
  chefFirstName: string;
  chefLastName: string;
}

interface CheckoutCookGroup {
  cookId: string;
  cook: CheckoutCookSummary;
  items: CartForCheckout['items'];
  pricing: CheckoutPricing;
}

const cartForCheckoutInclude = Prisma.validator<Prisma.CartInclude>()({
  items: { include: { dish: true } },
});

type CartForCheckout = Prisma.CartGetPayload<{ include: typeof cartForCheckoutInclude }>;

interface CheckoutPricing {
  itemsTotal: number;
  platformFeePercent: number;
  platformFee: number;
  deliveryFee: number;
  discountAmount: number;
  totalAmount: number;
}

const COOK_HIDDEN_STATUSES: OrderStatus[] = [OrderStatus.AWAITING_PAYMENT];

const PAYMENT_TIMEOUT_REASON = 'Заказ отменён из-за отсутствия оплаты';

/** Unpaid order with no receipt: the only state the payment window applies to. */
const unpaidWithoutReceiptWhere: Prisma.OrderWhereInput = {
  status: OrderStatus.AWAITING_PAYMENT,
  paymentStatus: { not: PaymentStatus.COMPLETED },
  paymentReceiptPath: null,
};

/** Open orders whose pay amounts must stay distinct; older ones are no longer matched against Kaspi history. */
const PAY_AMOUNT_UNIQUE_WINDOW_MS = 24 * 60 * 60_000;

type PaymentInfoSource = {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentReceiptPath: string | null;
  paymentReceiptUploadedAt: Date | null;
  createdAt: Date;
  totalAmount: number;
  payAmount: number | null;
};

/**
 * Adds `paymentDeadlineAt` (when the server cancels the unpaid order, or null when no window runs),
 * `payAmount` (exact amount to transfer) and, while a receipt waits for the operator, `receiptReviewDueAt`.
 */
function withPaymentDeadline<T extends PaymentInfoSource>(
  order: T,
): T & { paymentDeadlineAt: Date | null; payAmount: number; receiptReviewDueAt: Date | null } {
  const unpaid = order.status === OrderStatus.AWAITING_PAYMENT && order.paymentStatus !== PaymentStatus.COMPLETED;
  const runs = unpaid && !order.paymentReceiptPath;
  const reviewDue =
    unpaid && order.paymentReceiptPath && order.paymentReceiptUploadedAt
      ? new Date(order.paymentReceiptUploadedAt.getTime() + receiptReviewMinutes() * 60_000)
      : null;
  return {
    ...order,
    paymentDeadlineAt: runs ? paymentDeadlineFor(order.createdAt) : null,
    payAmount: effectivePayAmount(order),
    receiptReviewDueAt: reviewDue,
  };
}

/** Operator-only receipt checks: the customer does not learn what is checked. */
const RECEIPT_REVIEW_FIELDS = ['receiptHash', 'receiptNumber', 'receiptCheck'] as const;

function toCustomerOrderView<T extends object>(order: T): Omit<T, (typeof RECEIPT_REVIEW_FIELDS)[number]> {
  const copy = { ...order } as Record<string, unknown>;
  for (const key of RECEIPT_REVIEW_FIELDS) {
    delete copy[key];
  }
  return copy as Omit<T, (typeof RECEIPT_REVIEW_FIELDS)[number]>;
}

function assertOrderPaymentCompleted(paymentStatus: PaymentStatus): void {
  if (paymentStatus !== PaymentStatus.COMPLETED) {
    throw new BadRequestException(
      'Order payment must be completed before changing order status or accepting the order',
    );
  }
}

function cookingLifecycleTimestamps(
  currentStatus: OrderStatus,
  nextStatus: OrderStatus,
): { cookingStartedAt?: Date; readyAt?: Date } {
  const data: { cookingStartedAt?: Date; readyAt?: Date } = {};
  const now = new Date();
  if (nextStatus === OrderStatus.COOKING && currentStatus !== OrderStatus.COOKING) {
    data.cookingStartedAt = now;
  }
  if (nextStatus === OrderStatus.READY && currentStatus !== OrderStatus.READY) {
    data.readyAt = now;
  }
  return data;
}

const CHECKOUT_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_CHECKOUT_PHOTO_BYTES = 8 * 1024 * 1024;

const RECEIPT_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};
const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;

const adminOrderInclude = Prisma.validator<Prisma.OrderInclude>()({
  items: { include: { dish: true } },
  user: true,
  cook: { include: { user: { select: { firstName: true, lastName: true, phone: true } } } },
});

type OrderWithAdminInclude = Prisma.OrderGetPayload<{ include: typeof adminOrderInclude }>;

/** What a cook may see of an order: dishes and delivery address, never who the customer is. */
const cookOrderInclude = Prisma.validator<Prisma.OrderInclude>()({
  items: { include: { dish: true } },
});

/** Fields that identify or let the cook reach the customer, or expose their payment documents. */
const CUSTOMER_PRIVATE_ORDER_FIELDS = [
  'user',
  'userId',
  'contactPhone',
  'checkoutPhotoPath',
  'paymentReceiptPath',
  'paymentReceiptUploadedAt',
  'paymentId',
  'payAmount',
  ...RECEIPT_REVIEW_FIELDS,
] as const;

type CookOrderView<T> = Omit<T, (typeof CUSTOMER_PRIVATE_ORDER_FIELDS)[number]>;

/** Strip customer identity/contact data from an order before it is returned to a cook. */
export function toCookOrderView<T extends object>(order: T): CookOrderView<T> {
  const copy = { ...order } as Record<string, unknown>;
  for (const key of CUSTOMER_PRIVATE_ORDER_FIELDS) {
    delete copy[key];
  }
  return copy as CookOrderView<T>;
}

@Injectable()
export class OrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly paymentReview: PaymentReviewService,
  ) {}

  /** Pay amounts already used by open orders, so a new order gets a distinct one. */
  private async takenPayAmounts(tx: Prisma.TransactionClient, excludeOrderId?: string): Promise<Set<number>> {
    const open = await tx.order.findMany({
      where: {
        status: OrderStatus.AWAITING_PAYMENT,
        paymentStatus: { not: PaymentStatus.COMPLETED },
        createdAt: { gt: new Date(Date.now() - PAY_AMOUNT_UNIQUE_WINDOW_MS) },
        ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}),
      },
      select: { payAmount: true, totalAmount: true },
    });
    return new Set(open.map(effectivePayAmount));
  }

  private extForCheckoutImageMime(mime: string): string {
    switch (mime) {
      case 'image/jpeg':
        return '.jpg';
      case 'image/png':
        return '.png';
      case 'image/webp':
        return '.webp';
      default:
        return '';
    }
  }

  private assertValidCheckoutPhoto(file: Express.Multer.File | undefined): asserts file is Express.Multer.File {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Photo is required (multipart field name: photo)');
    }
    if (!CHECKOUT_IMAGE_MIMES.has(file.mimetype)) {
      throw new BadRequestException(`Photo must be JPEG, PNG, or WebP (got ${file.mimetype})`);
    }
    if (!this.extForCheckoutImageMime(file.mimetype)) {
      throw new BadRequestException('Unsupported image type');
    }
    if (file.size > MAX_CHECKOUT_PHOTO_BYTES) {
      throw new BadRequestException('Photo must be at most 8MB');
    }
  }

  private multipartFormToCheckoutDto(form: CheckoutMultipartFormDto): CheckoutOrderDto {
    return {
      addressLine: form.addressLine,
      city: form.city,
      entrance: form.entrance,
      intercom: form.intercom,
      floor: form.floor,
      apartment: form.apartment,
      contactPhone: form.contactPhone,
      saveAddress: form.saveAddress ?? false,
      savedAddressLabel: form.savedAddressLabel,
      discountAmount: form.discountAmount ?? 0,
      deliveryLatitude: form.deliveryLatitude,
      deliveryLongitude: form.deliveryLongitude,
    };
  }

  private computePricingForItems(
    items: CartForCheckout['items'],
    _discountAmountInput: number,
  ): CheckoutPricing {
    const itemsTotal = items.reduce((sum, item) => sum + item.quantity * item.dish.price, 0);
    const { platformFeePercent, platformFee } = computeOrderCommission(itemsTotal);
    const deliveryFee = DELIVERY_FEE;
    const discountAmount = 0;
    const totalAmount = itemsTotal + deliveryFee;
    return {
      itemsTotal,
      platformFeePercent,
      platformFee,
      deliveryFee,
      discountAmount,
      totalAmount,
    };
  }

  private sumCheckoutPricing(groups: CheckoutCookGroup[]): CheckoutPricing {
    const itemsTotal = groups.reduce((sum, g) => sum + g.pricing.itemsTotal, 0);
    const platformFee = groups.reduce((sum, g) => sum + g.pricing.platformFee, 0);
    const deliveryFee = groups.reduce((sum, g) => sum + g.pricing.deliveryFee, 0);
    const discountAmount = groups.reduce((sum, g) => sum + g.pricing.discountAmount, 0);
    const totalAmount = groups.reduce((sum, g) => sum + g.pricing.totalAmount, 0);
    const platformFeePercent = groups[0]?.pricing.platformFeePercent ?? 0;
    return {
      itemsTotal,
      platformFeePercent,
      platformFee,
      deliveryFee,
      discountAmount,
      totalAmount,
    };
  }

  private groupCartItemsByCook(cart: CartForCheckout): Map<string, CartForCheckout['items']> {
    const byCook = new Map<string, CartForCheckout['items']>();
    for (const item of cart.items) {
      const cookId = item.dish.cookId;
      const list = byCook.get(cookId);
      if (list) {
        list.push(item);
      } else {
        byCook.set(cookId, [item]);
      }
    }
    return byCook;
  }

  private async persistCheckoutAddress(
    tx: Prisma.TransactionClient,
    userId: string,
    checkout: CheckoutOrderDto,
  ): Promise<void> {
    if (checkout.saveAddress === true && checkout.city && checkout.savedAddressLabel) {
      await tx.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });
      await tx.address.create({
        data: {
          userId,
          label: checkout.savedAddressLabel.trim(),
          street: checkout.addressLine.trim(),
          city: checkout.city.trim(),
          entrance: checkout.entrance?.trim() || null,
          intercom: checkout.intercom?.trim() || null,
          floor: checkout.floor?.trim() || null,
          apartment: checkout.apartment?.trim() || null,
          contactPhone: checkout.contactPhone.trim(),
          isDefault: true,
        },
      });
    }
  }

  private computePricing(cart: CartForCheckout, _discountAmountInput: number): CheckoutPricing {
    return this.computePricingForItems(cart.items, _discountAmountInput);
  }

  private async resolveCheckoutGroups(userId: string, dto: CheckoutOrderDto) {
    const cart = await this.prisma.cart.findUnique({
      where: { userId },
      include: cartForCheckoutInclude,
    });

    if (!cart || cart.items.length === 0) {
      throw new BadRequestException('Cart is empty');
    }

    const dishes = cart.items.map((item) => item.dish);
    if (dishes.some((d) => !d.isAvailable)) {
      throw new BadRequestException('Some dishes are not available');
    }

    // Delivery districts + cook distance (see delivery-zone.util.ts).
    const deliveryPoint = resolveDeliveryPoint(dto);
    const distanceExempt = isDistanceExemptUser(userId);

    const byCook = this.groupCartItemsByCook(cart);
    const groups: CheckoutCookGroup[] = [];

    for (const [cookId, items] of byCook) {
      const cook = await this.prisma.cook.findUnique({
        where: { id: cookId },
        select: {
          id: true,
          userId: true,
          businessName: true,
          rating: true,
          verificationStatus: true,
          isAvailable: true,
          workStartAt: true,
          workEndAt: true,
          latitude: true,
          longitude: true,
          user: { select: { firstName: true, lastName: true } },
        },
      });
      if (!cook) {
        throw new NotFoundException('Cook not found');
      }
      if (cook.userId === userId) {
        throw new BadRequestException('You cannot order from your own kitchen');
      }
      if (!isCookActiveNow(cook)) {
        throw new BadRequestException(
          `Cook "${cook.businessName}" is not active at this time`,
        );
      }
      if (!distanceExempt) assertCookWithinReach(cook, deliveryPoint);

      groups.push({
        cookId,
        cook: {
          id: cook.id,
          businessName: cook.businessName,
          rating: cook.rating,
          chefFirstName: cook.user.firstName,
          chefLastName: cook.user.lastName,
        },
        items,
        pricing: this.computePricingForItems(items, dto.discountAmount ?? 0),
      });
    }

    return {
      cart,
      groups,
      dto,
      pricing: this.sumCheckoutPricing(groups),
    };
  }

  async prepareFromCart(userId: string, dto: CheckoutOrderDto): Promise<PrepareFromCartResponseDto> {
    const ctx = await this.resolveCheckoutGroups(userId, dto);
    const { cart, groups, dto: checkout, pricing } = ctx;

    return {
      basketId: cart.id,
      cook: groups.length === 1 ? groups[0].cook : null,
      groups: groups.map((group) => ({
        cook: group.cook,
        items: group.items.map((item) => ({
          dishId: item.dishId,
          name: item.dish.name,
          quantity: item.quantity,
          unitPrice: item.dish.price,
          lineSubtotal: item.quantity * item.dish.price,
        })),
        itemsTotal: group.pricing.itemsTotal,
        totalAmount: group.pricing.totalAmount,
      })),
      delivery: {
        addressLine: checkout.addressLine,
        city: checkout.city,
        entrance: checkout.entrance,
        intercom: checkout.intercom,
        floor: checkout.floor,
        apartment: checkout.apartment,
        contactPhone: checkout.contactPhone,
        courierComment: checkout.courierComment,
        saveAddress: checkout.saveAddress ?? false,
      },
      items: groups.flatMap((group) =>
        group.items.map((item) => ({
          dishId: item.dishId,
          name: item.dish.name,
          quantity: item.quantity,
          unitPrice: item.dish.price,
          lineSubtotal: item.quantity * item.dish.price,
        })),
      ),
      itemsTotal: pricing.itemsTotal,
      platformFeePercent: pricing.platformFeePercent,
      platformFee: pricing.platformFee,
      deliveryFee: pricing.deliveryFee,
      discountAmount: pricing.discountAmount,
      totalAmount: pricing.totalAmount,
    };
  }

  async createFromCart(userId: string, dto: CheckoutOrderDto): Promise<CreateOrderResult> {
    const ctx = await this.resolveCheckoutGroups(userId, dto);
    const { cart, groups } = ctx;
    const checkout = dto;

    const orderIds = await this.prisma.$transaction(async (tx) => {
      const createdIds: string[] = [];
      const baseOrderNumber = Date.now();
      const takenAmounts = await this.takenPayAmounts(tx);

      for (let index = 0; index < groups.length; index += 1) {
        const group = groups[index];
        const payAmount = pickPayAmount(group.pricing.totalAmount, takenAmounts);
        takenAmounts.add(payAmount);
        const createdOrder = await tx.order.create({
          data: {
            orderNumber: `ORD-${baseOrderNumber}-${index + 1}`,
            userId,
            cookId: group.cookId,
            basketId: cart.id,
            status: OrderStatus.AWAITING_PAYMENT,
            totalAmount: group.pricing.totalAmount,
            payAmount,
            deliveryFee: group.pricing.deliveryFee,
            discountAmount: group.pricing.discountAmount,
            commissionPercent: group.pricing.platformFeePercent,
            commissionAmount: group.pricing.platformFee,
            deliveryAddress: checkout.addressLine.trim(),
            deliveryLatitude: checkout.deliveryLatitude ?? null,
            deliveryLongitude: checkout.deliveryLongitude ?? null,
            entrance: checkout.entrance?.trim() || null,
            intercom: checkout.intercom?.trim() || null,
            floor: checkout.floor?.trim() || null,
            apartment: checkout.apartment?.trim() || null,
            courierComment: checkout.courierComment?.trim() || null,
            contactPhone: checkout.contactPhone.trim(),
            paymentStatus: PaymentStatus.PENDING,
          },
        });

        await tx.orderItem.createMany({
          data: group.items.map((item) => ({
            orderId: createdOrder.id,
            dishId: item.dishId,
            quantity: item.quantity,
            price: item.dish.price,
            name: item.dish.name,
          })),
        });

        createdIds.push(createdOrder.id);
      }

      await this.persistCheckoutAddress(tx, userId, checkout);

      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.delete({ where: { id: cart.id } });

      return createdIds;
    });

    return { orderId: orderIds[0], orderIds };
  }

  async createFromCartMultipart(
    userId: string,
    form: CheckoutMultipartFormDto,
    photo: Express.Multer.File | undefined,
  ): Promise<CreateOrderResult> {
    this.assertValidCheckoutPhoto(photo);
    const checkout = this.multipartFormToCheckoutDto(form);
    const ctx = await this.resolveCheckoutGroups(userId, checkout);
    const { cart, groups } = ctx;

    const ext = this.extForCheckoutImageMime(photo.mimetype);
    const checkoutPhotoPath = await this.storage.saveOrderCheckoutPhoto(userId, photo.buffer, ext);

    const orderIds = await this.prisma.$transaction(async (tx) => {
      const createdIds: string[] = [];
      const baseOrderNumber = Date.now();
      const takenAmounts = await this.takenPayAmounts(tx);

      for (let index = 0; index < groups.length; index += 1) {
        const group = groups[index];
        const payAmount = pickPayAmount(group.pricing.totalAmount, takenAmounts);
        takenAmounts.add(payAmount);
        const createdOrder = await tx.order.create({
          data: {
            orderNumber: `ORD-${baseOrderNumber}-${index + 1}`,
            userId,
            cookId: group.cookId,
            basketId: cart.id,
            status: OrderStatus.AWAITING_PAYMENT,
            totalAmount: group.pricing.totalAmount,
            payAmount,
            deliveryFee: group.pricing.deliveryFee,
            discountAmount: group.pricing.discountAmount,
            commissionPercent: group.pricing.platformFeePercent,
            commissionAmount: group.pricing.platformFee,
            deliveryAddress: checkout.addressLine.trim(),
            deliveryLatitude: checkout.deliveryLatitude ?? null,
            deliveryLongitude: checkout.deliveryLongitude ?? null,
            entrance: checkout.entrance?.trim() || null,
            intercom: checkout.intercom?.trim() || null,
            floor: checkout.floor?.trim() || null,
            apartment: checkout.apartment?.trim() || null,
            courierComment: null,
            contactPhone: checkout.contactPhone.trim(),
            checkoutPhotoPath: index === 0 ? checkoutPhotoPath : null,
            paymentStatus: PaymentStatus.PENDING,
          },
        });

        await tx.orderItem.createMany({
          data: group.items.map((item) => ({
            orderId: createdOrder.id,
            dishId: item.dishId,
            quantity: item.quantity,
            price: item.dish.price,
            name: item.dish.name,
          })),
        });

        createdIds.push(createdOrder.id);
      }

      await this.persistCheckoutAddress(tx, userId, checkout);

      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.delete({ where: { id: cart.id } });

      return createdIds;
    });

    return { orderId: orderIds[0], orderIds };
  }

  async acceptCookOrder(
    orderId: string,
    cookId: string,
    preparationTimeMinutes: number,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.cookId !== cookId) {
      throw new ForbiddenException();
    }
    if (order.status !== OrderStatus.AWAITING_COOK_ACCEPTANCE) {
      throw new BadRequestException('Order is not awaiting cook acceptance');
    }
    assertOrderPaymentCompleted(order.paymentStatus);

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.COOKING,
          preparationTimeMinutes,
          cookingStartedAt: new Date(),
        } as Prisma.OrderUpdateInput,
      });
      await tx.notification.create({
        data: {
          userId: order.userId,
          type: NotificationType.ORDER_UPDATE,
          title: 'Повар принял заказ',
          body: `Готовим заказ. Ориентировочное время: ${preparationTimeMinutes} мин.`,
          data: { orderId, preparationTimeMinutes },
        },
      });
    });

    const full = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: cookOrderInclude,
    });
    return { preparationTimeMinutes, order: toCookOrderView(full) };
  }

  async rejectCookOrder(orderId: string, cookId: string, reason: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.cookId !== cookId) {
      throw new ForbiddenException();
    }
    if (order.status !== OrderStatus.AWAITING_COOK_ACCEPTANCE) {
      throw new BadRequestException('Order is not awaiting cook acceptance');
    }

    const trimmed = reason.trim();

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.CANCELLED,
          rejectionReason: trimmed,
        },
      });
      await tx.notification.create({
        data: {
          userId: order.userId,
          type: NotificationType.ORDER_UPDATE,
          title: 'Заказ отклонён поваром',
          body: trimmed,
          data: { orderId },
        },
      });
    });

    const rejected = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: cookOrderInclude,
    });
    return toCookOrderView(rejected);
  }

  async acceptDeliveredOrder(orderId: string, userId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { cook: { select: { userId: true } } },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.userId !== userId) {
      throw new ForbiddenException();
    }
    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('Order is not awaiting delivery confirmation');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: { status: OrderStatus.CONFIRMED },
      });
      await tx.notification.create({
        data: {
          userId: order.cook.userId,
          type: NotificationType.ORDER_UPDATE,
          title: 'Заказ подтверждён',
          body: 'Клиент подтвердил получение заказа.',
          data: { orderId },
        },
      });
    });

    return toCustomerOrderView(
      await this.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: { include: { dish: true } }, cook: true },
      }),
    );
  }

  async rejectDeliveredOrder(orderId: string, userId: string, reason: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { cook: { select: { userId: true } } },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.userId !== userId) {
      throw new ForbiddenException();
    }
    if (order.status !== OrderStatus.DELIVERED) {
      throw new BadRequestException('Order is not awaiting delivery confirmation');
    }

    const trimmed = reason.trim();

    await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.CANCELLED,
          rejectionReason: trimmed,
        },
      });
      await tx.notification.create({
        data: {
          userId: order.cook.userId,
          type: NotificationType.ORDER_UPDATE,
          title: 'Клиент отклонил заказ',
          body: trimmed,
          data: { orderId },
        },
      });
    });

    return toCustomerOrderView(
      await this.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { items: { include: { dish: true } }, cook: true },
      }),
    );
  }

  async listPendingCookAcceptance(cookId: string, page = 1, limit = 20) {
    const where: Prisma.OrderWhereInput = {
      cookId,
      status: OrderStatus.AWAITING_COOK_ACCEPTANCE,
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: cookOrderInclude,
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: items.map((o) => toCookOrderView(attachCommissionFields(o))),
      meta: {
        total,
        page,
        limit,
      },
    };
  }

  async listForUser(userId: string, page = 1, limit = 20, status?: OrderStatus) {
    const where: Prisma.OrderWhereInput = { userId };
    if (status) {
      where.status = status;
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { items: { include: { dish: true } }, cook: true },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: items.map((o) => toCustomerOrderView(withPaymentDeadline(attachCommissionFields(o)))),
      meta: {
        total,
        page,
        limit,
      },
    };
  }

  private cookOrdersWhere(
    cookId: string,
    status?: OrderStatus,
  ): Prisma.OrderWhereInput {
    const base: Prisma.OrderWhereInput = {
      cookId,
      AND: [{ status: { notIn: COOK_HIDDEN_STATUSES } }],
    };
    if (status) {
      base.AND = [...(base.AND as Prisma.OrderWhereInput[]), { status }];
    }
    return base;
  }

  async listForCook(cookId: string, page = 1, limit = 20, status?: OrderStatus) {
    const where = this.cookOrdersWhere(cookId, status);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: cookOrderInclude,
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: items.map((o) => toCookOrderView(attachCommissionFields(o))),
      meta: {
        total,
        page,
        limit,
      },
    };
  }

  async listForAdmin(page = 1, limit = 20, status?: OrderStatus, listAll?: boolean) {
    const where: Prisma.OrderWhereInput = {};
    if (!listAll) {
      where.status = status ?? OrderStatus.AWAITING_PAYMENT;
    } else if (status) {
      where.status = status;
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          items: { include: { dish: true } },
          user: true,
          cook: { include: { user: { select: { firstName: true, lastName: true, phone: true } } } },
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: items.map((o) => withPaymentDeadline(attachCommissionFields(o))),
      meta: {
        total,
        page,
        limit,
      },
    };
  }

  /** True when the cook placed this order as a customer, in someone else's kitchen. */
  private isCookOwnPurchase(
    order: { userId: string; cookId: string },
    userId: string,
    cookId?: string,
  ): boolean {
    return order.userId === userId && order.cookId !== cookId;
  }

  async getOrderById(orderId: string, userId: string, role: Role, cookId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { include: { dish: true } }, user: true, cook: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (role === Role.USER && order.userId !== userId) {
      throw new ForbiddenException();
    }

    // A cook may also order from other cooks; those orders follow customer rules.
    if (role === Role.COOK && !this.isCookOwnPurchase(order, userId, cookId)) {
      if (!cookId || order.cookId !== cookId) {
        throw new ForbiddenException();
      }
      if (COOK_HIDDEN_STATUSES.includes(order.status)) {
        throw new ForbiddenException();
      }
      return toCookOrderView(attachCommissionFields(order));
    }

    const view = withPaymentDeadline(attachCommissionFields(order));
    const asCustomer = role === Role.USER || order.userId === userId;
    return asCustomer ? toCustomerOrderView(view) : view;
  }

  async getOrderByIdForAdmin(orderId: string): Promise<OrderWithAdminInclude & OrderCommissionBreakdown> {
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: adminOrderInclude,
    });
    return withPaymentDeadline(attachCommissionFields(order));
  }

  /** Counts of receipts waiting for the operator, for the CRM badge. */
  paymentReviewSummary() {
    return this.paymentReview.summary();
  }

  async patchOrderByAdmin(orderId: string, dto: AdminPatchOrderDto): Promise<OrderWithAdminInclude> {
    const current = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { select: { price: true, quantity: true } } },
    });

    const data: Prisma.OrderUpdateInput = {};
    if (dto.deliveryAddress !== undefined) {
      data.deliveryAddress = dto.deliveryAddress.trim();
    }
    if (dto.entrance !== undefined) {
      data.entrance = dto.entrance?.trim() || null;
    }
    if (dto.intercom !== undefined) {
      data.intercom = dto.intercom?.trim() || null;
    }
    if (dto.floor !== undefined) {
      data.floor = dto.floor?.trim() || null;
    }
    if (dto.apartment !== undefined) {
      data.apartment = dto.apartment?.trim() || null;
    }
    if (dto.contactPhone !== undefined) {
      data.contactPhone = dto.contactPhone.trim();
    }
    if (dto.checkoutPhotoPath !== undefined) {
      const v = dto.checkoutPhotoPath.trim();
      data.checkoutPhotoPath = v.length === 0 ? null : v;
    }
    if (dto.rejectionReason !== undefined) {
      data.rejectionReason = dto.rejectionReason?.trim() || null;
    }
    if (dto.discountAmount !== undefined) {
      data.discountAmount = dto.discountAmount;
    }
    if (dto.deliveryFee !== undefined) {
      data.deliveryFee = dto.deliveryFee;
    }
    const moneyTouched =
      dto.discountAmount !== undefined || dto.deliveryFee !== undefined || dto.totalAmount !== undefined;
    let nextTotal = current.totalAmount;
    if (moneyTouched) {
      // The total always follows the dishes: dishes + delivery − discount. A typed total is only used
      // for an order without dish lines (nothing to compute it from).
      nextTotal =
        current.items.length > 0
          ? orderTotalFromItems(
              current.items,
              dto.deliveryFee ?? current.deliveryFee,
              dto.discountAmount ?? current.discountAmount,
            )
          : (dto.totalAmount ?? current.totalAmount);
      data.totalAmount = nextTotal;
      // Keep the commission in step with the food subtotal, at the rate the order was placed with.
      Object.assign(
        data,
        commissionSnapshot(
          orderFoodSubtotal({ totalAmount: nextTotal, deliveryFee: dto.deliveryFee ?? current.deliveryFee }),
          orderCommissionPercent(current),
        ),
      );
    }
    if (dto.preparationTimeMinutes !== undefined) {
      data.preparationTimeMinutes = dto.preparationTimeMinutes;
    }

    if (Object.keys(data).length === 0) {
      return this.getOrderByIdForAdmin(orderId);
    }

    const unpaid = current.paymentStatus !== PaymentStatus.COMPLETED;
    if (nextTotal !== current.totalAmount && unpaid) {
      // Keep the amount the customer is asked to transfer in step with the new total.
      await this.prisma.$transaction(async (tx) => {
        const taken = await this.takenPayAmounts(tx, orderId);
        await tx.order.update({
          where: { id: orderId },
          data: { ...data, payAmount: pickPayAmount(nextTotal, taken) },
        });
      });
      return this.getOrderByIdForAdmin(orderId);
    }

    await this.prisma.order.update({
      where: { id: orderId },
      data,
    });
    return this.getOrderByIdForAdmin(orderId);
  }

  async setOrderStatusByAdmin(orderId: string, status: OrderStatus): Promise<OrderWithAdminInclude> {
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    assertOrderPaymentCompleted(order.paymentStatus);
    assertAdminOrderTransition(order.status, status);
    const data: Prisma.OrderUpdateInput = { status };
    if (order.status === OrderStatus.CANCELLED) {
      // Restoring a cancel made by mistake: drop its reason, line the step times up with the target.
      data.rejectionReason = null;
      Object.assign(data, restoreTimestamps(status, order));
    } else if (isAdminOrderRollback(order.status, status)) {
      // Going back: forget the times of the steps that are being undone.
      Object.assign(data, rollbackTimestamps(status));
    } else {
      Object.assign(data, cookingLifecycleTimestamps(order.status, status));
    }
    await this.prisma.order.update({ where: { id: orderId }, data });
    return this.getOrderByIdForAdmin(orderId);
  }

  async setOrderPaymentStatusByAdmin(
    orderId: string,
    dto: AdminSetPaymentStatusDto,
  ): Promise<OrderWithAdminInclude> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (
      dto.paymentStatus === PaymentStatus.COMPLETED &&
      order.paymentStatus === PaymentStatus.COMPLETED
    ) {
      return this.getOrderByIdForAdmin(orderId);
    }
    if (dto.paymentStatus !== order.paymentStatus) {
      assertAdminPaymentTransition(order.paymentStatus, dto.paymentStatus, order.status);
    }

    const data: Prisma.OrderUpdateInput = {
      paymentStatus: dto.paymentStatus,
    };
    if ('paymentProvider' in dto) {
      data.paymentProvider = dto.paymentProvider ?? null;
    }
    if (dto.paymentId !== undefined) {
      data.paymentId = dto.paymentId;
    }
    if (dto.paymentStatus === PaymentStatus.COMPLETED && order.status === OrderStatus.AWAITING_PAYMENT) {
      data.status = OrderStatus.AWAITING_COOK_ACCEPTANCE;
    }
    // A payment confirmed by mistake is taken back: the order waits for payment again
    // (the usual payment window starts over from now, see cancelExpiredUnpaidOrders).
    if (
      order.paymentStatus === PaymentStatus.COMPLETED &&
      dto.paymentStatus !== PaymentStatus.COMPLETED &&
      dto.paymentStatus !== PaymentStatus.REFUNDED &&
      (order.status === OrderStatus.AWAITING_COOK_ACCEPTANCE || order.status === OrderStatus.PENDING)
    ) {
      data.status = OrderStatus.AWAITING_PAYMENT;
    }

    await this.prisma.order.update({
      where: { id: orderId },
      data,
    });
    return this.getOrderByIdForAdmin(orderId);
  }

  /** Admin cancel works from any status, even after delivery, but always needs a reason. */
  async cancelOrderByAdmin(orderId: string, rejectionReason: string): Promise<OrderWithAdminInclude> {
    const reason = rejectionReason?.trim();
    if (!reason) {
      throw new BadRequestException('Укажите причину отмены.');
    }
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Заказ уже отменён.');
    }
    return this.prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.CANCELLED,
        rejectionReason: reason,
      },
      include: adminOrderInclude,
    });
  }

  async updateStatus(orderId: string, cookId: string, nextStatus: OrderStatus) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.cookId !== cookId) {
      throw new ForbiddenException();
    }

    if (COOK_HIDDEN_STATUSES.includes(order.status)) {
      throw new BadRequestException('Order is not in the kitchen queue yet');
    }

    if (order.status === OrderStatus.AWAITING_COOK_ACCEPTANCE) {
      throw new BadRequestException('Use accept or reject endpoints for this order');
    }

    const validNextStatuses: Record<OrderStatus, OrderStatus[]> = {
      [OrderStatus.AWAITING_COOK_ACCEPTANCE]: [],
      [OrderStatus.AWAITING_PAYMENT]: [],
      [OrderStatus.PENDING]: [OrderStatus.CONFIRMED],
      // CONFIRMED is final: the customer confirmed receipt of a delivered order.
      [OrderStatus.CONFIRMED]: [],
      [OrderStatus.COOKING]: [OrderStatus.READY],
      [OrderStatus.READY]: [OrderStatus.ON_THE_WAY],
      [OrderStatus.ON_THE_WAY]: [OrderStatus.DELIVERED],
      [OrderStatus.DELIVERED]: [],
      [OrderStatus.CANCELLED]: [],
    };

    if (!validNextStatuses[order.status].includes(nextStatus)) {
      throw new BadRequestException('Invalid status transition');
    }

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        status: nextStatus,
        ...cookingLifecycleTimestamps(order.status, nextStatus),
      },
    });

    return toCookOrderView(updated);
  }

  async uploadPaymentReceipt(
    orderId: string,
    userId: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Receipt file is required (multipart field name: receipt)');
    }
    const ext = RECEIPT_MIME_EXT[file.mimetype];
    if (!ext) {
      throw new BadRequestException(`Receipt must be JPEG, PNG, WebP, or PDF (got ${file.mimetype})`);
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      throw new BadRequestException('Receipt must be at most 8MB');
    }

    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.userId !== userId) {
      throw new ForbiddenException();
    }
    if (order.status !== OrderStatus.AWAITING_PAYMENT || order.paymentStatus === PaymentStatus.COMPLETED) {
      throw new BadRequestException('Receipt can only be attached while the order is awaiting payment');
    }

    const paymentReceiptPath = await this.storage.saveOrderPaymentReceipt(
      userId,
      orderId,
      file.buffer,
      ext,
    );

    const receiptHash = createHash('sha256').update(file.buffer).digest('hex');

    // Conditional so a receipt never lands on an order the payment sweep or CRM just changed.
    // A new upload restarts the review: earlier check results and reminder belong to the old file.
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, status: OrderStatus.AWAITING_PAYMENT, paymentStatus: { not: PaymentStatus.COMPLETED } },
      data: {
        paymentReceiptPath,
        paymentReceiptUploadedAt: new Date(),
        receiptHash,
        receiptNumber: null,
        receiptCheck: Prisma.DbNull,
      },
    });
    if (count === 0) {
      throw new BadRequestException('Receipt can only be attached while the order is awaiting payment');
    }

    this.paymentReview.analyzeInBackground(orderId, receiptHash, file.buffer, file.mimetype);

    const updated = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { include: { dish: true } }, cook: true },
    });
    return toCustomerOrderView(withPaymentDeadline(attachCommissionFields(updated)));
  }

  async cancel(
    orderId: string,
    userId: string,
    role: Role,
    cookId?: string,
    reason?: string,
  ) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Admins and cooks may also order as customers; they cancel their own orders by customer rules.
    const asCustomer =
      role === Role.USER ||
      (role === Role.ADMIN && order.userId === userId) ||
      (role === Role.COOK && this.isCookOwnPurchase(order, userId, cookId));

    if (asCustomer) {
      if (order.userId !== userId) {
        throw new ForbiddenException();
      }
      const cancellableUserStatuses: OrderStatus[] = [
        OrderStatus.AWAITING_COOK_ACCEPTANCE,
        OrderStatus.AWAITING_PAYMENT,
        OrderStatus.PENDING,
      ];
      if (!cancellableUserStatuses.includes(order.status)) {
        throw new BadRequestException('Cannot cancel after preparation has started');
      }
      if (order.status === OrderStatus.AWAITING_PAYMENT && order.paymentReceiptPath) {
        throw new BadRequestException(
          'Payment receipt is under review; contact support to cancel this order',
        );
      }
    }

    if (role === Role.COOK && !asCustomer) {
      if (!cookId || order.cookId !== cookId) {
        throw new ForbiddenException();
      }
      if (order.status === OrderStatus.AWAITING_COOK_ACCEPTANCE) {
        throw new BadRequestException('Decline this order using the reject endpoint with a reason');
      }
      if (COOK_HIDDEN_STATUSES.includes(order.status)) {
        throw new BadRequestException('Order is not visible to the cook yet');
      }
      if (order.status === OrderStatus.DELIVERED) {
        throw new BadRequestException('Cannot cancel delivered order');
      }
      if (order.status === OrderStatus.CONFIRMED || order.status === OrderStatus.CANCELLED) {
        throw new BadRequestException('Order is already finished');
      }
    }

    if (role === Role.ADMIN && !asCustomer) {
      throw new ForbiddenException();
    }

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.CANCELLED,
        rejectionReason: reason?.trim() || null,
      },
    });

    if (asCustomer) return toCustomerOrderView(updated);
    return role === Role.COOK ? toCookOrderView(updated) : updated;
  }

  /**
   * Cancels orders still unpaid, with no receipt, after the payment window (PAYMENT_TIMEOUT_MINUTES).
   * Each cancel re-checks the state, so a receipt upload or CRM payment that lands first wins.
   */
  async cancelExpiredUnpaidOrders(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - paymentTimeoutMinutes() * 60_000);
    const expired = await this.prisma.order.findMany({
      // updatedAt: an order sent back to "awaiting payment" from the CRM gets a fresh window.
      where: { ...unpaidWithoutReceiptWhere, createdAt: { lt: cutoff }, updatedAt: { lt: cutoff } },
      select: { id: true, userId: true },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });

    let cancelled = 0;
    for (const order of expired) {
      const done = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.order.updateMany({
          where: { id: order.id, ...unpaidWithoutReceiptWhere },
          data: { status: OrderStatus.CANCELLED, rejectionReason: PAYMENT_TIMEOUT_REASON },
        });
        if (count === 0) return false;
        await tx.notification.create({
          data: {
            userId: order.userId,
            type: NotificationType.ORDER_UPDATE,
            title: 'Заказ отменён',
            body: PAYMENT_TIMEOUT_REASON,
            data: { orderId: order.id },
          },
        });
        return true;
      });
      if (done) cancelled += 1;
    }
    return cancelled;
  }

  async markOrderPaidByAdmin(orderId: string): Promise<OrderWithAdminInclude> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.paymentStatus === PaymentStatus.COMPLETED) {
      return this.getOrderByIdForAdmin(orderId);
    }

    const payable =
      order.status === OrderStatus.AWAITING_PAYMENT &&
      (order.paymentStatus === PaymentStatus.PENDING ||
        order.paymentStatus === PaymentStatus.PROCESSING);

    if (!payable) {
      throw new BadRequestException('Order is not awaiting payment confirmation');
    }

    return this.setOrderPaymentStatusByAdmin(orderId, {
      paymentStatus: PaymentStatus.COMPLETED,
      paymentProvider: null,
    });
  }
}
