/**
 * Server-side pricing for storefront checkout. The browser only says WHAT the
 * customer wants ({ recipeId, packOptionId, quantity, addons, isSubscription });
 * every price, discount and total is worked out here from the bakery's own
 * recipe rows, so what Stripe charges (or what a pay-at-pickup order records)
 * can't be changed from the browser.
 *
 * The pure functions (priceLines, computeDiscount, checkPickupDate, ...) take
 * plain data and are unit-tested in checkout-pricing.spec.cjs.
 */
const crypto = require('crypto');
const { orderDayInDenver, addDays, weekdayOf } = require('./subscriptions.cjs');
const { loadLoafCounts, loafCount, capacityProblem, DAILY_LOAF_CAP } = require('./loaf-capacity.cjs');

const MAX_QTY_PER_LINE = 50;
const MAX_LINES = 30;
const LEAD_DAYS = 2;
const LOYALTY_DISCOUNT = 8;
const LOYALTY_ORDER_THRESHOLD = 10;
// Card processing fee: card payments cost the bakery $2 + 3%; the customer
// covers 3% + $1 and the bakery absorbs the rest. Venmo and cash: no fee.
const CARD_FEE_RATE = 0.03;
const CARD_FEE_FLAT = 1;

class CheckoutError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Add-ons a customer may pick for a recipe. Mirrors
 * product-customization-modal.ts getAddOns(): the recipe's own add-ons, else
 * the category/name defaults, and never slicing/crusty options on monkey bread.
 * Frosting is only for cinnamon rolls; other rolls (dinner rolls) and the
 * jar of starter get no default add-ons.
 */
const resolveAddons = (recipe) => {
  const name = String(recipe.name || '').toLowerCase();
  // Pull-apart breads (monkey, star) are never sliced or double baked.
  const isMonkeyBread = name.includes('monkey') || name.includes('star bread');
  const isRoll = /\brolls?\b/.test(name);
  const isCinnamonRoll = isRoll && name.includes('cinnamon');
  // Must match STARTER_PRODUCT_NAME in src/app/logic/starter-product.ts.
  const isStarter = name.trim() === "bernie's sourdough starter";
  const isBread = recipe.category === 'BREAD' || name.includes('bread') || name.includes('loaf');

  let addons = [];
  if (Array.isArray(recipe.available_addons) && recipe.available_addons.length > 0) {
    addons = recipe.available_addons
      .filter(a => a && typeof a.name === 'string')
      .map(a => ({ name: a.name, price: Number(a.price) || 0 }));
  } else if (isStarter) {
    addons = [];
  } else if (isBread && !isRoll) {
    addons = [{ name: 'Sliced', price: 2.0 }, { name: 'Double Baked (Extra Crusty)', price: 1.0 }];
  } else if (isCinnamonRoll) {
    addons = [{ name: 'Extra Frosting', price: 1.5 }, { name: 'Warm it up', price: 0 }];
  }
  if (isMonkeyBread) {
    addons = addons.filter(a => !/slice|baked|crunchy|crusty/.test(a.name.toLowerCase()));
  }
  return addons;
};

/** Finished weight of one item: item_weight_grams, else the batch ingredient sum (same as cart.service). */
const unitWeightOf = (recipe) => {
  if (Number(recipe.item_weight_grams) > 0) return Number(recipe.item_weight_grams);
  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  return ingredients.reduce((sum, ing) => sum + (Number(ing?.weight) || 0), 0);
};

/**
 * Short names for the two flavors of a split pack: drops the words both names
 * end with, so "Plain Bagels" + "Poppy Seed Bagels" -> "Plain", "Poppy Seed".
 * Mirrors flavorLabels() in src/app/logic/pack-options.ts.
 */
const flavorLabels = (nameA, nameB) => {
  const a = String(nameA || '').trim().split(/\s+/);
  const b = String(nameB || '').trim().split(/\s+/);
  let shared = 0;
  while (shared < a.length - 1 && shared < b.length - 1
    && a[a.length - 1 - shared].toLowerCase() === b[b.length - 1 - shared].toLowerCase()) shared++;
  return [a.slice(0, a.length - shared).join(' '), b.slice(0, b.length - shared).join(' ')];
};

/**
 * The second flavor for a two-flavor pack, validated, or null for a
 * single-flavor line. Throws CheckoutError for anything the storefront
 * wouldn't offer: a pack that doesn't allow it, a subscription, a hidden or
 * unknown product, a different category, or one not sold in this pack size.
 */
const resolveSecondFlavor = (raw, recipe, pack, recipesById) => {
  const secondId = raw?.secondRecipeId ? String(raw.secondRecipeId) : '';
  if (!secondId || secondId === String(recipe.id)) return null;
  if (!pack || !pack.allowTwoFlavors || Number(pack.size) % 2 !== 0) {
    throw new CheckoutError(`The ${pack ? pack.label : 'single'} ${recipe.name} is one flavor only.`);
  }
  if (raw.isSubscription) {
    throw new CheckoutError('Weekly subscriptions are one flavor. Please pick a single flavor for your subscription.');
  }
  const second = recipesById.get(secondId);
  const secondPacks = second && Array.isArray(second.pack_options) ? second.pack_options : [];
  if (!second || second.is_hidden || second.category !== recipe.category
    || !secondPacks.some(p => Number(p.size) === Number(pack.size))) {
    throw new CheckoutError(`That second flavor isn't available for the ${recipe.name} ${pack.label}. Please choose another.`);
  }
  return second;
};

/**
 * Price the requested lines against recipe rows (keyed by id).
 * Returns { lines, subtotal, hasSubscription }. Each priced line:
 *   { recipeId, name, packLabel, packSize, packCount, unitPrice, addons,
 *     lineTotal, isSubscription, quantity (= items baked), weightGrams }
 * `quantity` stays "number of items" because the baker's prep views use it.
 */
const priceLines = (requested, recipesById) => {
  if (!Array.isArray(requested) || requested.length === 0) {
    throw new CheckoutError('Your bag is empty.');
  }
  if (requested.length > MAX_LINES) throw new CheckoutError('That\'s a lot of bread! Please call us for an order this big.');

  const lines = requested.map((raw) => {
    const recipe = recipesById.get(String(raw?.recipeId || ''));
    if (!recipe || recipe.is_hidden) {
      throw new CheckoutError('Something in your bag is no longer available. Please remove it and try again.');
    }
    const packCount = Number(raw.quantity);
    if (!Number.isInteger(packCount) || packCount < 1 || packCount > MAX_QTY_PER_LINE) {
      throw new CheckoutError(`Please choose between 1 and ${MAX_QTY_PER_LINE} of ${recipe.name}.`);
    }

    const packs = Array.isArray(recipe.pack_options) ? recipe.pack_options : [];
    let pack = null;
    if (packs.length > 0) {
      pack = packs.find(p => p.id === raw.packOptionId) || packs[0];
    }
    const basePrice = pack ? Number(pack.price) : Number(recipe.price);
    if (!(basePrice >= 0)) throw new CheckoutError(`${recipe.name} doesn't have a price yet.`, 500);
    const packSize = pack ? Number(pack.size) || 1 : 1;

    const allowedAddons = resolveAddons(recipe);
    const requestedAddons = Array.isArray(raw.addons) ? raw.addons.map(String) : [];
    const addons = requestedAddons
      .map(name => allowedAddons.find(a => a.name === name))
      .filter(Boolean);
    const addonsPrice = addons.reduce((sum, a) => sum + a.price, 0);

    const second = resolveSecondFlavor(raw, recipe, pack, recipesById);

    const unitPrice = roundMoney(basePrice + addonsPrice);
    const quantity = packCount * packSize;
    const addonText = addons.length ? ` + ${addons.map(a => a.name).join(', ')}` : '';
    let packText = pack ? ` (${pack.label})` : '';
    if (second) {
      const [labelA, labelB] = flavorLabels(recipe.name, second.name);
      packText = ` (${pack.label}: ${packSize / 2} ${labelA} + ${packSize / 2} ${labelB})`;
    }
    return {
      recipeId: recipe.id,
      category: recipe.category,
      name: `${recipe.name}${packText}${addonText}`,
      packLabel: pack ? pack.label : null,
      packSize,
      packCount,
      unitPrice,
      addons,
      lineTotal: roundMoney(unitPrice * packCount),
      isSubscription: !!raw.isSubscription,
      quantity,
      weightGrams: second
        ? Math.round((unitWeightOf(recipe) + unitWeightOf(second)) * quantity / 2)
        : Math.round(unitWeightOf(recipe) * quantity),
      ...(second ? {
        flavorName: recipe.name,
        flavorWeightGrams: unitWeightOf(recipe),
        secondFlavor: { recipeId: second.id, name: second.name, weightGrams: unitWeightOf(second) }
      } : {})
    };
  });

  const subtotal = roundMoney(lines.reduce((sum, l) => sum + l.lineTotal, 0));
  return { lines, subtotal, hasSubscription: lines.some(l => l.isSubscription) };
};

/**
 * Priced lines -> the items saved on the order. A two-flavor pack becomes two
 * items, one per flavor, each with half the pack, so everything that reads
 * order items by recipe (prep, shopping list, ledger, analytics, forecasts)
 * counts each flavor correctly without knowing packs can be split. The line
 * total is split evenly (any odd cent goes to the first half).
 * Works on lines from priceLines and on lines rebuilt from Stripe metadata.
 */
/** "a" or "an" before a pack label, by sound: "an 8 Pack", "an 11 Pack", "a 12 Pack". */
const article = (label) => (/^(8|11|18|[aeiou])/i.test(String(label).trim()) ? 'an' : 'a');

const toOrderItems = (lines) => (lines || []).flatMap((line) => {
  // eslint-disable-next-line no-unused-vars
  const { addons, secondFlavor, flavorName, flavorWeightGrams, ...item } = line;
  if (!secondFlavor) return [item];

  const half = (Number(line.packSize) || 2) / 2;
  const packCount = Number(line.packCount) || 1;
  const packLabel = line.packLabel || `${line.packSize} Pack`;
  const firstTotal = roundMoney(Math.ceil((Number(line.lineTotal) || 0) * 100 / 2) / 100);
  const group = `${line.recipeId}+${secondFlavor.recipeId}`;
  const [labelA, labelB] = flavorLabels(flavorName, secondFlavor.name);
  const halfItem = (recipeId, name, otherId, otherName, otherLabel, weightPerItem, lineTotal) => ({
    recipeId,
    name: `${name}: ${packCount * half} (half of ${packCount > 1 ? `${packCount} × ` : `${article(packLabel)} `}${packLabel}, with ${otherLabel})`,
    packLabel,
    packSize: half,
    packCount,
    unitPrice: roundMoney(lineTotal / packCount),
    lineTotal,
    isSubscription: false,
    quantity: packCount * half,
    weightGrams: Math.round((Number(weightPerItem) || 0) * packCount * half),
    flavorSplit: { group, withRecipeId: otherId, withName: otherName }
  });
  return [
    halfItem(line.recipeId, flavorName, secondFlavor.recipeId, secondFlavor.name, labelB, flavorWeightGrams, firstTotal),
    halfItem(secondFlavor.recipeId, secondFlavor.name, line.recipeId, flavorName, labelA, secondFlavor.weightGrams,
      roundMoney((Number(line.lineTotal) || 0) - firstTotal))
  ];
});

/**
 * Discount in dollars for a priced bag. promo is a bakery_promos row or null;
 * loyaltyEligible comes from countQualifyingOrders. Never more than the subtotal.
 */
const computeDiscount = ({ promo, lines, subtotal, loyaltyEligible }) => {
  let promoDiscount = 0;
  if (promo && promo.is_active !== false) {
    const value = Number(promo.value) || 0;
    if (promo.type === 'FIXED') promoDiscount = value;
    else if (promo.type === 'PERCENT') promoDiscount = subtotal * Math.min(Math.max(value, 0), 100) / 100;
    else if (promo.type === 'FREE_LOAF' && lines.length > 0) {
      // One free item: the cheapest single item in the bag.
      promoDiscount = Math.min(...lines.map(l => l.unitPrice / (l.packSize || 1)));
    }
  }
  const loyaltyDiscount = loyaltyEligible ? LOYALTY_DISCOUNT : 0;
  const total = Math.min(subtotal, roundMoney(promoDiscount + loyaltyDiscount));
  return {
    promoDiscount: roundMoney(Math.min(promoDiscount, subtotal)),
    loyaltyDiscount: roundMoney(Math.min(loyaltyDiscount, subtotal - Math.min(promoDiscount, subtotal))),
    discount: roundMoney(Math.max(0, total))
  };
};

/**
 * Pickup date rules, in the bakery's timezone: at least LEAD_DAYS days after
 * the order day (today, or tomorrow after 9 PM), and Monday/Tuesday when the
 * bag has a weekly subscription. Returns an error message or null.
 */
const checkPickupDate = (dateStr, { hasSubscription, today = orderDayInDenver(), closedDates = [] } = {}) => {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return 'Please choose a pickup day.';
  if (dateStr < addDays(today, LEAD_DAYS)) return 'Pickup must be at least two days out (orders after 9 PM count from the next day). Please choose a later day.';
  if (dateStr > addDays(today, 120)) return 'Please choose a pickup day within the next few months.';
  if (hasSubscription) {
    const wd = weekdayOf(dateStr);
    if (wd !== 1 && wd !== 2) return 'Weekly subscriptions are picked up on a Monday or Tuesday.';
  }
  if (Array.isArray(closedDates) && closedDates.includes(dateStr)) {
    return 'We\'re closed that day. Please choose another pickup day.';
  }
  return null;
};

/**
 * Order IDs: "DD-" + 10 base32 characters. When the browser sends a
 * checkout attempt key, the ID is derived from it, so a double-tapped
 * "Place order" maps to the same order (the unique order_id blocks the copy).
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const toCode = (bytes, length) => Array.from(bytes.subarray(0, length), b => ALPHABET[b % ALPHABET.length]).join('');
const newOrderId = (attemptKey) => {
  if (typeof attemptKey === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(attemptKey)) {
    const digest = crypto.createHmac('sha256', process.env.ORDER_ID_SALT || 'daily-dough-order-ids').update(attemptKey).digest();
    return `DD-${toCode(digest, 10)}`;
  }
  return `DD-${toCode(crypto.randomBytes(10), 10)}`;
};

const MAX_TEXT = { name: 80, phone: 30, email: 254, notes: 450 };
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates and trims the customer's contact details. Throws CheckoutError. */
const cleanCustomer = (input, { normalizePhone }) => {
  const c = input || {};
  const customer = {
    name: clean(c.name, MAX_TEXT.name),
    phone: clean(c.phone, MAX_TEXT.phone),
    email: clean(c.email, MAX_TEXT.email).toLowerCase(),
    notes: clean(c.notes, MAX_TEXT.notes),
    notificationPreference: ['SMS', 'EMAIL', 'BOTH'].includes(c.notificationPreference) ? c.notificationPreference : 'EMAIL'
  };
  if (!customer.name) throw new CheckoutError('Please add your name.');
  const wantsSms = customer.notificationPreference !== 'EMAIL';
  const wantsEmail = customer.notificationPreference !== 'SMS';
  if (customer.email && !EMAIL_RE.test(customer.email)) throw new CheckoutError('That email address doesn\'t look right.');
  if (wantsEmail && !customer.email) throw new CheckoutError('Please add your email address for order updates.');
  if (customer.phone && !normalizePhone(customer.phone)) throw new CheckoutError('That phone number doesn\'t look right. Use 10 digits, e.g. 801-555-0123.');
  if (wantsSms && !customer.phone) throw new CheckoutError('Please add your phone number for texts.');
  return customer;
};

// ---------------------------------------------------------------------------
// Database lookups
// ---------------------------------------------------------------------------

const loadRecipes = async (supabase, tenantId, requested) => {
  const ids = [...new Set((requested || [])
    .flatMap(l => [l?.recipeId, l?.secondRecipeId])
    .map(id => String(id || ''))
    .filter(Boolean))];
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase
    .from('bakery_recipes')
    .select('id, name, category, price, pack_options, available_addons, is_hidden, item_weight_grams, ingredients')
    .eq('tenant_id', tenantId)
    .in('id', ids);
  if (error) throw new CheckoutError('We couldn\'t load the menu just now. Please try again.', 503);
  return new Map((data || []).map(r => [String(r.id), r]));
};

/** The bakery's closed days ([] if none, or if the column doesn't exist yet). */
const loadClosedDates = async (supabase, tenantId) => {
  const { data, error } = await supabase.from('bakery_tenants').select('closed_dates').eq('id', tenantId).maybeSingle();
  if (error || !data || !Array.isArray(data.closed_dates)) return [];
  return data.closed_dates;
};

const loadPromo = async (supabase, tenantId, code) => {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) return null;
  const { data } = await supabase
    .from('bakery_promos')
    .select('id, code, type, value, description, is_active')
    .eq('tenant_id', tenantId)
    .eq('code', normalized)
    .maybeSingle();
  return data && data.is_active !== false ? data : null;
};

/** Loyalty: a signed-in customer with LOYALTY_ORDER_THRESHOLD+ completed or paid orders gets $8 off. */
const isLoyaltyEligible = async (supabase, tenantId, customerId) => {
  if (!customerId) return false;
  const { count, error } = await supabase
    .from('bakery_orders')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenantId)
    .eq('customer_id', customerId)
    .neq('status', 'CANCELLED')
    .or('payment_status.eq.PAID,status.eq.COMPLETED');
  if (error) return false;
  return (count || 0) >= LOYALTY_ORDER_THRESHOLD;
};

/**
 * The bakery's sales tax settings (bakery_tax_settings), or null when there
 * are none / the table doesn't exist yet. sales_tax_rate is a PERCENT (7.75).
 */
const loadTaxSettings = async (supabase, tenantId) => {
  const { data, error } = await supabase
    .from('bakery_tax_settings')
    .select('collect_sales_tax, sales_tax_rate, tax_exempt_categories')
    .eq('tenant_id', tenantId)
    .maybeSingle();
  if (error) {
    console.warn('[Checkout] Tax settings unavailable, charging no tax:', error.message);
    return null;
  }
  return data || null;
};

/**
 * Sales tax on what the customer actually pays for: the taxable lines (not
 * in an exempt category), less their share of any discount. Added on top of
 * menu prices. Returns { taxRate (percent), tax (dollars) }.
 */
const isTaxableLine = (line, settings) => !(settings?.tax_exempt_categories || [])
  .some(c => String(c).toUpperCase() === String(line.category || '').toUpperCase());

const computeTax = ({ lines, subtotal, discount = 0, settings, untaxedExtra = 0 }) => {
  const rate = settings && settings.collect_sales_tax ? Number(settings.sales_tax_rate) || 0 : 0;
  if (rate <= 0 || !(subtotal > 0)) return { taxRate: 0, tax: 0 };
  // Per line, rounded to the cent, the way Stripe's tax rates work, so the
  // bag shows exactly what the card is charged. The discount comes off the
  // whole bag, so each line carries its proportional share of it. On Stripe
  // the card fee line (untaxedExtra) takes a share of the discount too.
  const share = Math.min(Number(discount) || 0, subtotal) / (subtotal + (Number(untaxedExtra) || 0));
  const tax = lines
    .filter(l => isTaxableLine(l, settings))
    .reduce((sum, l) => sum + roundMoney(Math.max(0, l.lineTotal * (1 - share)) * rate / 100), 0);
  return { taxRate: rate, tax: roundMoney(tax) };
};

/** 3% + $1 of what the customer would otherwise pay. */
const computeCardFee = (amount) => roundMoney(CARD_FEE_FLAT + CARD_FEE_RATE * Math.max(0, Number(amount) || 0));

/**
 * The card fee, split for Stripe. A one-time bag: one fee on the whole
 * total. A bag with weekly lines: the recurring part (+ the $1) repeats on
 * every weekly charge; one-time lines add 3% to the first charge only.
 * Returns { cardFee, recurringFee, oneTimeFee }.
 */
const cardFeeFor = ({ lines, subtotal, discount, tax, taxRate, settings }) => {
  if (!lines.some(l => l.isSubscription)) {
    const fee = computeCardFee(subtotal - discount + tax);
    return { cardFee: fee, recurringFee: 0, oneTimeFee: fee };
  }
  const gross = (l) => l.lineTotal * (1 + (isTaxableLine(l, settings) ? taxRate / 100 : 0));
  const weekly = lines.filter(l => l.isSubscription).reduce((sum, l) => sum + gross(l), 0);
  const once = lines.filter(l => !l.isSubscription).reduce((sum, l) => sum + gross(l), 0);
  const recurringFee = computeCardFee(weekly);
  const oneTimeFee = roundMoney(CARD_FEE_RATE * once);
  return { cardFee: roundMoney(recurringFee + oneTimeFee), recurringFee, oneTimeFee };
};

/**
 * Everything the two checkout routes need, in one call.
 * body: { lines, promoCode, pickupDate, customer, attemptKey }
 * customerId: the verified signed-in user id, or null for guests.
 */
const quoteCheckout = async (supabase, tenantId, body, { customerId, normalizePhone, today, priceOnly = false } = {}) => {
  const recipes = await loadRecipes(supabase, tenantId, body.lines);
  const priced = priceLines(body.lines, recipes);
  let customer = null;
  if (!priceOnly) {
    const closedDates = await loadClosedDates(supabase, tenantId);
    const dateProblem = checkPickupDate(body.pickupDate, { hasSubscription: priced.hasSubscription, today, closedDates });
    if (dateProblem) throw new CheckoutError(dateProblem);
    // Daily loaf cap (only checked when this bag has loaves).
    const adding = loafCount(priced.lines, recipes);
    if (adding > 0) {
      let booked = 0;
      try {
        booked = (await loadLoafCounts(supabase, tenantId, body.pickupDate, body.pickupDate))[body.pickupDate] || 0;
      } catch (err) {
        console.warn('[Checkout] Loaf counts unavailable, skipping the daily cap:', err.message);
      }
      const full = capacityProblem({ dateStr: body.pickupDate, booked, adding, cap: DAILY_LOAF_CAP });
      if (full) throw new CheckoutError(full, 409);
    }
    if (priced.hasSubscription && !customerId) {
      throw new CheckoutError('Subscriptions need an account. Please log in or create one, then try again.', 401);
    }
    customer = cleanCustomer(body.customer, { normalizePhone });
  }

  const promo = await loadPromo(supabase, tenantId, body.promoCode);
  if (body.promoCode && !promo) throw new CheckoutError('That promo code isn\'t valid any more. Remove it and try again.');
  // The $8 "Bread Addict" reward is paused until its rules are settled
  // (once per 10 orders? every order after 10?). Turn on with LOYALTY_REWARD_ENABLED=true.
  const loyaltyEligible = process.env.LOYALTY_REWARD_ENABLED === 'true'
    && await isLoyaltyEligible(supabase, tenantId, customerId);
  const discount = computeDiscount({ promo, lines: priced.lines, subtotal: priced.subtotal, loyaltyEligible });
  const taxSettings = await loadTaxSettings(supabase, tenantId);
  const { taxRate, tax } = computeTax({ lines: priced.lines, subtotal: priced.subtotal, discount: discount.discount, settings: taxSettings });
  // Paying by card adds the processing fee, and on Stripe the fee line shares
  // the promo discount, which nudges the tax by a cent or so.
  const fee = cardFeeFor({ lines: priced.lines, subtotal: priced.subtotal, discount: discount.discount, tax, taxRate, settings: taxSettings });
  const cardTax = computeTax({
    lines: priced.lines, subtotal: priced.subtotal, discount: discount.discount, settings: taxSettings, untaxedExtra: fee.cardFee
  }).tax;

  return {
    ...priced,
    // Card checkout puts the tax rate only on these lines.
    lines: priced.lines.map(l => ({ ...l, taxable: isTaxableLine(l, taxSettings) })),
    promo,
    ...discount,
    taxRate,
    tax,
    total: roundMoney(priced.subtotal - discount.discount + tax),
    // What paying by card costs instead: same items, plus the fee.
    cardFee: fee.cardFee,
    cardFeeParts: { recurring: fee.recurringFee, oneTime: fee.oneTimeFee },
    cardTax,
    cardTotal: roundMoney(priced.subtotal - discount.discount + cardTax + fee.cardFee),
    pickupDate: body.pickupDate,
    customer,
    orderId: newOrderId(body.attemptKey)
  };
};

module.exports = {
  CheckoutError,
  resolveAddons,
  priceLines,
  toOrderItems,
  flavorLabels,
  computeDiscount,
  checkPickupDate,
  cleanCustomer,
  newOrderId,
  loadPromo,
  loadClosedDates,
  isLoyaltyEligible,
  quoteCheckout,
  loadTaxSettings,
  computeTax,
  computeCardFee,
  cardFeeFor,
  roundMoney,
  LOYALTY_DISCOUNT
};
