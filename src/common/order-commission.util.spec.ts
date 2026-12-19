import {
  COMMISSION_PERCENT,
  computeCommissionFromAggregateOrders,
  computeCommissionFromAggregateTotal,
  commissionFromAggregate,
  commissionSnapshot,
  computeOrderCommission,
  orderCommission,
  orderFoodSubtotal,
  orderTotalFromItems,
} from './order-commission.util';
import { DELIVERY_FEE } from './order-pricing.constants';

describe('order-commission.util', () => {
  it('uses 12% commission rate', () => {
    expect(COMMISSION_PERCENT).toBe(12);
  });

  it('computes commission with floor rounding', () => {
    expect(computeOrderCommission(10_000)).toEqual({
      commissionPercent: 12,
      commission: 1200,
      platformFee: 1200,
      platformFeePercent: 12,
      cookPayout: 8800,
    });
  });

  it('floors fractional commission amounts', () => {
    const result = computeOrderCommission(1005);
    expect(result.commission).toBe(120);
    expect(result.cookPayout).toBe(885);
    expect(result.commission + result.cookPayout).toBe(1005);
  });

  it('handles zero and negative totals safely', () => {
    expect(computeOrderCommission(0).commission).toBe(0);
    expect(computeOrderCommission(-50).commission).toBe(0);
  });

  it('derives aggregate commission from summed totals', () => {
    expect(computeCommissionFromAggregateTotal(25_000)).toEqual({
      commission: 3000,
      cookPayout: 22_000,
    });
  });

  it('excludes delivery fees from aggregate commission', () => {
    expect(computeCommissionFromAggregateOrders(26_000, DELIVERY_FEE)).toEqual({
      commission: 3000,
      cookPayout: 22_000,
    });
  });

  it('computes commission from food subtotal when attaching to orders', () => {
    expect(orderFoodSubtotal({ totalAmount: 4100, deliveryFee: DELIVERY_FEE })).toBe(3100);
    expect(computeOrderCommission(orderFoodSubtotal({ totalAmount: 4100, deliveryFee: DELIVERY_FEE }))).toEqual({
      commissionPercent: 12,
      commission: 372,
      platformFee: 372,
      platformFeePercent: 12,
      cookPayout: 2728,
    });
  });
});

describe('stored order commission', () => {
  it('snapshots the current rate and the floored amount for a new order', () => {
    expect(commissionSnapshot(3100)).toEqual({ commissionPercent: 12, commissionAmount: 372 });
    expect(commissionSnapshot(3100, 10)).toEqual({ commissionPercent: 10, commissionAmount: 310 });
  });

  it('uses the stored percent and amount, not the current rate', () => {
    expect(orderCommission({ totalAmount: 6000, deliveryFee: 1000, commissionPercent: 10, commissionAmount: 500 })).toEqual({
      commissionPercent: 10,
      commission: 500,
      platformFee: 500,
      platformFeePercent: 10,
      cookPayout: 4500,
    });
  });

  it('computes a legacy row without stored values at the current rate', () => {
    expect(orderCommission({ totalAmount: 6000, deliveryFee: 1000 })).toMatchObject({
      commissionPercent: 12,
      commission: 600,
      cookPayout: 4400,
    });
  });

  it('never lets the stored commission exceed the food subtotal', () => {
    expect(orderCommission({ totalAmount: 1200, deliveryFee: 1000, commissionPercent: 12, commissionAmount: 900 })).toMatchObject({
      commission: 200,
      cookPayout: 0,
    });
  });

  it('sums stored amounts for dashboard totals', () => {
    expect(commissionFromAggregate({ totalAmount: 26_000, deliveryFee: 2000, commissionAmount: 2700 })).toEqual({
      commission: 2700,
      cookPayout: 21_300,
    });
    expect(commissionFromAggregate({ totalAmount: null, deliveryFee: null, commissionAmount: null })).toEqual({
      commission: 0,
      cookPayout: 0,
    });
  });
});

describe('orderTotalFromItems', () => {
  const items = [
    { price: 1500, quantity: 2 },
    { price: 800, quantity: 1 },
  ];

  it('adds delivery to the dishes', () => {
    expect(orderTotalFromItems(items, 1000)).toBe(4800);
  });

  it('subtracts a discount', () => {
    expect(orderTotalFromItems(items, 1000, 300)).toBe(4500);
  });

  it('never goes below zero', () => {
    expect(orderTotalFromItems(items, 0, 10_000)).toBe(0);
  });
});
