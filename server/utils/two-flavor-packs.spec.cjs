// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { priceLines, toOrderItems, flavorLabels, CheckoutError } = require('./checkout-pricing.cjs');
const { buildSessionParams, readOrderItems } = require('./stripe-checkout.cjs');

const bagelPacks = (extra = {}) => [
  { id: '4-pack', label: '4 Pack', size: 4, price: 12 },
  { id: '8-pack', label: '8 Pack', size: 8, price: 20, allowTwoFlavors: true, ...extra },
  { id: '12-pack', label: '12 Pack', size: 12, price: 28, allowTwoFlavors: true }
];

const recipes = new Map([
  ['r-plain', { id: 'r-plain', name: 'Plain Bagels', category: 'BAGEL', price: 12, pack_options: bagelPacks(), item_weight_grams: 155 }],
  ['r-poppy', { id: 'r-poppy', name: 'Poppy Seed Bagels', category: 'BAGEL', price: 12, pack_options: bagelPacks(), item_weight_grams: 165 }],
  ['r-hidden', { id: 'r-hidden', name: 'Secret Bagels', category: 'BAGEL', price: 12, pack_options: bagelPacks(), is_hidden: true }],
  ['r-small', { id: 'r-small', name: 'Mini Bagels', category: 'BAGEL', price: 12, pack_options: [{ id: '4-pack', label: '4 Pack', size: 4, price: 12 }] }],
  ['r-cookie', {
    id: 'r-cookie', name: 'Snickerdoodles', category: 'COOKIE', price: 4,
    pack_options: [{ id: '8-pack', label: '8 Pack', size: 8, price: 20, allowTwoFlavors: true }]
  }]
]);

const eightPack = (overrides = {}) => ({ recipeId: 'r-plain', packOptionId: '8-pack', quantity: 1, secondRecipeId: 'r-poppy', ...overrides });

describe('flavorLabels', () => {
  it('drops the words both names share at the end', () => {
    expect(flavorLabels('Plain Bagels', 'Poppy Seed Bagels')).toEqual(['Plain', 'Poppy Seed']);
    expect(flavorLabels('Cinnamon Raisin Bagels', 'Everything Flavored Bagels')).toEqual(['Cinnamon Raisin', 'Everything Flavored']);
  });

  it('keeps whole names when nothing is shared, and never empties a name', () => {
    expect(flavorLabels('Plain Bagels', 'Snickerdoodle')).toEqual(['Plain Bagels', 'Snickerdoodle']);
    expect(flavorLabels('Bagels', 'Plain Bagels')).toEqual(['Bagels', 'Plain Bagels']);
  });
});

describe('two-flavor packs: pricing', () => {
  it('charges one pack at the first flavor\'s pack price, named with both flavors', () => {
    const { lines, subtotal } = priceLines([eightPack()], recipes);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ recipeId: 'r-plain', packSize: 8, packCount: 1, quantity: 8, lineTotal: 20 });
    expect(lines[0].name).toBe('Plain Bagels (8 Pack: 4 Plain + 4 Poppy Seed)');
    expect(lines[0].secondFlavor).toMatchObject({ recipeId: 'r-poppy', name: 'Poppy Seed Bagels' });
    expect(lines[0].weightGrams).toBe(4 * 155 + 4 * 165);
    expect(subtotal).toBe(20);
  });

  it('treats the same flavor twice, or no second flavor, as a normal pack', () => {
    const [same] = priceLines([eightPack({ secondRecipeId: 'r-plain' })], recipes).lines;
    const [none] = priceLines([eightPack({ secondRecipeId: undefined })], recipes).lines;
    expect(same.secondFlavor).toBeUndefined();
    expect(none.name).toBe('Plain Bagels (8 Pack)');
  });

  it('refuses a second flavor on a pack that doesn\'t allow it (the 4 pack)', () => {
    expect(() => priceLines([eightPack({ packOptionId: '4-pack' })], recipes)).toThrow(/one flavor only/);
  });

  it('refuses a second flavor on a weekly subscription', () => {
    expect(() => priceLines([eightPack({ isSubscription: true })], recipes)).toThrow(/subscriptions are one flavor/);
  });

  it.each([
    ['unknown', 'r-nope'],
    ['hidden', 'r-hidden'],
    ['a different category', 'r-cookie'],
    ['not sold in that pack size', 'r-small']
  ])('refuses a second flavor that is %s', (_why, secondRecipeId) => {
    expect(() => priceLines([eightPack({ secondRecipeId })], recipes)).toThrow(CheckoutError);
  });
});

describe('two-flavor packs: saved order items', () => {
  it('saves one pack as two half items, one per flavor, splitting the price', () => {
    const items = toOrderItems(priceLines([eightPack()], recipes).lines);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ recipeId: 'r-plain', quantity: 4, packSize: 4, packCount: 1, lineTotal: 10, weightGrams: 620 });
    expect(items[1]).toMatchObject({ recipeId: 'r-poppy', quantity: 4, packSize: 4, packCount: 1, lineTotal: 10, weightGrams: 660 });
    expect(items[0].name).toBe('Plain Bagels: 4 (half of an 8 Pack, with Poppy Seed)');
    expect(items[0].flavorSplit).toEqual({ group: 'r-plain+r-poppy', withRecipeId: 'r-poppy', withName: 'Poppy Seed Bagels' });
    expect(items[1].flavorSplit.withRecipeId).toBe('r-plain');
    // Nothing pricing-internal leaks into the saved order.
    expect(items[0]).not.toHaveProperty('secondFlavor');
    expect(items[0]).not.toHaveProperty('addons');
  });

  it('scales with several packs and gives an odd cent to the first half', () => {
    const odd = new Map(recipes);
    odd.set('r-plain', { ...recipes.get('r-plain'), pack_options: bagelPacks({ price: 20.01 }) });
    const items = toOrderItems(priceLines([eightPack({ quantity: 3 })], odd).lines);
    expect(items.map(i => i.quantity)).toEqual([12, 12]);
    expect(items[0].name).toBe('Plain Bagels: 12 (half of 3 × 8 Pack, with Poppy Seed)');
    expect(items[0].lineTotal + items[1].lineTotal).toBeCloseTo(60.03, 2);
    expect(items[0].lineTotal).toBe(30.02);
  });

  it('leaves single-flavor lines as they were, minus add-on details', () => {
    const [item] = toOrderItems(priceLines([{ recipeId: 'r-plain', packOptionId: '12-pack', quantity: 1 }], recipes).lines);
    expect(item).toMatchObject({ recipeId: 'r-plain', quantity: 12, lineTotal: 28 });
    expect(item.flavorSplit).toBeUndefined();
  });

  it('survives the trip through Stripe: card orders save the same two halves', async () => {
    const quote = {
      ...priceLines([eightPack(), { recipeId: 'r-poppy', packOptionId: '4-pack', quantity: 1 }], recipes),
      orderId: 'DD-TEST', customer: { name: 'Ada', phone: '', email: '', notes: '', notificationPreference: 'EMAIL' }, pickupDate: '2026-12-01', promo: null, discount: 0
    };
    const params = buildSessionParams({ quote, tenantId: 't1', customerId: null, frontendUrl: 'https://example.test', couponId: null });
    expect(params.line_items).toHaveLength(2);
    expect(params.line_items[0]).toMatchObject({ quantity: 1, price_data: { unit_amount: 2000 } });

    const fakeStripe = {
      checkout: {
        sessions: {
          listLineItems: async () => ({
            data: params.line_items.map(li => ({
              quantity: li.quantity,
              description: li.price_data.product_data.name,
              amount_subtotal: li.price_data.unit_amount * li.quantity,
              price: { unit_amount: li.price_data.unit_amount, product: { name: li.price_data.product_data.name, metadata: li.price_data.product_data.metadata } }
            }))
          })
        }
      }
    };
    const items = await readOrderItems(fakeStripe, { id: 'cs_test', metadata: {} });
    expect(items.map(i => [i.recipeId, i.quantity, i.lineTotal])).toEqual([
      ['r-plain', 4, 10],
      ['r-poppy', 4, 10],
      ['r-poppy', 4, 12]
    ]);
    expect(items[0].flavorSplit.group).toBe('r-plain+r-poppy');
  });
});
