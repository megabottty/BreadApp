import { ManualOrderOption } from './manual-order-options';
import { PosCartLine, PosQuote, addToCart, cartCount, changeQuantity, localSubtotal, posTotals, toQuoteLines } from './pos-cart';

const option = (overrides: Partial<ManualOrderOption> = {}): ManualOrderOption => ({
  key: 'rolls::p6',
  recipeId: 'rolls',
  productName: 'Dinner Rolls',
  packId: 'p6',
  packLabel: '6 Pack',
  packSize: 6,
  price: 12,
  unitWeightGrams: 60,
  isHidden: false,
  label: 'Dinner Rolls — 6 Pack',
  ...overrides
});

const loaf: ManualOrderOption = option({
  key: 'loaf', recipeId: 'loaf', productName: 'Country Loaf', packId: null, packLabel: null, packSize: 1, price: 14, label: 'Country Loaf'
});

const quote: PosQuote = { subtotal: 38, tax: 1.14, total: 39.14, cardFee: 2.17, cardTotal: 41.31 };

describe('pos-cart', () => {
  it('adds a product, then bumps its count when tapped again', () => {
    let cart: PosCartLine[] = [];
    cart = addToCart(cart, option());
    cart = addToCart(cart, loaf);
    cart = addToCart(cart, option());
    expect(cart.map(l => [l.option.key, l.packCount])).toEqual([['rolls::p6', 2], ['loaf', 1]]);
    expect(cartCount(cart)).toBe(3);
    expect(localSubtotal(cart)).toBe(38);
  });

  it('never drops a line below 1 and does not mutate the old cart', () => {
    const cart: PosCartLine[] = [{ option: loaf, packCount: 1 }];
    const next = changeQuantity(cart, 'loaf', -1);
    expect(next[0].packCount).toBe(1);
    const up = changeQuantity(cart, 'loaf', 2);
    expect(up[0].packCount).toBe(3);
    expect(cart[0].packCount).toBe(1);
  });

  it('sends recipe, pack and pack count to the server', () => {
    expect(toQuoteLines([{ option: option(), packCount: 2 }, { option: loaf, packCount: 1 }])).toEqual([
      { recipeId: 'rolls', packOptionId: 'p6', quantity: 2 },
      { recipeId: 'loaf', packOptionId: null, quantity: 1 }
    ]);
  });

  it('adds the card fee for card and never for cash', () => {
    const cart: PosCartLine[] = [{ option: option(), packCount: 2 }, { option: loaf, packCount: 1 }];
    expect(posTotals(cart, quote, 'CASH')).toEqual({ subtotal: 38, tax: 1.14, cardFee: 0, total: 39.14 });
    expect(posTotals(cart, quote, 'CARD')).toEqual({ subtotal: 38, tax: 1.14, cardFee: 2.17, total: 41.31 });
  });

  it('shows the menu subtotal until the server quote arrives', () => {
    const cart: PosCartLine[] = [{ option: loaf, packCount: 2 }];
    expect(posTotals(cart, null, 'CARD')).toEqual({ subtotal: 28, tax: 0, cardFee: 0, total: 28 });
  });
});
