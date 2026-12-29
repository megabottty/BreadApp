/**
 * Demand forecast: how many of each product the bakery will likely sell on
 * each of the next N days, from recent orders. Pure functions (no database),
 * unit-tested in forecast.spec.cjs; GET /api/orders/analytics/forecast loads
 * the rows and saves what buildForecast returns.
 *
 * How it works:
 *   - History = the last LOOKBACK_DAYS days (or since the bakery's first
 *     order, if that's more recent), ending yesterday. Cancelled orders don't
 *     count. Each order counts on its bake day (pickup_date), else the day it
 *     was placed, in Denver.
 *   - Base rate = units sold on that weekday / the number of open days with
 *     that weekday in the window. Days with no sales count as zero; closed
 *     days don't count at all.
 *   - Trend = the last 14 days vs. the 14 before, clamped to 0.75-1.25.
 *   - A closed day forecasts nothing new. Every day is at least what's
 *     already booked for it (orders + weekly subscriptions).
 *   - Daily numbers are whole items, rounded so the running total stays
 *     right: 0.4 a day comes out as 0,1,0,1,0,... not 0 forever.
 *   - Revenue = items x what each item actually sold for recently (pack
 *     prices, discounts and all; no tax or card fees), else the menu price.
 */
const { addDays, weekdayOf, parseSkipped } = require('./subscriptions.cjs');

const LOOKBACK_DAYS = 56;
const TREND_DAYS = 14;
const TREND_MIN = 0.75;
const TREND_MAX = 1.25;
const MAX_HORIZON = 90;

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const isDateStr = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The calendar day of a timestamp in Denver, 'YYYY-MM-DD'. */
const denverDay = (timestamp) => {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(d);
};

/** The day an order's bread is baked/handed over. */
const bakeDayOf = (order) => {
  if (isDateStr(order.pickup_date)) return order.pickup_date;
  if (typeof order.pickup_date === 'string' && isDateStr(order.pickup_date.slice(0, 10))) return order.pickup_date.slice(0, 10);
  return order.created_at ? denverDay(order.created_at) : null;
};

/** Days in [from, to], inclusive. */
const daysBetween = (from, to) => {
  const out = [];
  for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) out.push(d);
  return out;
};

const itemKey = (item) => (item.recipeId ? String(item.recipeId) : `name:${item.name || 'Item'}`);

/**
 * What each item on an order sold for. Server-priced items carry lineTotal;
 * older ones get the order's pre-tax amount split by item count.
 */
const itemRevenues = (order) => {
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.every(i => i.lineTotal !== undefined && i.lineTotal !== null && Number.isFinite(Number(i.lineTotal)))) {
    const discount = Number(order.discount_applied) || 0;
    const gross = items.reduce((s, i) => s + Number(i.lineTotal), 0);
    const share = gross > 0 ? Math.max(0, gross - discount) / gross : 0;
    return items.map(i => Number(i.lineTotal) * share);
  }
  const preTax = Number(order.subtotal) > 0
    ? Number(order.subtotal) - (Number(order.discount_applied) || 0)
    : (Number(order.total_price) || 0) - (Number(order.tax_amount) || 0) - (Number(order.processing_fee) || 0);
  const units = items.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
  return items.map(i => (units > 0 ? Math.max(0, preTax) * (Number(i.quantity) || 0) / units : 0));
};

/** Items per pack for a subscription row: the pack named in recipe_name, else 1. */
const subscriptionPackSize = (sub, recipe) => {
  const packs = recipe && Array.isArray(recipe.pack_options) ? recipe.pack_options : [];
  const name = String(sub.recipe_name || '').toLowerCase();
  const pack = packs
    .filter(p => p && p.label && name.includes(String(p.label).toLowerCase()))
    .sort((a, b) => String(b.label).length - String(a.label).length)[0];
  if (pack) return Number(pack.size) || 1;
  const m = name.match(/\((\d+)\s*pack\)/);
  return m ? Number(m[1]) : 1;
};

/** Bake dates for a weekly subscription within [from, to]. */
const subscriptionDates = (sub, from, to) => {
  if (!isDateStr(sub.next_bake_date)) return [];
  const skipped = new Set(parseSkipped(sub.skipped_dates));
  let d = sub.next_bake_date;
  while (d < from) d = addDays(d, 7);
  const out = [];
  for (; d <= to; d = addDays(d, 7)) if (!skipped.has(d)) out.push(d);
  return out;
};

/**
 * Whole-number daily values whose running total tracks the fractional one.
 * [0.4, 0.4, 0.4, 0.4, 0.4] -> [0, 1, 0, 1, 0].
 */
const cumulativeRound = (values) => {
  let exact = 0;
  let emitted = 0;
  return values.map(v => {
    exact += Math.max(0, v);
    const target = Math.round(exact);
    const out = target - emitted;
    emitted = target;
    return out;
  });
};

/**
 * orders: bakery_orders rows (items, status, pickup_date, created_at, totals).
 * recipes: bakery_recipes rows (id, name, price, pack_options).
 * subscriptions: active bakery_subscriptions rows.
 * firstOrderDay: the bakery's first-ever bake day ('YYYY-MM-DD'), or null.
 * Returns { items, trendFactor, confidenceScore, startDate, endDate }.
 */
const buildForecast = ({
  orders = [],
  recipes = [],
  subscriptions = [],
  closedDates = [],
  today,
  horizonDays = 30,
  firstOrderDay = null
}) => {
  const horizon = clamp(Math.floor(Number(horizonDays)) || 30, 1, MAX_HORIZON);
  const closed = new Set(Array.isArray(closedDates) ? closedDates : []);
  const recipesById = new Map(recipes.map(r => [String(r.id), r]));
  const yesterday = addDays(today, -1);
  let windowStart = addDays(today, -LOOKBACK_DAYS);
  if (isDateStr(firstOrderDay) && firstOrderDay > windowStart) windowStart = firstOrderDay;
  const horizonDates = daysBetween(today, addDays(today, horizon - 1));
  const horizonEnd = horizonDates[horizonDates.length - 1];

  // Per product: name, sales by day (history), booked by day (horizon), revenue.
  const products = new Map();
  const productFor = (key, name, recipeId) => {
    if (!products.has(key)) {
      products.set(key, { key, recipeId, name, sold: new Map(), booked: new Map(), units: 0, revenue: 0 });
    }
    return products.get(key);
  };
  const bump = (map, day, n) => map.set(day, (map.get(day) || 0) + n);

  for (const order of orders) {
    if (!order || order.status === 'CANCELLED') continue;
    const day = bakeDayOf(order);
    if (!day) continue;
    const inHistory = day >= windowStart && day <= yesterday;
    const inHorizon = day >= today && day <= horizonEnd;
    if (!inHistory && !inHorizon) continue;
    const items = Array.isArray(order.items) ? order.items : [];
    const revenues = itemRevenues(order);
    items.forEach((item, idx) => {
      const units = Number(item.quantity) || 0;
      if (units <= 0) return;
      const key = itemKey(item);
      const recipe = item.recipeId ? recipesById.get(String(item.recipeId)) : null;
      const p = productFor(key, recipe ? recipe.name : (item.name || 'Item'), item.recipeId || null);
      if (inHistory) {
        bump(p.sold, day, units);
        p.units += units;
        p.revenue += revenues[idx] || 0;
      } else {
        bump(p.booked, day, units);
      }
    });
  }

  for (const sub of subscriptions) {
    if (!sub || (sub.status && sub.status !== 'ACTIVE')) continue;
    const recipe = sub.recipe_id ? recipesById.get(String(sub.recipe_id)) : null;
    const units = (Number(sub.quantity) || 0) * subscriptionPackSize(sub, recipe);
    if (units <= 0) continue;
    const key = sub.recipe_id ? String(sub.recipe_id) : `name:${sub.recipe_name}`;
    const p = productFor(key, recipe ? recipe.name : sub.recipe_name, sub.recipe_id || null);
    for (const d of subscriptionDates(sub, today, horizonEnd)) bump(p.booked, d, units);
  }

  // Open days in the history window, by weekday (the averaging denominators).
  const historyDays = windowStart <= yesterday ? daysBetween(windowStart, yesterday).filter(d => !closed.has(d)) : [];
  const openByWeekday = Array(7).fill(0);
  historyDays.forEach(d => { openByWeekday[weekdayOf(d)]++; });

  // Trend: all products, last TREND_DAYS vs. the TREND_DAYS before.
  const recentFrom = addDays(today, -TREND_DAYS);
  const priorFrom = addDays(today, -2 * TREND_DAYS);
  let recent = 0;
  let prior = 0;
  for (const p of products.values()) {
    for (const [d, n] of p.sold) {
      if (d >= recentFrom) recent += n;
      else if (d >= priorFrom) prior += n;
    }
  }
  const hasTwoPeriods = windowStart <= priorFrom;
  const trendFactor = hasTwoPeriods && prior > 0 ? clamp(recent / prior, TREND_MIN, TREND_MAX) : 1;

  const coverage = clamp(historyDays.length / LOOKBACK_DAYS, 0, 1);
  const confidenceScore = Math.round((0.4 + coverage * 0.5) * 100);

  const items = [];
  for (const p of products.values()) {
    const soldByWeekday = Array(7).fill(0);
    for (const [d, n] of p.sold) soldByWeekday[weekdayOf(d)] += n;
    const rate = (wd) => (openByWeekday[wd] > 0 ? soldByWeekday[wd] / openByWeekday[wd] : 0);

    const floors = horizonDates.map(d => p.booked.get(d) || 0);
    const extras = horizonDates.map((d, i) => {
      if (closed.has(d)) return 0;
      return Math.max(0, rate(weekdayOf(d)) * trendFactor - floors[i]);
    });
    const rounded = cumulativeRound(extras);

    const recipe = p.recipeId ? recipesById.get(String(p.recipeId)) : null;
    const perItem = p.units > 0 ? p.revenue / p.units : (Number(recipe && recipe.price) || 0);

    horizonDates.forEach((d, i) => {
      const units = floors[i] + rounded[i];
      if (units <= 0) return;
      items.push({
        forecast_date: d,
        recipe_id: p.recipeId,
        recipe_name: p.name,
        forecast_units: units,
        forecast_revenue: roundMoney(units * perItem),
        order_source: 'ALL',
        confidence_score: confidenceScore
      });
    });
  }
  items.sort((a, b) => a.forecast_date.localeCompare(b.forecast_date) || a.recipe_name.localeCompare(b.recipe_name));

  return { items, trendFactor, confidenceScore, startDate: today, endDate: horizonEnd, horizonDays: horizon, historyStart: windowStart };
};

module.exports = {
  buildForecast,
  bakeDayOf,
  cumulativeRound,
  itemRevenues,
  subscriptionPackSize,
  subscriptionDates,
  LOOKBACK_DAYS,
  MAX_HORIZON
};
