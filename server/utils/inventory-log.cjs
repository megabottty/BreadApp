/**
 * Ingredient stock with history. Every change to bakery_inventory.current_stock
 * goes through applyStockChanges(), which also writes one bakery_inventory_log
 * row per ingredient, so usage trends and "runs out in ~X days" can be
 * computed later. All amounts are grams (unit conversion happens on the
 * client, in src/app/logic/units.ts).
 *
 * Kinds: 'restock' (bought more), 'receipt' (bought more, from a scanned
 * receipt), 'count' (recounted, set to an exact amount), 'usage' (an order
 * was completed and its ingredients came out of stock).
 */

const INVENTORY = 'bakery_inventory';
const LOG = 'bakery_inventory_log';
const KINDS = new Set(['restock', 'receipt', 'count', 'usage']);
const DAY_MS = 24 * 60 * 60 * 1000;

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The recipe an order item refers to: by id, else by name (exact, then the
 * longest recipe name the item name starts with, e.g. "Cinnamon Roll (4 Pack)").
 * Mirrors findRecipeForItemName in src/app/logic/bakers-math.ts.
 */
function findRecipe(item, recipes) {
  if (item && item.recipeId) {
    const byId = recipes.find(r => String(r.id) === String(item.recipeId));
    if (byId) return byId;
  }
  const name = String((item && item.name) || '');
  const exact = recipes.find(r => r.name === name);
  if (exact) return exact;
  return recipes
    .filter(r => r.name && (name.startsWith(`${r.name} (`) || name.startsWith(`${r.name} + `)))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

/**
 * Grams of each ingredient an order's items use. Each recipe is one item, so
 * an item's usage is ingredient weight × item quantity (packs × pack size).
 * @returns {Map<string, number>}
 */
function orderUsageGrams(items, recipes) {
  const usage = new Map();
  for (const item of items || []) {
    const recipe = findRecipe(item, recipes || []);
    const quantity = Number(item && item.quantity) || 0;
    if (!recipe || quantity <= 0) continue;
    for (const ing of recipe.ingredients || []) {
      const grams = (Number(ing && ing.weight) || 0) * quantity;
      if (!ing || !ing.name || grams <= 0) continue;
      usage.set(ing.name, (usage.get(ing.name) || 0) + grams);
    }
  }
  for (const [name, grams] of usage) usage.set(name, round1(grams));
  return usage;
}

/**
 * Checks a list of stock changes from the client.
 * Each: { ingredient_name, grams, cost? } — grams > 0 for restock/receipt, >= 0 for count.
 */
function cleanChanges(raw, kind) {
  if (!KINDS.has(kind) || kind === 'usage') throw Object.assign(new Error('Unknown stock change'), { status: 400 });
  if (!Array.isArray(raw) || raw.length === 0) throw Object.assign(new Error('Add at least one item.'), { status: 400 });
  if (raw.length > 100) throw Object.assign(new Error('Too many items at once.'), { status: 400 });
  return raw.map((entry) => {
    const name = String((entry && entry.ingredient_name) || '').trim();
    const grams = Number(entry && entry.grams);
    const cost = entry && entry.cost !== undefined && entry.cost !== null && entry.cost !== '' ? Number(entry.cost) : null;
    if (!name || name.length > 120) throw Object.assign(new Error('Every item needs an ingredient name.'), { status: 400 });
    const valid = kind === 'count' ? grams >= 0 : grams > 0;
    if (!Number.isFinite(grams) || !valid || grams > 1e7) {
      throw Object.assign(new Error(`Check the amount for ${name}.`), { status: 400 });
    }
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 100000)) {
      throw Object.assign(new Error(`Check the price for ${name}.`), { status: 400 });
    }
    return { ingredientName: name, grams: round1(grams), cost };
  });
}

/**
 * Applies stock changes and logs them.
 * changes: [{ ingredientName, delta } | { ingredientName, set }] plus optional
 * minThreshold, unitCost (dollars per gram), note.
 * @returns {Promise<object[]>} the updated bakery_inventory rows
 */
async function applyStockChanges(supabase, tenantId, changes, { kind, note = null, sourceOrderId = null, log = true } = {}) {
  if (!changes.length) return [];
  const names = [...new Set(changes.map(c => c.ingredientName))];
  const { data: existing, error: loadError } = await supabase
    .from(INVENTORY).select('*').eq('tenant_id', tenantId).in('ingredient_name', names);
  if (loadError) throw loadError;
  const current = new Map((existing || []).map(row => [row.ingredient_name, row]));

  const now = new Date().toISOString();
  const nextStock = new Map();
  const logRows = [];
  for (const change of changes) {
    const row = current.get(change.ingredientName);
    const before = nextStock.has(change.ingredientName)
      ? nextStock.get(change.ingredientName)
      : Number(row && row.current_stock) || 0;
    const after = round1(change.set !== undefined ? change.set : before + change.delta);
    nextStock.set(change.ingredientName, after);
    const diff = round1(after - before);
    if (log && (diff !== 0 || kind === 'count')) {
      logRows.push({
        tenant_id: tenantId,
        ingredient_name: change.ingredientName,
        change_grams: diff,
        stock_after: after,
        kind,
        note: change.note || note,
        source_order_id: sourceOrderId,
        unit_cost: change.unitCost ?? null,
        created_at: now
      });
    }
  }

  const upserts = names.map((name) => {
    const minThreshold = changes.find(c => c.ingredientName === name && c.minThreshold !== undefined)?.minThreshold;
    return {
      tenant_id: tenantId,
      ingredient_name: name,
      current_stock: nextStock.get(name),
      last_updated: now,
      ...(minThreshold !== undefined ? { min_stock_threshold: minThreshold } : {})
    };
  });
  const { data: saved, error: saveError } = await supabase
    .from(INVENTORY).upsert(upserts, { onConflict: 'tenant_id,ingredient_name' }).select();
  if (saveError) throw saveError;

  if (logRows.length) {
    const { error: logError } = await supabase.from(LOG).insert(logRows);
    // Stock is already right; a missing log table only costs us history.
    if (logError) console.warn('[Inventory] Could not write stock history:', logError.message);
  }
  return saved || [];
}

/** Takes a completed order's ingredients out of stock, once per order. */
async function recordOrderUsage(supabase, tenantId, order) {
  const orderId = order && (order.order_id || order.id);
  if (!orderId) return { skipped: 'no order id' };
  const { data: already, error: checkError } = await supabase
    .from(LOG).select('id').eq('tenant_id', tenantId).eq('source_order_id', orderId).eq('kind', 'usage').limit(1);
  if (checkError) return { skipped: `no history table (${checkError.message})` };
  if (already && already.length) return { skipped: 'already recorded' };

  const { data: recipes, error: recipeError } = await supabase
    .from('bakery_recipes').select('id, name, ingredients').eq('tenant_id', tenantId);
  if (recipeError) throw recipeError;
  const usage = orderUsageGrams(order.items, recipes || []);
  if (usage.size === 0) return { skipped: 'no ingredients' };
  const changes = [...usage].map(([ingredientName, grams]) => ({ ingredientName, delta: -grams }));
  await applyStockChanges(supabase, tenantId, changes, {
    kind: 'usage',
    note: `Order #${orderId}`,
    sourceOrderId: orderId
  });
  return { recorded: usage.size };
}

/** Puts a no-longer-completed order's ingredients back and forgets its usage rows. */
async function reverseOrderUsage(supabase, tenantId, orderId) {
  const { data: rows, error } = await supabase
    .from(LOG).select('id, ingredient_name, change_grams')
    .eq('tenant_id', tenantId).eq('source_order_id', orderId).eq('kind', 'usage');
  if (error || !rows || rows.length === 0) return { reversed: 0 };
  const back = new Map();
  for (const row of rows) back.set(row.ingredient_name, (back.get(row.ingredient_name) || 0) - Number(row.change_grams));
  await applyStockChanges(supabase, tenantId, [...back].map(([ingredientName, delta]) => ({ ingredientName, delta })), { kind: 'usage', log: false });
  await supabase.from(LOG).delete().in('id', rows.map(r => r.id));
  return { reversed: rows.length };
}

/** Monday (UTC) of the week a timestamp falls in, as YYYY-MM-DD. */
function weekStart(iso) {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/**
 * Usage trends per ingredient from log rows and current stock.
 * avgDailyUsage uses the last 30 days of usage (or the history so far, at
 * least 7 days, if it's shorter), so a brand-new log doesn't under-count.
 */
function computeTrends(logRows, inventoryRows, { now = new Date(), days = 90 } = {}) {
  const nowMs = now.getTime();
  const earliest = logRows.reduce((min, r) => Math.min(min, new Date(r.created_at).getTime()), nowMs);
  const windowDays = Math.max(7, Math.min(30, Math.ceil((nowMs - earliest) / DAY_MS)));
  const windowStart = nowMs - windowDays * DAY_MS;

  const weeks = [];
  for (let t = nowMs - (days - 1) * DAY_MS; t <= nowMs; t += 7 * DAY_MS) weeks.push(weekStart(new Date(t).toISOString()));
  const lastWeek = weekStart(now.toISOString());
  if (weeks[weeks.length - 1] !== lastWeek) weeks.push(lastWeek);
  const weekList = [...new Set(weeks)];

  const byName = new Map();
  const entry = (name) => {
    if (!byName.has(name)) {
      byName.set(name, {
        ingredientName: name,
        stock: 0,
        minThreshold: 0,
        recentUsage: 0,
        weekly: weekList.map(week => ({ week, used: 0, added: 0 }))
      });
    }
    return byName.get(name);
  };
  for (const row of inventoryRows || []) {
    const e = entry(row.ingredient_name);
    e.stock = Number(row.current_stock) || 0;
    e.minThreshold = Number(row.min_stock_threshold) || 0;
  }
  for (const row of logRows || []) {
    const e = entry(row.ingredient_name);
    const change = Number(row.change_grams) || 0;
    const bucket = e.weekly.find(w => w.week === weekStart(row.created_at));
    if (row.kind === 'usage' && change < 0) {
      if (bucket) bucket.used = round1(bucket.used - change);
      if (new Date(row.created_at).getTime() >= windowStart) e.recentUsage -= change;
    } else if ((row.kind === 'restock' || row.kind === 'receipt') && change > 0 && bucket) {
      bucket.added = round1(bucket.added + change);
    }
  }

  const items = [...byName.values()].map((e) => {
    const avgDailyUsage = round1(e.recentUsage / windowDays);
    const daysLeft = avgDailyUsage > 0 ? Math.max(0, Math.floor(e.stock / avgDailyUsage)) : null;
    const { recentUsage, ...rest } = e; // eslint-disable-line no-unused-vars
    return {
      ...rest,
      avgDailyUsage,
      daysLeft,
      runOutDate: daysLeft === null ? null : new Date(nowMs + daysLeft * DAY_MS).toISOString().slice(0, 10)
    };
  });
  items.sort((a, b) => {
    if (a.daysLeft === null && b.daysLeft === null) return a.ingredientName.localeCompare(b.ingredientName);
    if (a.daysLeft === null) return 1;
    if (b.daysLeft === null) return -1;
    return a.daysLeft - b.daysLeft;
  });
  return { windowDays, weeks: weekList, items };
}

async function loadTrends(supabase, tenantId, days = 90) {
  const since = new Date(Date.now() - days * DAY_MS).toISOString();
  const [{ data: logRows, error: logError }, { data: inventoryRows, error: invError }] = await Promise.all([
    supabase.from(LOG).select('ingredient_name, change_grams, kind, created_at')
      .eq('tenant_id', tenantId).gte('created_at', since).order('created_at', { ascending: true }).limit(20000),
    supabase.from(INVENTORY).select('ingredient_name, current_stock, min_stock_threshold').eq('tenant_id', tenantId)
  ]);
  if (invError) throw invError;
  if (logError) console.warn('[Inventory] No stock history yet:', logError.message);
  return computeTrends(logRows || [], inventoryRows || [], { days });
}

module.exports = {
  KINDS,
  findRecipe,
  orderUsageGrams,
  cleanChanges,
  applyStockChanges,
  recordOrderUsage,
  reverseOrderUsage,
  weekStart,
  computeTrends,
  loadTrends
};
