import { describe, expect, it } from 'vitest';
import {
  calculateContractPricing,
  calculateItemDiscounts,
  monthlyTotalFromItems,
  SETUP_FEE_BASE_CENTS,
  SETUP_FEE_WITH_STORE_CENTS
} from '../src/lib/pricing.js';

const features = {
  tienda: { id: 'f-tienda', code: 'tienda', priceMonthly: '22000.00' },
  ventas: { id: 'f-ventas', code: 'ventas', priceMonthly: '15000.00' },
  stock: { id: 'f-stock', code: 'stock', priceMonthly: '12000.00' }
};

describe('pricing', () => {
  it('cobra el setup de $65.000 cuando incluye tienda online', () => {
    expect(SETUP_FEE_WITH_STORE_CENTS).toBe(6_500_000);
    const pricing = calculateContractPricing([features.tienda]);
    expect(pricing.setupFee).toBe('65000.00');
  });

  it('cobra el setup de $35.000 sin tienda online', () => {
    expect(SETUP_FEE_BASE_CENTS).toBe(3_500_000);
    const pricing = calculateContractPricing([features.ventas, features.stock]);
    expect(pricing.setupFee).toBe('35000.00');
    expect(pricing.monthlyTotal).toBe('27000.00');
  });

  it('descuenta 50% a la funcionalidad más barata cuando hay tres', () => {
    const pricing = calculateContractPricing([
      features.tienda,
      features.ventas,
      features.stock
    ]);
    expect(pricing.monthlyTotal).toBe('43000.00');
    const stock = pricing.items.find((item) => item.code === 'stock');
    expect(stock?.discountPct).toBe('50.00');
    expect(stock?.priceMonthly).toBe('12000.00');
  });

  it('no descuenta cuando hay dos funcionalidades', () => {
    const pricing = calculateContractPricing([features.tienda, features.ventas]);
    expect(pricing.monthlyTotal).toBe('37000.00');
    expect(pricing.items.every((item) => item.discountPct === '0.00')).toBe(true);
  });

  it('bonifica el setup cuando corresponde', () => {
    const pricing = calculateContractPricing([features.tienda], { setupFeeWaived: true });
    expect(pricing.setupFee).toBe('65000.00');
    expect(pricing.setupFeeDue).toBe('0.00');
  });

  it('calcula descuentos sobre ítems existentes', () => {
    const discounts = calculateItemDiscounts([
      { id: 'a', priceMonthly: '22000.00' },
      { id: 'b', priceMonthly: '15000.00' },
      { id: 'c', priceMonthly: '12000.00' }
    ]);
    expect(discounts.get('c')).toBe('50.00');
    expect(discounts.get('a')).toBe('0.00');

    const total = monthlyTotalFromItems([
      { priceMonthly: '22000.00', discountPct: '0.00' },
      { priceMonthly: '15000.00', discountPct: '0.00' },
      { priceMonthly: '12000.00', discountPct: '50.00' }
    ]);
    expect(total).toBe('43000.00');
  });
});
