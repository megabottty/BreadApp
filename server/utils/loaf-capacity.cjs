/**
 * Daily loaf cap: the baker can bake DAILY_LOAF_CAP sourdough loaves a day.
 * Only sourdough loaves count: BREAD-category items that aren't focaccia,
 * rolls, or the jar of starter. Monkey/star bread, cinnamon rolls, bagels and
 * cookies don't. Mirrors isLoafProduct() in src/app/logic/loaf-capacity.ts.
 *
 * A day's count = loaves on that day's orders (not cancelled, not failed)
 * + weekly subscriptions due that day. The first week of a subscription is
 * saved both as an order item (isSubscription) and as a subscription row, so
 * order items marked isSubscription are left to the subscription count.
 */
const { addDays, weekdayOf, parseSkipped } = require('./subscriptions.cjs');

const DAILY_LOAF_CAP = 13;
// Must match STARTER_PRODUCT_NAME in src/app/logic/starter-product.ts.
const STARTER_NAME = "bernie's sourdough starter";

/** Is this recipe (or order item with name/category) a sourdough loaf? */
const isLoaf = (recipe) => {
  if (!recipe) return false;
  const name = String(recipe.name || '').toLowerCase().trim();
  if (String(recipe.category || '').toUpperCase() !== 'BREAD') return false;
  if (name === STARTER_NAME) return false;
  if (name.includes('focaccia')) return false;
  if (/\brolls?\b/.test(name)) return false;
  return true;
};

/** Loaves in a list of priced lines / order items. recipesById resolves items missing a category. */
const loafCount = (lines, recipesById = new Map()) => (Array.isArray(lines) ? lines : [])
  .reduce((sum, line) => {
    const recipe = recipesById.get(String(line?.recipeId || '')) || line;
    return sum + (isLoaf(recipe) ? Math.max(0, Number(line?.quantity) || 0) : 0);
  }, 0);

/** Is a weekly subscription due on dateStr? */
const isSubscriptionDue = (sub, dateStr) => {
  if (!sub || !sub.next_bake_date || dateStr < sub.next_bake_date) return false;
  const weekday = Number(sub.pickup_weekday) || weekdayOf(sub.next_bake_date);
  if (weekdayOf(dateStr) !== weekday) return false;
  return !parseSkipped(sub.skipped_dates).includes(dateStr);
};

/**
 * { 'YYYY-MM-DD': loaves } for each date in [from, to] that has any, from
 * plain rows. Pure, so it can be unit-tested.
 */
const countLoavesByDate = ({ orders = [], subscriptions = [], recipesById = new Map(), from, to }) => {
  const counts = {};
  const add = (date, n) => {
    if (n > 0 && date >= from && date <= to) counts[date] = (counts[date] || 0) + n;
  };
  for (const order of orders) {
    if (!order || order.status === 'CANCELLED' || order.payment_status === 'FAILED') continue;
    const items = (Array.isArray(order.items) ? order.items : []).filter(i => !i?.isSubscription);
    add(order.pickup_date, loafCount(items, recipesById));
  }
  for (const sub of subscriptions) {
    if (!sub || sub.status !== 'ACTIVE') continue;
    const recipe = recipesById.get(String(sub.recipe_id || '')) || { name: sub.recipe_name, category: 'BREAD' };
    if (!isLoaf(recipe)) continue;
    for (let date = from; date <= to; date = addDays(date, 1)) {
      if (isSubscriptionDue(sub, date)) add(date, Number(sub.quantity) || 0);
    }
  }
  return counts;
};

/** Loaves already booked per day in [from, to], read from the database. */
const loadLoafCounts = async (supabase, tenantId, from, to) => {
  const [recipesRes, ordersRes, subsRes] = await Promise.all([
    supabase.from('bakery_recipes').select('id, name, category').eq('tenant_id', tenantId),
    supabase.from('bakery_orders').select('pickup_date, items, status, payment_status')
      .eq('tenant_id', tenantId).gte('pickup_date', from).lte('pickup_date', to),
    supabase.from('bakery_subscriptions').select('recipe_id, recipe_name, quantity, next_bake_date, pickup_weekday, skipped_dates, status')
      .eq('tenant_id', tenantId).eq('status', 'ACTIVE')
  ]);
  if (recipesRes.error) throw recipesRes.error;
  if (ordersRes.error) throw ordersRes.error;
  // Subscriptions are optional (older installs may lack the newer columns).
  const subscriptions = subsRes.error ? [] : (subsRes.data || []);
  if (subsRes.error) console.warn('[Loaf cap] subscriptions unavailable:', subsRes.error.message);
  const recipesById = new Map((recipesRes.data || []).map(r => [String(r.id), r]));
  return countLoavesByDate({ orders: ordersRes.data || [], subscriptions, recipesById, from, to });
};

/** "Saturday, December 20" */
const formatDay = (dateStr) => new Date(`${dateStr}T00:00:00Z`)
  .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * The customer-facing problem with adding `adding` loaves on dateStr, or null
 * if it fits.
 */
const capacityProblem = ({ dateStr, booked = 0, adding = 0, cap = DAILY_LOAF_CAP }) => {
  if (adding <= 0 || booked + adding <= cap) return null;
  const left = Math.max(0, cap - booked);
  if (left === 0) {
    return `Our baker's capacity is maxed out for ${formatDay(dateStr)}. Megan can bake ${cap} loaves a day and that day is fully booked. Please choose a later pickup day.`;
  }
  return `Only ${left} loa${left === 1 ? 'f is' : 'ves are'} left for ${formatDay(dateStr)} (Megan can bake ${cap} a day), and your bag has ${adding}. Please choose a later pickup day or remove some loaves.`;
};

module.exports = {
  DAILY_LOAF_CAP,
  isLoaf,
  loafCount,
  isSubscriptionDue,
  countLoavesByDate,
  loadLoafCounts,
  capacityProblem
};
