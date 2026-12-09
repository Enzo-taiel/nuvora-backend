/**
 * Reglas comerciales de NUVORA.
 *
 * - Si el comercio contrata 3 o más funcionalidades, la de menor precio
 *   recibe 50% de descuento (las 3 quedan en $43.000/mes).
 * - Setup: $65.000 si incluye Tienda online; $35.000 si no.
 * - Los importes se calculan en centavos para evitar errores de punto flotante.
 */

export const THIRD_FEATURE_DISCOUNT_PCT = 50;
export const SETUP_FEE_WITH_STORE_CENTS = 6_500_000; // $65.000,00
export const SETUP_FEE_BASE_CENTS = 3_500_000; // $35.000,00

export interface PricedFeature {
  id: string;
  code: string;
  priceMonthly: string | number;
}

export interface PricedContractItem {
  featureId: string;
  code: string;
  priceMonthly: string;
  discountPct: string;
}

export interface ContractPricing {
  items: PricedContractItem[];
  monthlyTotal: string;
  setupFee: string;
  setupFeeDue: string;
}

export function toCents(value: string | number): number {
  return Math.round(Number(value) * 100);
}

export function centsToAmount(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function calculateContractPricing(
  features: PricedFeature[],
  options: { setupFeeWaived?: boolean } = {}
): ContractPricing {
  if (features.length === 0) {
    throw new Error('Se necesita al menos una funcionalidad');
  }

  const sorted = [...features].sort(
    (a, b) => toCents(a.priceMonthly) - toCents(b.priceMonthly)
  );
  const discountedFeatureId =
    sorted.length >= 3 ? sorted[0]?.id ?? null : null;

  const items: PricedContractItem[] = features.map((feature) => ({
    featureId: feature.id,
    code: feature.code,
    priceMonthly: centsToAmount(toCents(feature.priceMonthly)),
    discountPct:
      feature.id === discountedFeatureId
        ? THIRD_FEATURE_DISCOUNT_PCT.toFixed(2)
        : '0.00'
  }));

  const monthlyTotalCents = items.reduce((total, item) => {
    const base = toCents(item.priceMonthly);
    const discount = Number(item.discountPct);
    return total + Math.round((base * (100 - discount)) / 100);
  }, 0);

  const setupFeeCents = features.some((feature) => feature.code === 'tienda')
    ? SETUP_FEE_WITH_STORE_CENTS
    : SETUP_FEE_BASE_CENTS;

  return {
    items,
    monthlyTotal: centsToAmount(monthlyTotalCents),
    setupFee: centsToAmount(setupFeeCents),
    setupFeeDue: centsToAmount(options.setupFeeWaived ? 0 : setupFeeCents)
  };
}

/**
 * Recalcula el descuento de los ítems activos de un contrato.
 * Se usa al agregar o quitar funcionalidades.
 */
export function calculateItemDiscounts(
  items: { id: string; priceMonthly: string | number }[]
): Map<string, string> {
  const discounts = new Map<string, string>();
  for (const item of items) {
    discounts.set(item.id, '0.00');
  }

  if (items.length >= 3) {
    const cheapest = [...items].sort(
      (a, b) => toCents(a.priceMonthly) - toCents(b.priceMonthly)
    )[0];
    if (cheapest) {
      discounts.set(cheapest.id, THIRD_FEATURE_DISCOUNT_PCT.toFixed(2));
    }
  }

  return discounts;
}

export function monthlyTotalFromItems(
  items: { priceMonthly: string | number; discountPct: string | number }[]
): string {
  const total = items.reduce((sum, item) => {
    const base = toCents(item.priceMonthly);
    const discount = Number(item.discountPct);
    return sum + Math.round((base * (100 - discount)) / 100);
  }, 0);

  return centsToAmount(total);
}
