import { ManualOrderOption } from './manual-order-options';

/** One line in the POS cart: a product (or one of its packs) and how many packs. */
export interface PosCartLine {
  option: ManualOrderOption;
  packCount: number;
}

/** What the server prices (`priceLines` in server/utils/checkout-pricing.cjs). */
export interface PosQuoteLine {
  recipeId: string;
  packOptionId: string | null;
  quantity: number;
}

/** The server's answer from POST /api/payments/quote (the fields the POS shows). */
export interface PosQuote {
  subtotal: number;
  tax: number;
  total: number;
  cardFee: number;
  cardTotal: number;
}

export type PosPaymentMethod = 'CASH' | 'CARD';

/** The totals the POS shows for one payment method. */
export interface PosTotals {
  subtotal: number;
  tax: number;
  /** Card processing fee; 0 for cash. */
  cardFee: number;
  total: number;
}

export function toQuoteLines(cart: PosCartLine[]): PosQuoteLine[] {
  return cart.map(line => ({
    recipeId: line.option.recipeId,
    packOptionId: line.option.packId,
    quantity: line.packCount
  }));
}

/** Menu-price subtotal, before tax: shown until the server quote comes back. */
export function localSubtotal(cart: PosCartLine[]): number {
  return Math.round(cart.reduce((sum, l) => sum + l.option.price * l.packCount, 0) * 100) / 100;
}

/** Number of packs/items rung up (what the mobile bar shows). */
export function cartCount(cart: PosCartLine[]): number {
  return cart.reduce((sum, l) => sum + l.packCount, 0);
}

/**
 * Totals for the chosen payment method. Card adds the processing fee
 * (3% + $1, worked out by the server); cash never has a fee. With no quote
 * yet, falls back to the menu subtotal so the screen is never blank.
 */
export function posTotals(cart: PosCartLine[], quote: PosQuote | null, method: PosPaymentMethod): PosTotals {
  if (!quote) {
    const subtotal = localSubtotal(cart);
    return { subtotal, tax: 0, cardFee: 0, total: subtotal };
  }
  if (method === 'CARD') {
    return {
      subtotal: quote.subtotal,
      tax: Math.round((quote.cardTotal - quote.subtotal - quote.cardFee) * 100) / 100,
      cardFee: quote.cardFee,
      total: quote.cardTotal
    };
  }
  return { subtotal: quote.subtotal, tax: quote.tax, cardFee: 0, total: quote.total };
}

/** Adds one pack of `option`, or bumps its count if it's already rung up. */
export function addToCart(cart: PosCartLine[], option: ManualOrderOption): PosCartLine[] {
  const existing = cart.find(l => l.option.key === option.key);
  if (existing) {
    return cart.map(l => (l.option.key === option.key ? { ...l, packCount: l.packCount + 1 } : l));
  }
  return [...cart, { option, packCount: 1 }];
}

/** Changes a line's pack count by `delta`, never below 1. */
export function changeQuantity(cart: PosCartLine[], key: string, delta: number): PosCartLine[] {
  return cart.map(l => (l.option.key === key ? { ...l, packCount: Math.max(1, l.packCount + delta) } : l));
}
