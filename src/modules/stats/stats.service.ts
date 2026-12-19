import { Injectable, NotFoundException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  Role,
  VerificationStatus,
} from '@prisma/client';
import { PrismaService } from '../../core/database/prisma.service';
import { isCookActiveNow } from '../cook/cook-availability.util';
import { utcTodayDateOnly } from '../menus/menu-date.util';
import { COMMISSION_PERCENT, commissionFromAggregate, orderCommission } from '../../common/order-commission.util';

const COOK_PENDING_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_COOK_ACCEPTANCE,
  OrderStatus.COOKING,
  OrderStatus.READY,
  OrderStatus.ON_THE_WAY,
];

@Injectable()
export class StatsService {
  constructor(private readonly prisma: PrismaService) {}

  private utcDayBounds(): { start: Date; end: Date } {
    const start = utcTodayDateOnly();
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
  }

  async getCookStats(userId: string) {
    const cook = await this.prisma.cook.findUnique({
      where: { userId },
      select: {
        id: true,
        rating: true,
        totalReviews: true,
        isAvailable: true,
        workStartAt: true,
        workEndAt: true,
        verificationStatus: true,
      },
    });
    if (!cook) {
      throw new NotFoundException('Cook profile not found');
    }

    const { start, end } = this.utcDayBounds();
    const paidWhere = { cookId: cook.id, paymentStatus: PaymentStatus.COMPLETED };

    const [
      ordersToday,
      pendingOrders,
      revenueTodayAgg,
      revenueTotalAgg,
      completedOrdersToday,
      countDishes,
      menuToday,
    ] = await Promise.all([
      this.prisma.order.count({
        where: { cookId: cook.id, createdAt: { gte: start, lt: end } },
      }),
      this.prisma.order.count({
        where: { cookId: cook.id, status: { in: COOK_PENDING_STATUSES } },
      }),
      this.prisma.order.aggregate({
        where: { ...paidWhere, createdAt: { gte: start, lt: end } },
        _sum: { totalAmount: true, deliveryFee: true, commissionAmount: true },
      }),
      this.prisma.order.aggregate({
        where: paidWhere,
        _sum: { totalAmount: true, deliveryFee: true, commissionAmount: true },
      }),
      this.prisma.order.count({
        where: {
          cookId: cook.id,
          paymentStatus: PaymentStatus.COMPLETED,
          status: { in: [OrderStatus.DELIVERED, OrderStatus.CONFIRMED] },
          createdAt: { gte: start, lt: end },
        },
      }),
      this.prisma.dish.count({ where: { cookId: cook.id } }),
      this.prisma.menu.findUnique({
        where: { cookId_date: { cookId: cook.id, date: start } },
        select: { _count: { select: { dishes: true } } },
      }),
    ]);

    const revenueToday = revenueTodayAgg._sum.totalAmount ?? 0;
    const revenueTotal = revenueTotalAgg._sum.totalAmount ?? 0;
    const todayCommission = commissionFromAggregate(revenueTodayAgg._sum);
    const totalCommission = commissionFromAggregate(revenueTotalAgg._sum);

    return {
      rating: cook.rating,
      totalReviews: cook.totalReviews,
      countDishes,
      menuDishesToday: menuToday?._count.dishes ?? 0,
      ordersToday,
      pendingOrders,
      revenueToday,
      revenueTotal,
      /** Rate applied to new orders; past orders keep the rate stored on them. */
      commissionPercent: COMMISSION_PERCENT,
      commissionToday: todayCommission.commission,
      commissionTotal: totalCommission.commission,
      netPayoutToday: todayCommission.cookPayout,
      netPayoutTotal: totalCommission.cookPayout,
      completedOrdersToday,
      isActiveNow: isCookActiveNow(cook),
    };
  }

  async getPlatformStats() {
    const { start, end } = this.utcDayBounds();
    const paidWhere = { paymentStatus: PaymentStatus.COMPLETED };

    const [
      totalUsers,
      totalCooks,
      approvedCooks,
      pendingVerifications,
      totalOrders,
      ordersToday,
      awaitingPaymentOrders,
      revenueTotalAgg,
      revenueTodayAgg,
      recentOrders,
    ] = await Promise.all([
      this.prisma.user.count({ where: { role: Role.USER } }),
      this.prisma.cook.count(),
      this.prisma.cook.count({
        where: { verificationStatus: VerificationStatus.APPROVED },
      }),
      this.prisma.cook.count({
        where: { verificationStatus: VerificationStatus.UNDER_REVIEW },
      }),
      this.prisma.order.count(),
      this.prisma.order.count({
        where: { createdAt: { gte: start, lt: end } },
      }),
      this.prisma.order.count({
        where: { status: OrderStatus.AWAITING_PAYMENT },
      }),
      this.prisma.order.aggregate({
        where: paidWhere,
        _sum: { totalAmount: true, deliveryFee: true, commissionAmount: true },
      }),
      this.prisma.order.aggregate({
        where: { ...paidWhere, createdAt: { gte: start, lt: end } },
        _sum: { totalAmount: true, deliveryFee: true, commissionAmount: true },
      }),
      this.prisma.order.findMany({
        take: 5,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          totalAmount: true,
          deliveryFee: true,
          commissionPercent: true,
          commissionAmount: true,
          createdAt: true,
          cook: { select: { businessName: true } },
          user: { select: { firstName: true, lastName: true } },
        },
      }),
    ]);

    const revenueTotal = revenueTotalAgg._sum.totalAmount ?? 0;
    const revenueToday = revenueTodayAgg._sum.totalAmount ?? 0;
    const totalCommission = commissionFromAggregate(revenueTotalAgg._sum);
    const todayCommission = commissionFromAggregate(revenueTodayAgg._sum);

    return {
      totalUsers,
      totalCooks,
      approvedCooks,
      pendingVerifications,
      totalOrders,
      ordersToday,
      awaitingPaymentOrders,
      revenueTotal,
      revenueToday,
      /** Rate applied to new orders; past orders keep the rate stored on them. */
      commissionPercent: COMMISSION_PERCENT,
      commissionTotal: totalCommission.commission,
      commissionToday: todayCommission.commission,
      netPayoutTotal: totalCommission.cookPayout,
      netPayoutToday: todayCommission.cookPayout,
      recentOrders: recentOrders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        totalAmount: o.totalAmount,
        ...orderCommission(o),
        createdAt: o.createdAt.toISOString(),
        cookName: o.cook.businessName,
        customerName:
          [o.user.firstName, o.user.lastName].filter(Boolean).join(' ').trim() || '—',
      })),
    };
  }
}
