const express = require('express');
const router = express.Router();
const { createClient } = require('@supabase/supabase-js');
const { externalizeRecipeImages } = require('../utils/image-storage.cjs');
const { searchFoods } = require('../utils/usda.cjs');
const pantry = require('../utils/pantry.cjs');
const ssrCache = require('../utils/ssr-cache.cjs');
const { requireCustomer, requireBaker, isBakerOf, optionalUser, bakerTenantOf } = require('../utils/auth.cjs');
const pricing = require('../utils/checkout-pricing.cjs');
const venmo = require('../utils/venmo.cjs');
const reviewLink = require('../utils/review-link.cjs');
const { normalizePhone } = require('../utils/phone.cjs');
const bakerNotify = require('../utils/baker-notify.cjs');
const push = require('../utils/push.cjs');
const inventoryLog = require('../utils/inventory-log.cjs');
const receiptScan = require('../utils/receipt-scan.cjs');
const subscriptions = require('../utils/subscriptions.cjs');
const loafCapacity = require('../utils/loaf-capacity.cjs');
const notificationPrefs = require('../utils/notification-prefs.cjs');
const orderNotify = require('../utils/order-notify.cjs');

// Stripe is only needed here to credit a skipped subscription week.
const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecret.startsWith('sk_') ? require('stripe')(stripeSecret) : null;

// Initialize Supabase Client
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('MISSING SUPABASE CONFIG: Check your environment variables!');
} else if (!process.env.SUPABASE_SERVICE_KEY) {
  console.warn('SUPABASE_SERVICE_KEY not set. Using SUPABASE_KEY which may be blocked by RLS policies.');
}

const supabase = (supabaseUrl && supabaseKey)
  ? createClient(supabaseUrl, supabaseKey)
  : null;

const toDateString = (date) => date.toISOString().split('T')[0];

// Any successful write here (recipes, tenant info, reviews, promos, ...) may
// change what the public storefront shows, so drop the cached SSR HTML.
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    res.on('finish', () => {
      if (res.statusCode < 400) ssrCache.invalidate();
    });
  }
  next();
});

// Map a bakery_recipes row (snake_case) to the frontend Recipe shape (camelCase).
// Used by both GET and POST so a freshly saved recipe looks identical to a loaded one.
const formatRecipeRow = (recipe) => ({
  id: recipe.id,
  name: recipe.name,
  category: recipe.category,
  price: recipe.price,
  description: recipe.description,
  trueHydration: recipe.true_hydration,
  flavorProfile: recipe.flavor_profile,
  isHidden: recipe.is_hidden,
  ingredients: recipe.ingredients,
  images: recipe.images,
  available_addons: recipe.available_addons,
  sku: recipe.sku,
  barcode: recipe.barcode,
  product_type: recipe.product_type,
  prepTimeMinutes: recipe.prep_time_minutes,
  bakeTimeMinutes: recipe.bake_time_minutes,
  servingSizeGrams: recipe.serving_size_grams,
  itemWeightGrams: recipe.item_weight_grams,
  packOptions: Array.isArray(recipe.pack_options) ? recipe.pack_options : [],
  createdAt: recipe.created_at
});

// Normalize admin-entered pack options ({label,size,price}) into the stored shape.
// Drops invalid rows and de-duplicates by size so the cart never sees two "6-pack"s.
const sanitizePackOptions = (input) => {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of input) {
    const size = Number(raw?.size);
    const price = Number(raw?.price);
    if (!(size > 0) || !(price >= 0)) continue;
    const id = size === 1 ? 'single' : `${size}-pack`;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      label: String(raw.label || '').trim() || (size === 1 ? 'Single' : `${size} Pack`),
      size,
      price,
      ...(raw.allowTwoFlavors === true && size >= 2 && size % 2 === 0 ? { allowTwoFlavors: true } : {})
    });
  }
  return result;
};

const sumQuantities = (items = []) => items.reduce((sum, item) => sum + (item.quantity || 0), 0);

const allocateItemRevenue = (order, item, totalUnits) => {
  if (!totalUnits) return 0;
  return (order.total_price || 0) * ((item.quantity || 0) / totalUnits);
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// Tenant columns anyone may read (the storefront needs these).
const PUBLIC_TENANT_COLUMNS = 'id, name, slug, business_type, description, logo_url, primary_color, secondary_color, '
  + 'oven_capacity, default_bake_temp, default_bake_time, default_steam_time, address, phone, email, onboarding_completed, closed_dates';
// Extra columns the bakery's own baker sees in the dashboard. Never twilio_config.
const BAKER_TENANT_COLUMNS = PUBLIC_TENANT_COLUMNS
  + ', stripe_account_id, subscription_status, subscription_plan, subscription_id, notification_settings, created_at';
// What the dashboard/setup wizard may change through PATCH /info. stripe_account_id
// is set only by the server after Stripe confirms; notification_settings has its own route.
const EDITABLE_TENANT_COLUMNS = ['name', 'business_type', 'description', 'logo_url', 'primary_color', 'secondary_color',
  'oven_capacity', 'default_bake_temp', 'default_bake_time', 'default_steam_time', 'address', 'phone', 'email',
  'onboarding_completed', 'subscription_plan', 'subscription_id', 'subscription_status', 'closed_dates'];

/** Closed days: unique 'YYYY-MM-DD' strings from today on, sorted, at most two years' worth. */
const sanitizeClosedDates = (input) => {
  if (!Array.isArray(input)) return [];
  const today = subscriptions.todayInDenver();
  const valid = input.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= today);
  return [...new Set(valid)].sort().slice(0, 730);
};

// Until closed_dates is added to the database (supabase_schema.sql), read without it.
const withoutClosedDates = (columns) => columns.replace(', closed_dates', '');
// Postgres (select) and PostgREST (update) codes for "no such column".
const MISSING_COLUMN = new Set(['42703', 'PGRST204']);

// Middleware to extract tenant_id from headers
const tenantMiddleware = async (req, res, next) => {
  if (req.url === '/register-bakery' || req.method === 'OPTIONS') {
    return next();
  }

  const tenantSlug = req.headers['x-tenant-slug'];
  if (!tenantSlug) {
    // Reading the storefront profile needs to know which bakery; saving
    // (PATCH /info) uses the signed-in baker's own bakery instead.
    if (req.url === '/info' && req.method === 'GET') {
      return res.status(400).json({ error: 'x-tenant-slug header is required for /info' });
    }
    console.warn(`[Tenant Middleware] Missing x-tenant-slug header for ${req.method} ${req.originalUrl}`);
    req.tenantId = null;
    return next();
  }

  try {
    const { data: tenant, error } = await supabase
      .from('bakery_tenants')
      .select('id, slug')
      .eq('slug', tenantSlug)
      .single();

    if (error || !tenant) {
      if (tenantSlug !== 'thedailydough') {
        console.warn(`[Tenant Middleware] Bakery not found for slug: "${tenantSlug}". Ensure the bakery is registered.`);
      }

      // If it's the /info route, we want to return the 404 with a specific message
      if (req.url === '/info') {
        return res.status(404).json({ error: 'Bakery not found' });
      }

      // For other routes, we might want to continue but with null tenantId
      // OR return 404. Given current logic, we return 404.
      return res.status(404).json({ error: 'Bakery not found' });
    }

    req.tenantId = tenant.id;
    console.log(`[Tenant Middleware] Identified tenant: ${tenant.slug} (${tenant.id}) for ${req.method} ${req.originalUrl}`);
    next();
  } catch (err) {
    res.status(500).json({ error: 'Tenant lookup failed' });
  }
};

router.use(tenantMiddleware);

// POST: Place a new order
router.post('/', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) return res.status(400).json({ error: 'Bakery not identified' });
  let orderData = req.body || {};

  try {
    // The baker's own till/dashboard sends a complete order (it may record a
    // payment). A storefront pay-at-pickup order sends only what's in the bag;
    // the server prices it, picks the ID, and it's always unpaid + pending.
    const fromBaker = await isBakerOf(supabase, req, req.tenantId);
    if (!fromBaker) {
      const user = await optionalUser(supabase, req);
      const quote = await pricing.quoteCheckout(supabase, req.tenantId, orderData, {
        customerId: user ? user.id : null,
        normalizePhone
      });
      if (quote.hasSubscription) {
        return res.status(400).json({ error: 'Weekly subscriptions are paid by card. Please choose card payment.' });
      }
      // Pay later, by Venmo or at pickup (cash, or card + fee in person).
      const payLater = req.body && req.body.paymentMethod === 'VENMO' ? 'VENMO' : 'PICKUP';
      orderData = {
        id: quote.orderId,
        customerId: user ? user.id : 'guest',
        customerName: quote.customer.name,
        customerPhone: quote.customer.phone,
        customerEmail: quote.customer.email,
        notificationPreference: quote.customer.notificationPreference,
        type: 'PICKUP',
        status: 'PENDING',
        paymentStatus: 'PENDING',
        orderSource: 'ONLINE',
        pickupDate: quote.pickupDate,
        items: pricing.toOrderItems(quote.lines),
        notes: quote.customer.notes,
        totalPrice: quote.total,
        subtotal: quote.subtotal,
        taxAmount: quote.tax,
        paymentMethod: { type: payLater },
        promoCode: quote.promo ? quote.promo.code : null,
        discountApplied: quote.discount
      };
    }
    console.log('[Orders] Saving order', orderData.id, fromBaker ? '(baker)' : '(storefront)');
    const buildOrderInsert = (includeNotificationFields = true) => ({
      tenant_id: req.tenantId,
      order_id: orderData.id,
      customer_name: orderData.customerName,
      customer_phone: orderData.customerPhone,
      // Newer columns, left off on retry if the database doesn't have them yet.
      ...(includeNotificationFields ? {
        customer_email: orderData.customerEmail,
        notification_preference: orderData.notificationPreference,
        ...(orderData.taxAmount !== undefined ? { subtotal: orderData.subtotal, tax_amount: orderData.taxAmount } : {})
      } : {}),
      customer_id: orderData.customerId,
      total_price: orderData.totalPrice,
      fulfillment_type: orderData.type,
      items: orderData.items,
      notes: orderData.notes,
      pickup_date: orderData.pickupDate,
      order_source: orderData.orderSource || 'ONLINE',
      status: orderData.status || 'PENDING',
      payment_status: orderData.paymentStatus || 'PENDING',
      table_number: orderData.tableNumber,
      promo_code: orderData.promoCode,
      discount_applied: orderData.discountApplied,
      payment_method: orderData.paymentMethod
    });

    const insertOrder = async (includeNotificationFields = true) => (
      supabase
        .from('bakery_orders')
        .insert([buildOrderInsert(includeNotificationFields)])
        .select()
    );

    let { data, error } = await insertOrder(true);

    if (error && error.code === 'PGRST204') {
      console.warn('[Supabase Warning] Missing customer_email/notification_preference columns. Retrying insert without them.');
      ({ data, error } = await insertOrder(false));
    }

    if (error && error.code === '23505' && !fromBaker) {
      // Same checkout attempt sent twice (double tap / retry): it's already placed.
      const { data: already } = await supabase.from('bakery_orders').select('*')
        .eq('tenant_id', req.tenantId).eq('order_id', orderData.id).maybeSingle();
      if (already) return res.status(200).json({ message: 'Order already placed', order: already, orderId: orderData.id, duplicate: true });
    }
    if (error) {
      console.error('[Supabase Error] Order Insert Failed:', error.message, error.details);
      throw error;
    }

    // Walk-in/POS sales are saved already completed: take their ingredients out of stock now.
    if (fromBaker && orderData.status === 'COMPLETED' && data && data[0]) {
      inventoryLog.recordOrderUsage(supabase, req.tenantId, data[0])
        .catch(err => console.warn('[Inventory] usage failed:', err.message));
    }

    // Tell the baker (text/email/push per her settings); never blocks the order.
    // No push for orders she typed in herself.
    bakerNotify.notifyBaker(supabase, req.tenantId, 'newOrder', {
      subject: `New order #${orderData.id} from ${orderData.customerName || 'a customer'}`,
      url: '/manage-orders',
      skipPush: fromBaker,
      text: bakerNotify.newOrderText({
        orderId: orderData.id,
        customerName: orderData.customerName,
        items: orderData.items,
        pickupDate: orderData.pickupDate,
        total: orderData.totalPrice,
        paid: orderData.paymentStatus === 'PAID',
        method: orderData.paymentMethod && orderData.paymentMethod.type
      })
    }).catch(err => console.warn('[BakerNotify] newOrder failed:', err.message));

    // Remember how a signed-in customer wants order updates (never for guests).
    await notificationPrefs.seedFromCheckout(supabase, req.tenantId, orderData.customerId, {
      phone: orderData.customerPhone,
      email: orderData.customerEmail,
      notificationPreference: orderData.notificationPreference
    });

    // Customer confirmation (text/email per their choice) and the baker's
    // order email. Failures are logged, never fail the order.
    const notifyOrder = { ...orderData };
    if (!fromBaker) {
      orderNotify.sendCustomerConfirmation(notifyOrder)
        .catch(err => console.error('[OrderNotify] customer confirmation failed:', err.message));
    }
    orderNotify.sendBakerOrderEmail(supabase, req.tenantId, notifyOrder)
      .catch(err => console.error('[OrderNotify] baker email failed:', err.message));

    res.status(201).json({
      message: 'Order saved to the cloud! ☁️🥖',
      order: data[0],
      orderId: orderData.id,
      totalPrice: orderData.totalPrice,
      ...(orderData.paymentMethod && orderData.paymentMethod.type === 'VENMO' ? {
        venmoHandle: venmo.venmoHandle(),
        venmoUrl: venmo.venmoPayUrl(orderData.totalPrice, orderData.id)
      } : {})
    });
  } catch (error) {
    if (error instanceof pricing.CheckoutError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Error saving order:', error.message);
    res.status(500).json({ error: 'Failed to save order to database' });
  }
});

// --- NEW RECIPE ROUTES ---

// GET: All recipes
/**
 * Loaves already booked per pickup day, for the storefront's day picker.
 * Counts only (no customer data). ?from=YYYY-MM-DD&to=YYYY-MM-DD, at most ~4 months.
 */
router.get('/pickup-capacity', async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  if (!req.tenantId) return res.status(400).json({ error: 'Tenant not identified' });
  const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const today = subscriptions.todayInDenver();
  const from = isDate(req.query.from) ? req.query.from : today;
  const maxTo = subscriptions.addDays(from, 130);
  let to = isDate(req.query.to) ? req.query.to : subscriptions.addDays(from, 60);
  if (to > maxTo) to = maxTo;
  if (to < from) return res.status(400).json({ error: 'to must be on or after from' });
  try {
    const counts = await loafCapacity.loadLoafCounts(supabase, req.tenantId, from, to);
    res.set('Cache-Control', 'no-store');
    res.json({ cap: loafCapacity.DAILY_LOAF_CAP, counts });
  } catch (error) {
    console.error('[Loaf cap] counts failed:', error.message);
    res.status(500).json({ error: 'Could not load pickup availability' });
  }
});

router.get('/recipes', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    let query = supabase.from('bakery_recipes').select('*');
    if (req.tenantId) {
      query = query.eq('tenant_id', req.tenantId);
    } else {
      console.warn('[Supabase Warning] Recipes requested but tenantId is missing from request.');
      return res.status(400).json({ error: 'Tenant not identified' });
    }

    let { data, error } = await query;
    if (error && error.message.includes('tenant_id') && error.message.includes('does not exist')) {
      console.warn('[Supabase Warning] bakery_recipes.tenant_id is missing. Falling back to global recipe query.');
      ({ data, error } = await supabase.from('bakery_recipes').select('*'));
    }

    if (error) {
      console.error('[Supabase Error] Fetch Recipes Failed:', error.message);
      const isMissingTable =
        error.code === 'PGRST205' ||
        (error.message.includes('relation') && error.message.includes('bakery_recipes')) ||
        (error.message.includes('Could not find the table') && error.message.includes('bakery_recipes'));
      if (isMissingTable) {
        // Older databases may not have the recipes table yet. Keep POS usable instead of hard-failing.
        return res.json([]);
      }
      throw error;
    }

    // Hidden products are the baker's drafts: only the signed-in baker sees them.
    const showHidden = await isBakerOf(supabase, req, req.tenantId);
    const formattedRecipes = data
      .filter((row) => showHidden || !row.is_hidden)
      .map(formatRecipeRow);

    res.json(formattedRecipes);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch recipes' });
  }
});

// GET: Ingredient nutrition search (proxies USDA FoodData Central so the
// browser never calls it directly — avoids CSP/CORS failures and keeps the key
// server-side). No tenant required; results are the same for everyone.
router.get('/ingredients/search', requireBaker(supabase), async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2 || q.length > 80) {
    return res.status(400).json({ error: 'Search term must be between 2 and 80 characters' });
  }

  try {
    const foods = await searchFoods(q, { pageSize: 10 });
    res.set('Cache-Control', 'public, max-age=3600');
    // name/nutrition first so this stays a structural superset of the old
    // shape; brandName/packageWeight/fdcId let a Branded-food pick pre-fill
    // the recipe row's package price/weight (parsed client-side).
    res.json(foods.map(({ name, nutrition, brandName, packageWeight, fdcId }) => ({ name, nutrition, brandName, packageWeight, fdcId })));
  } catch (error) {
    if (error.status === 429) {
      return res.status(429).json({ error: 'Ingredient search is rate limited right now. Please try again in a minute.' });
    }
    console.error('[USDA] Ingredient search failed:', error.message);
    res.status(502).json({ error: 'Ingredient lookup is temporarily unavailable' });
  }
});

// GET/POST /ingredients/costs below are DEPRECATED in favor of
// GET/PUT /ingredients/pantry, which read/write the same table and columns
// but return the pantry's full shape (units, density, nutrition) rather
// than just price/weight. Kept working so a stale cached browser bundle
// doesn't break; new frontend code should use /ingredients/pantry.

// GET: Ingredient cost defaults
router.get('/ingredients/costs', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  try {
    const { data, error } = await supabase
      .from('bakery_ingredient_costs')
      .select('*')
      .eq('tenant_id', req.tenantId);

    if (error) {
      console.error('[Supabase Error] Fetch Ingredient Costs Failed:', error.message);
      return res.status(500).json({ error: 'Failed to fetch ingredient costs', details: error.message });
    }

    const formatted = (data || []).map(item => ({
      name: item.name,
      bulkPrice: item.bulk_price,
      bulkWeight: item.bulk_weight,
      costPerUnit: item.cost_per_unit,
      updatedAt: item.updated_at
    }));

    res.json(formatted);
  } catch (error) {
    console.error('Error fetching ingredient costs:', error);
    res.status(500).json({ error: 'Failed to fetch ingredient costs' });
  }
});

// POST: Upsert ingredient cost defaults
router.post('/ingredients/costs', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  const costs = Array.isArray(req.body) ? req.body : [];
  if (costs.length === 0) {
    return res.status(400).json({ error: 'No ingredient costs provided' });
  }

  const payload = costs
    .filter(item => item?.name)
    .map(item => ({
      tenant_id: req.tenantId,
      name: item.name,
      bulk_price: item.bulkPrice ?? null,
      bulk_weight: item.bulkWeight ?? null,
      cost_per_unit: item.costPerUnit ?? null,
      updated_at: new Date().toISOString()
    }));

  if (payload.length === 0) {
    return res.status(400).json({ error: 'No valid ingredient costs provided' });
  }

  try {
    const { data, error } = await supabase
      .from('bakery_ingredient_costs')
      .upsert(payload, { onConflict: 'tenant_id,name' })
      .select();

    if (error) {
      console.error('[Supabase Error] Upsert Ingredient Costs Failed:', error.message);
      return res.status(500).json({ error: 'Failed to save ingredient costs', details: error.message });
    }

    res.json({ updated: data?.length || 0 });
  } catch (error) {
    console.error('Error saving ingredient costs:', error);
    res.status(500).json({ error: 'Failed to save ingredient costs' });
  }
});

// GET: The baker's pantry -- every ingredient she's priced, with its unit,
// density and nutrition. Active (non-archived) items only.
router.get('/ingredients/pantry', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  try {
    const items = await pantry.listPantryItems(supabase, req.tenantId);
    res.json(items);
  } catch (error) {
    console.error('[Pantry] Failed to list pantry items:', error.message);
    res.status(500).json({ error: 'Failed to fetch pantry', details: error.message });
  }
});

// PUT: Create or merge one pantry item by name. Single-item, not a batch
// upsert -- see the comment on savePantryItem for why: a batch upsert would
// blank out fields a partial patch didn't mean to touch.
router.put('/ingredients/pantry', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  try {
    const item = await pantry.savePantryItem(supabase, req.tenantId, req.body || {});
    res.json(item);
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('[Pantry] Failed to save pantry item:', error.message);
    res.status(status).json({ error: error.message || 'Failed to save pantry item' });
  }
});

// DELETE: Soft-delete (archive) one pantry item. Never a hard delete -- a
// recipe that still name-matches this ingredient would silently show $0
// cost for it the next time it's opened.
router.delete('/ingredients/pantry/:id', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  try {
    await pantry.archivePantryItem(supabase, req.tenantId, req.params.id);
    res.json({ archived: true });
  } catch (error) {
    console.error('[Pantry] Failed to archive pantry item:', error.message);
    res.status(500).json({ error: 'Failed to archive pantry item', details: error.message });
  }
});

// GET: Bakery Info
router.get('/info', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    console.warn('[Supabase Warning] Bakery info requested but tenantId is missing from request.');
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  try {
    // Everyone gets the storefront profile; only the signed-in baker of this
    // bakery also gets billing/notification settings. Twilio config never leaves the server.
    const fromBaker = await isBakerOf(supabase, req, req.tenantId);
    const columns = fromBaker ? BAKER_TENANT_COLUMNS : PUBLIC_TENANT_COLUMNS;
    let { data, error } = await supabase.from('bakery_tenants').select(columns).eq('id', req.tenantId).single();
    if (error && MISSING_COLUMN.has(error.code)) {
      ({ data, error } = await supabase.from('bakery_tenants').select(withoutClosedDates(columns)).eq('id', req.tenantId).single());
    }

    if (error) throw error;
    res.set('Cache-Control', fromBaker ? 'private, no-store' : 'public, max-age=60');
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch bakery info' });
  }
});

// PATCH: Update Bakery Info (Branding, Oven, Subscription, etc)
router.patch('/info', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  // The bakery being edited is always the signed-in baker's own.
  const tenantId = req.bakerTenantId;
  if (req.headers['x-tenant-id'] && req.headers['x-tenant-id'] !== tenantId) {
    return res.status(403).json({ error: 'Only the baker can do that' });
  }
  const updates = {};
  for (const key of EDITABLE_TENANT_COLUMNS) {
    if (req.body && req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (updates.closed_dates !== undefined) updates.closed_dates = sanitizeClosedDates(updates.closed_dates);
  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'Nothing to update' });
  }

  try {
    let { data, error } = await supabase
      .from('bakery_tenants')
      .update(updates)
      .eq('id', tenantId)
      .select(BAKER_TENANT_COLUMNS)
      .single();
    if (error && MISSING_COLUMN.has(error.code) && updates.closed_dates === undefined) {
      ({ data, error } = await supabase.from('bakery_tenants').update(updates).eq('id', tenantId)
        .select(withoutClosedDates(BAKER_TENANT_COLUMNS)).single());
    }
    if (error && MISSING_COLUMN.has(error.code) && updates.closed_dates !== undefined) {
      return res.status(400).json({ error: 'Closed days need a one-time database update first (closed_dates column in supabase_schema.sql).' });
    }

    if (error) {
      console.error('[Supabase Error] Bakery Update Failed:', error.message, 'Code:', error.code);
      // Check for missing column error
      if (error.code === '42703') {
        return res.status(400).json({
          error: 'Database schema mismatch',
          message: 'The column "onboarding_completed" is missing. Please run the SQL update command provided.'
        });
      }
      throw error;
    }

    res.json(data);
  } catch (error) {
    console.error('Error updating bakery info:', error.message);
    res.status(500).json({ error: 'Failed to update bakery info' });
  }
});

// POST: Register a new bakery
router.post('/register-bakery', async (req, res) => {
  // Self-serve signup for new bakeries is off unless explicitly enabled.
  if (process.env.ALLOW_BAKERY_SIGNUP !== 'true') {
    return res.status(403).json({ error: 'New bakery sign-ups are closed' });
  }
  if (!supabase) {
    console.error('[Supabase Error] Database connection not configured');
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { name, slug } = req.body;
  if (!name || !slug) {
    console.warn('[Validation Warning] Missing name or slug in registration');
    return res.status(400).json({ error: 'Name and slug are required' });
  }

  try {
    console.log('[Supabase Debug] Registering bakery:', name, 'with slug:', slug);
    const { data, error } = await supabase
      .from('bakery_tenants')
      .insert([{ name, slug }])
      .select()
      .single();

    if (error) {
      console.error('[Supabase Error] Bakery Registration Failed:', error.message, 'Code:', error.code, 'Details:', error.details);

      // Check for missing table error
      if (error.message && error.message.includes("Could not find the table 'public.bakery_tenants'")) {
        return res.status(500).json({
          error: 'Database table missing. Please ensure you have run the latest supabase_schema.sql in your Supabase SQL Editor.'
        });
      }

      if (error.code === '23505') { // Unique violation
        return res.status(400).json({ error: `The slug "${slug}" is already taken. Please choose another one.` });
      }
      return res.status(500).json({ error: error.message || 'Unknown database error' });
    }

    console.log('[Supabase Debug] Bakery registered successfully:', data.id);
    res.status(201).json(data);
  } catch (error) {
    console.error('[Server Error] Unexpected error during bakery registration:', error);
    res.status(500).json({ error: 'An unexpected server error occurred while registering your bakery.' });
  }
});

// POST: Save/Update recipe
router.post('/recipes', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  let recipe = req.body;
  try {
    // Convert any base64 inline photos to hosted Supabase Storage URLs before
    // saving, so the DB/API never has to carry raw image bytes as text.
    recipe = await externalizeRecipeImages(supabase, recipe, { tenantId: req.tenantId || 'shared' });

    console.log('[Supabase Debug] Attempting to save recipe:', recipe.name, 'for tenant:', req.tenantId);
    const { data, error } = await supabase
      .from('bakery_recipes')
      .upsert({
        id: (recipe.id && recipe.id.length > 15) ? recipe.id : undefined,
        tenant_id: req.tenantId,
        name: recipe.name,
        category: recipe.category,
        price: recipe.price,
        description: recipe.description,
        true_hydration: recipe.trueHydration,
        flavor_profile: recipe.flavorProfile,
        is_hidden: recipe.isHidden,
        ingredients: recipe.ingredients,
        images: recipe.images,
        available_addons: recipe.available_addons,
        sku: recipe.sku,
        barcode: recipe.barcode,
        product_type: recipe.productType || 'PHYSICAL',
        prep_time_minutes: recipe.prepTimeMinutes,
        bake_time_minutes: recipe.bakeTimeMinutes,
        serving_size_grams: recipe.servingSizeGrams || 50,
        item_weight_grams: Number(recipe.itemWeightGrams) > 0 ? Math.round(Number(recipe.itemWeightGrams)) : null,
        pack_options: sanitizePackOptions(recipe.packOptions)
      })
      .select();

    if (error) {
      console.error('[Supabase Error] Recipe Upsert Failed:', error.message, error.details);
      return res.status(500).json({ error: 'Failed to save recipe', details: error.message, code: error.code });
    }
    console.log('[Supabase Debug] Recipe saved successfully:', data[0].id);
    res.json(formatRecipeRow(data[0]));
  } catch (error) {
    console.error('Error saving recipe:', error);
    res.status(500).json({ error: 'Failed to save recipe' });
  }
});

// DELETE: Remove a recipe
router.delete('/recipes/:id', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { id } = req.params;
  try {
    console.log('[Supabase Debug] Attempting to delete recipe:', id);
    const { error } = await supabase
      .from('bakery_recipes')
      .delete()
      .eq('id', id)
      .eq('tenant_id', req.bakerTenantId);

    if (error) {
      console.error('[Supabase Error] Recipe Deletion Failed:', error.message);
      throw error;
    }

    console.log('[Supabase Debug] Recipe deleted successfully:', id);
    res.json({ message: 'Recipe deleted successfully', id });
  } catch (error) {
    console.error('Error deleting recipe:', error);
    res.status(500).json({ error: 'Failed to delete recipe' });
  }
});

// --- INVENTORY ROUTES ---

// GET: All inventory for tenant
router.get('/inventory', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }
  try {
    const { data, error } = await supabase
      .from('bakery_inventory')
      .select('*')
      .eq('tenant_id', req.tenantId);

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

// POST: Set one ingredient's stock to an exact amount (logged as a recount).
router.post('/inventory', requireBaker(supabase), async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  if (!req.tenantId) return res.status(400).json({ error: 'Tenant not identified' });
  const { ingredient_name, current_stock, min_stock_threshold } = req.body || {};
  const name = String(ingredient_name || '').trim();
  const stock = Number(current_stock);
  if (!name || !Number.isFinite(stock) || stock < 0) return res.status(400).json({ error: 'Ingredient name and a stock amount are required' });
  try {
    const threshold = Number(min_stock_threshold);
    const [row] = await inventoryLog.applyStockChanges(supabase, req.tenantId, [{
      ingredientName: name,
      set: stock,
      ...(Number.isFinite(threshold) ? { minThreshold: threshold } : {})
    }], { kind: 'count' });
    res.json(row);
  } catch (error) {
    console.error('[Inventory] update failed:', error.message);
    res.status(500).json({ error: 'Failed to update inventory', details: error.message });
  }
});

// POST: Add what was bought ({ items: [{ ingredient_name, grams, cost? }], note? }).
// kind 'receipt' also updates each pantry item's package price and can log one
// INGREDIENTS expense for the receipt total ({ expense: { amount, date, description } }).
router.post('/inventory/restock', requireBaker(supabase), async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  const body = req.body || {};
  const kind = body.kind === 'receipt' ? 'receipt' : 'restock';
  try {
    const items = inventoryLog.cleanChanges(body.items, kind);
    const note = body.note ? String(body.note).slice(0, 200) : null;
    const rows = await inventoryLog.applyStockChanges(supabase, req.tenantId, items.map(item => ({
      ingredientName: item.ingredientName,
      delta: item.grams,
      unitCost: item.cost !== null ? item.cost / item.grams : null
    })), { kind, note });

    // Keep pantry prices current: the package price and size from what was just bought.
    const priced = (Array.isArray(body.items) ? body.items : []).filter(i => i && i.updatePantryPrice && Number(i.cost) > 0 && Number(i.grams) > 0);
    for (const item of priced) {
      try {
        await pantry.savePantryItem(supabase, req.tenantId, {
          name: String(item.ingredient_name).trim(),
          bulkPrice: Number(item.cost),
          bulkWeight: Number(item.grams),
          ...(Number(item.packAmount) > 0 && item.packUnit ? { packSize: Number(item.packAmount), packUnit: item.packUnit } : {})
        });
      } catch (err) {
        console.warn('[Inventory] pantry price update failed for', item.ingredient_name, err.message);
      }
    }

    let expense = null;
    const exp = body.expense;
    if (exp && Number(exp.amount) > 0) {
      const { data, error } = await supabase.from('bakery_expenses').insert({
        tenant_id: req.tenantId,
        amount: Math.round(Number(exp.amount) * 100) / 100,
        category: 'INGREDIENTS',
        date: /^\d{4}-\d{2}-\d{2}$/.test(exp.date || '') ? exp.date : new Date().toISOString().slice(0, 10),
        description: String(exp.description || 'Grocery receipt').slice(0, 200),
        is_deductible: true,
        created_at: new Date().toISOString()
      }).select().single();
      if (error) console.warn('[Inventory] receipt expense failed:', error.message);
      else expense = data;
    }
    res.json({ items: rows, expense });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to restock' });
  }
});

// POST: Recount several ingredients at once ({ items: [{ ingredient_name, grams }] }).
router.post('/inventory/count', requireBaker(supabase), async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  try {
    const items = inventoryLog.cleanChanges((req.body || {}).items, 'count');
    const rows = await inventoryLog.applyStockChanges(supabase, req.tenantId,
      items.map(item => ({ ingredientName: item.ingredientName, set: item.grams })), { kind: 'count' });
    res.json({ items: rows });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to save the count' });
  }
});

// GET: Weekly usage/restock per ingredient plus "runs out in ~X days".
router.get('/inventory/trends', requireBaker(supabase), async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  const days = Math.min(365, Math.max(14, Number(req.query.days) || 90));
  try {
    res.json(await inventoryLog.loadTrends(supabase, req.tenantId, days));
  } catch (error) {
    res.status(500).json({ error: 'Failed to load inventory trends' });
  }
});

// GET: Whether receipt scanning is switched on (needs ANTHROPIC_API_KEY).
router.get('/inventory/receipt/status', requireBaker(supabase), (req, res) => {
  res.json({ enabled: receiptScan.isEnabled() });
});

// POST: Read a receipt photo ({ image: 'data:image/jpeg;base64,...' }). Saves nothing.
router.post('/inventory/receipt', requireBaker(supabase), async (req, res) => {
  if (!receiptScan.isEnabled()) return res.status(503).json({ error: 'Receipt scanning isn\'t set up on the server yet.' });
  try {
    const items = await pantry.listPantryItems(supabase, req.tenantId);
    const names = [...new Set((items || []).filter(i => !i.isArchived).map(i => i.name))].sort((a, b) => a.localeCompare(b));
    res.json(await receiptScan.scanReceipt((req.body || {}).image, names));
  } catch (error) {
    console.warn('[Receipt] scan failed:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Couldn\'t read that receipt. Please try again.' });
  }
});

// --- ANALYTICS & FORECASTING ROUTES ---

// GET: Forecast (30-day horizon)
router.get('/analytics/forecast', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  const horizonDays = parseInt(req.query.days || '30', 10);
  const lookbackDays = 30;
  const now = new Date();
  const startLookback = new Date(now);
  startLookback.setDate(now.getDate() - lookbackDays);

  try {
    const { data: orders, error: ordersError } = await supabase
      .from('bakery_orders')
      .select('*')
      .eq('tenant_id', req.tenantId)
      .gte('created_at', startLookback.toISOString());

    if (ordersError) throw ordersError;

    const { data: recipes, error: recipesError } = await supabase
      .from('bakery_recipes')
      .select('id, name, price')
      .eq('tenant_id', req.tenantId);

    if (recipesError) throw recipesError;

    const recipeTotals = {};
    const dayBucket = {};

    orders.forEach(order => {
      const datePart = order.created_at ? order.created_at.split('T')[0] : null;
      if (!datePart) return;
      const totalUnits = sumQuantities(order.items || []);
      dayBucket[datePart] = dayBucket[datePart] || { units: 0, revenue: 0 };
      dayBucket[datePart].units += totalUnits;
      dayBucket[datePart].revenue += order.total_price || 0;

      (order.items || []).forEach(item => {
        const key = item.recipeId || item.name;
        if (!recipeTotals[key]) {
          recipeTotals[key] = { name: item.name, recipeId: item.recipeId || null, units: 0, revenue: 0 };
        }
        recipeTotals[key].units += item.quantity || 0;
        recipeTotals[key].revenue += allocateItemRevenue(order, item, totalUnits);
      });
    });

    const dates = Object.keys(dayBucket).sort();
    const last7 = dates.slice(-7);
    const prev7 = dates.slice(-14, -7);

    const avgUnits = (arr) => {
      if (arr.length === 0) return 0;
      return arr.reduce((sum, d) => sum + (dayBucket[d]?.units || 0), 0) / arr.length;
    };

    const last7Avg = avgUnits(last7);
    const prev7Avg = avgUnits(prev7);
    const trendFactor = prev7Avg > 0 ? clamp(last7Avg / prev7Avg, 0.5, 1.5) : 1;

    const coverage = clamp(dates.length / lookbackDays, 0, 1);
    const confidenceScore = Math.round((0.4 + coverage * 0.5) * 100);

    const topRecipes = Object.values(recipeTotals)
      .sort((a, b) => b.units - a.units)
      .slice(0, 10);

    const forecastItems = [];
    const horizonDates = [];
    for (let i = 0; i < horizonDays; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() + i);
      horizonDates.push(toDateString(d));
    }

    topRecipes.forEach(recipe => {
      const avgDailyUnits = dates.length > 0 ? recipe.units / dates.length : 0;
      const recipePrice = recipes.find(r => r.id === recipe.recipeId)?.price || 0;

      horizonDates.forEach(dateStr => {
        const units = Math.max(0, Math.round(avgDailyUnits * trendFactor));
        forecastItems.push({
          forecast_date: dateStr,
          recipe_id: recipe.recipeId,
          recipe_name: recipe.name,
          forecast_units: units,
          forecast_revenue: units * recipePrice,
          order_source: 'ALL',
          confidence_score: confidenceScore
        });
      });
    });

    const forecastStart = horizonDates[0];
    const forecastEnd = horizonDates[horizonDates.length - 1];

    const { data: forecastRecord, error: forecastError } = await supabase
      .from('bakery_forecasts')
      .insert({
        tenant_id: req.tenantId,
        start_date: forecastStart,
        end_date: forecastEnd,
        horizon_days: horizonDays,
        method: 'SIMPLE_TREND',
        confidence_level: confidenceScore >= 75 ? 'HIGH' : confidenceScore >= 55 ? 'MEDIUM' : 'LOW'
      })
      .select()
      .single();

    if (forecastError) throw forecastError;

    if (forecastItems.length > 0) {
      const { error: itemsError } = await supabase
        .from('bakery_forecast_items')
        .insert(forecastItems.map(item => ({
          ...item,
          tenant_id: req.tenantId,
          forecast_id: forecastRecord.id
        })));

      if (itemsError) throw itemsError;
    }

    res.json({
      forecast: forecastRecord,
      items: forecastItems,
      trendFactor,
      confidenceScore
    });
  } catch (error) {
    console.error('Failed to generate forecast:', error);
    res.status(500).json({ error: 'Failed to generate forecast', details: error.message });
  }
});

// GET: Top Sellers (last 30 days)
router.get('/analytics/top-sellers', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  const lookbackDays = parseInt(req.query.days || '30', 10);
  const limit = parseInt(req.query.limit || '10', 10);
  const now = new Date();
  const startDate = new Date(now);
  startDate.setDate(now.getDate() - lookbackDays);

  try {
    const { data: orders, error: ordersError } = await supabase
      .from('bakery_orders')
      .select('*')
      .eq('tenant_id', req.tenantId)
      .gte('created_at', startDate.toISOString());

    if (ordersError) throw ordersError;

    const productMap = {};

    orders.forEach(order => {
      const totalUnits = sumQuantities(order.items || []);
      (order.items || []).forEach(item => {
        const key = item.recipeId || item.name;
        if (!productMap[key]) {
          productMap[key] = { recipeId: item.recipeId || null, recipeName: item.name, units: 0, revenue: 0 };
        }
        productMap[key].units += item.quantity || 0;
        productMap[key].revenue += allocateItemRevenue(order, item, totalUnits);
      });
    });

    const ranked = Object.values(productMap)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, limit)
      .map((item, index) => ({
        ...item,
        rank: index + 1
      }));

    const startDateStr = toDateString(startDate);
    const endDateStr = toDateString(now);

    const { data: snapshot, error: snapshotError } = await supabase
      .from('bakery_top_sellers')
      .insert({
        tenant_id: req.tenantId,
        start_date: startDateStr,
        end_date: endDateStr
      })
      .select()
      .single();

    if (snapshotError) throw snapshotError;

    if (ranked.length > 0) {
      const { error: itemsError } = await supabase
        .from('bakery_top_seller_items')
        .insert(ranked.map(item => ({
          tenant_id: req.tenantId,
          top_seller_id: snapshot.id,
          recipe_id: item.recipeId,
          recipe_name: item.recipeName,
          units_sold: item.units,
          revenue: item.revenue,
          rank: item.rank
        })));

      if (itemsError) throw itemsError;
    }

    res.json({
      snapshot,
      items: ranked
    });
  } catch (error) {
    console.error('Failed to generate top sellers:', error);
    res.status(500).json({ error: 'Failed to generate top sellers', details: error.message });
  }
});

// GET: Supply Plan (30-day forecast)
router.get('/analytics/supply-plan', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  const horizonDays = parseInt(req.query.days || '30', 10);
  const leadTimeDays = parseInt(req.query.leadTime || '7', 10);
  const safetyBuffer = parseFloat(req.query.buffer || '5000');
  const now = new Date();
  const endDate = new Date(now);
  endDate.setDate(now.getDate() + horizonDays);

  try {
    const { data: recipes, error: recipesError } = await supabase
      .from('bakery_recipes')
      .select('id, name, ingredients')
      .eq('tenant_id', req.tenantId);

    if (recipesError) throw recipesError;

    const { data: inventory, error: inventoryError } = await supabase
      .from('bakery_inventory')
      .select('*')
      .eq('tenant_id', req.tenantId);

    if (inventoryError) throw inventoryError;

    const forecastResponse = await supabase
      .from('bakery_forecasts')
      .select('id')
      .eq('tenant_id', req.tenantId)
      .order('generated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    let forecastItems = [];
    if (forecastResponse?.data?.id) {
      const { data: items, error: itemsError } = await supabase
        .from('bakery_forecast_items')
        .select('*')
        .eq('forecast_id', forecastResponse.data.id);

      if (itemsError) throw itemsError;
      forecastItems = items || [];
    }

    const needsMap = {};
    forecastItems.forEach(item => {
      const recipe = recipes.find(r => r.id === item.recipe_id) || recipes.find(r => r.name === item.recipe_name);
      if (!recipe) return;
      (recipe.ingredients || []).forEach(ingredient => {
        const ingName = ingredient.name;
        const weight = ingredient.weight || 0;
        needsMap[ingName] = (needsMap[ingName] || 0) + weight * (item.forecast_units || 0);
      });
    });

    const planItems = Object.entries(needsMap).map(([ingredientName, forecastNeed]) => {
      const inventoryItem = inventory.find(item => item.ingredient_name === ingredientName);
      const currentStock = inventoryItem?.current_stock || 0;
      const needed = forecastNeed || 0;
      const reorderBase = Math.max(0, needed - currentStock);
      const reorderAmount = reorderBase > 0 ? reorderBase + safetyBuffer : 0;

      return {
        ingredient_name: ingredientName,
        current_stock: currentStock,
        forecast_need: needed,
        reorder_amount: reorderAmount,
        unit: inventoryItem?.unit || 'g'
      };
    });

    const { data: planRecord, error: planError } = await supabase
      .from('bakery_supply_plans')
      .insert({
        tenant_id: req.tenantId,
        start_date: toDateString(now),
        end_date: toDateString(endDate),
        lead_time_days: leadTimeDays,
        safety_buffer_grams: safetyBuffer
      })
      .select()
      .single();

    if (planError) throw planError;

    if (planItems.length > 0) {
      const { error: itemsError } = await supabase
        .from('bakery_supply_plan_items')
        .insert(planItems.map(item => ({
          tenant_id: req.tenantId,
          supply_plan_id: planRecord.id,
          ingredient_name: item.ingredient_name,
          current_stock: item.current_stock,
          forecast_need: item.forecast_need,
          reorder_amount: item.reorder_amount,
          unit: item.unit
        })));

      if (itemsError) throw itemsError;
    }

    res.json({
      plan: planRecord,
      items: planItems,
      leadTimeDays,
      safetyBuffer
    });
  } catch (error) {
    console.error('Failed to generate supply plan:', error);
    res.status(500).json({ error: 'Failed to generate supply plan', details: error.message });
  }
});

// GET: Retrieve a specific order by public order_id
// GET: The signed-in customer's own orders (newest first). Registered before
// '/:orderId' so "mine" is not read as an order id.
router.get('/mine', requireCustomer(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    let query = supabase.from('bakery_orders').select('*').eq('customer_id', req.customerId);
    if (req.tenantId) query = query.eq('tenant_id', req.tenantId);
    const { data, error } = await query.order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    res.json((data || []).map(formatOrderRow));
  } catch (error) {
    console.error('[Supabase Error] Fetch My Orders Failed:', error.message);
    res.status(500).json({ error: 'Failed to fetch your orders' });
  }
});

// GET: One order -- for the bakery's baker, or the customer who placed it.
router.get('/:orderId', requireCustomer(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const { data, error } = await supabase
      .from('bakery_orders')
      .select('*')
      .eq('order_id', req.params.orderId)
      .maybeSingle();

    const bakerTenant = bakerTenantOf(req.authUser);
    const allowed = data && (data.customer_id === req.customerId || (bakerTenant && data.tenant_id === bakerTenant));
    if (error || !allowed) {
      return res.status(404).json({ error: 'Order not found' });
    }
    res.json(formatOrderRow(data));
  } catch (error) {
    res.status(404).json({ error: 'Order not found' });
  }
});

/** Supabase snake_case order row -> the camelCase shape the app uses. */
function formatOrderRow(data) {
    const formattedOrder = {
      id: data.order_id,
      customerName: data.customer_name,
      customerPhone: data.customer_phone,
      customerEmail: data.customer_email,
      notificationPreference: data.notification_preference,
      customerId: data.customer_id,
      totalPrice: data.total_price,
      type: data.fulfillment_type,
      items: data.items,
      notes: data.notes,
      pickupDate: data.pickup_date || null,
      orderSource: data.order_source || 'ONLINE',
      status: data.status,
      promoCode: data.promo_code,
      discountApplied: data.discount_applied,
      taxAmount: Number(data.tax_amount) || 0,
      processingFee: Number(data.processing_fee) || 0,
      paymentStatus: data.payment_status || 'PENDING',
      paymentMethod: data.payment_method || null,
      createdAt: data.created_at
    };
    return formattedOrder;
}

// GET: Retrieve all orders (for the Baker)
router.get('/', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const query = supabase.from('bakery_orders').select('*');
    if (req.tenantId) {
      query.eq('tenant_id', req.tenantId);
    } else {
      console.warn('[Supabase Warning] Fetching orders without tenant_id. Headers:', req.headers['x-tenant-slug']);
    }

    const { data, error } = await query.order('created_at', { ascending: false });

    if (error) {
      console.error('[Supabase Error] Fetch Orders Failed:', error.message);
      if (error.message.includes('column') && error.message.includes('does not exist')) {
        return res.status(500).json({
          error: 'Database schema mismatch: missing tenant_id column in bakery_orders. Please run the latest supabase_schema.sql.'
        });
      }
      throw error;
    }

    const formattedOrders = data.map(order => ({
      id: order.order_id,
      customerName: order.customer_name,
      customerPhone: order.customer_phone,
      customerEmail: order.customer_email,
      notificationPreference: order.notification_preference,
      customerId: order.customer_id,
      totalPrice: order.total_price,
      type: order.fulfillment_type,
      items: order.items,
      notes: order.notes,
      pickupDate: order.pickup_date || null,
      orderSource: order.order_source || 'ONLINE',
      status: order.status,
      promoCode: order.promo_code,
      discountApplied: order.discount_applied,
      taxAmount: Number(order.tax_amount) || 0,
      processingFee: Number(order.processing_fee) || 0,
      paymentStatus: order.payment_status || 'PENDING',
      paymentMethod: order.payment_method || null,
      createdAt: order.created_at
    }));

    res.json(formattedOrders);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// --- REVIEWS ROUTES ---

// GET: Reviews for a specific recipe
router.get('/recipes/:recipeId/reviews', async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const { recipeId } = req.params;
    console.log('[Supabase Debug] Fetching reviews for recipe:', recipeId, 'for tenant:', req.tenantId);

    // Validate UUID format to prevent Supabase errors if it's a legacy ID
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recipeId);

    if (!isUuid) {
      console.warn('[Supabase Warning] Invalid UUID for recipe reviews:', recipeId);
      return res.json([]); // Return empty reviews for non-UUID (local) recipes
    }

    const query = supabase.from('bakery_reviews').select('*').eq('recipe_id', recipeId);
    if (req.tenantId) query.eq('tenant_id', req.tenantId);

    const { data, error } = await query;

    if (error) {
      console.error('[Supabase Error Detail] Query failed:', error);
      throw error;
    }

    if (!data) {
      console.warn('[Supabase Warning] No data returned from reviews query');
      return res.json([]);
    }

    // Map database snake_case to frontend camelCase
    res.json(data.map(formatReview));
  } catch (error) {
    console.error('[Supabase Error] Fetch Reviews Failed:', error.message, error);
    res.status(500).json({
      error: 'Failed to fetch reviews',
      details: error.message
    });
  }
});

const formatReview = (row) => ({
  id: row.id,
  recipeId: row.recipe_id,
  customerId: row.customer_id,
  customerName: row.customer_name,
  rating: row.rating,
  comment: row.comment,
  reply: row.reply,
  date: row.created_at || new Date().toISOString()
});

/**
 * Save one review per reviewer per item: a second review of the same item
 * replaces the first (so a customer can update it, never stack them).
 */
const saveReview = async ({ tenantId, recipeId, customerId, customerName, rating, comment }) => {
  const { data: existing, error: findError } = await supabase
    .from('bakery_reviews').select('id')
    .eq('tenant_id', tenantId).eq('recipe_id', recipeId).eq('customer_id', customerId)
    .limit(1);
  if (findError) throw findError;
  const write = existing && existing.length
    ? supabase.from('bakery_reviews').update({ rating, comment, customer_name: customerName }).eq('id', existing[0].id).select().single()
    : supabase.from('bakery_reviews').insert([{ tenant_id: tenantId, recipe_id: recipeId, customer_id: customerId, customer_name: customerName, rating, comment }]).select().single();
  const { data, error } = await write;
  if (error) throw error;
  return formatReview(data);
};

/** Recipes this signed-in customer has ordered here (any order not cancelled). */
const recipesOrderedBy = async (tenantId, customerId) => {
  const { data, error } = await supabase
    .from('bakery_orders').select('items, status')
    .eq('tenant_id', tenantId).eq('customer_id', customerId);
  if (error) throw error;
  return new Set((data || []).filter(o => o.status !== 'CANCELLED').flatMap(o => reviewLink.orderedRecipeIds(o.items)));
};

const accountName = (user) => (user && user.user_metadata && user.user_metadata.full_name) || '';

// GET: Which items the signed-in customer may review (ones they've ordered)
router.get('/reviews/eligible', requireCustomer(supabase), async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  try {
    res.json({ recipeIds: [...await recipesOrderedBy(req.tenantId, req.customerId)] });
  } catch (error) {
    console.error('[Reviews] eligible failed:', error.message);
    res.status(500).json({ error: 'Failed to load your orders' });
  }
});

// POST: Add a review -- only for something this customer has ordered. The
// name shown comes from their account (first name + last initial), never the request.
router.post('/reviews', requireCustomer(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const recipeId = String((req.body && req.body.recipeId) || '');
  const valid = reviewLink.validateReview(req.body || {});
  if (valid.error) return res.status(400).json({ error: valid.error });
  try {
    if (!(await recipesOrderedBy(req.tenantId, req.customerId)).has(recipeId)) {
      return res.status(403).json({ error: 'Reviews are for things you\'ve ordered. Order this to leave a review!' });
    }
    const review = await saveReview({
      tenantId: req.tenantId,
      recipeId,
      customerId: req.customerId,
      customerName: reviewLink.displayName(accountName(req.authUser)),
      rating: valid.rating,
      comment: valid.comment
    });
    res.status(201).json(review);
  } catch (error) {
    console.error('[Supabase Error] Save Review Failed:', error.message);
    res.status(500).json({ error: 'Failed to save review' });
  }
});

// Review links (from the "how was it?" message): no account needed; the
// token proves the link came from us for this order.
const loadOrderForReview = async (req, res) => {
  const { orderId } = req.params;
  if (!reviewLink.isValidReviewToken(orderId, req.query.t)) {
    res.status(404).json({ error: 'This review link isn\'t valid.' });
    return null;
  }
  const { data, error } = await supabase
    .from('bakery_orders').select('order_id, tenant_id, customer_id, customer_name, items, status')
    .eq('order_id', orderId).eq('tenant_id', req.tenantId).maybeSingle();
  if (error) throw error;
  if (!data || data.status === 'CANCELLED') {
    res.status(404).json({ error: 'We couldn\'t find that order.' });
    return null;
  }
  return data;
};
const reviewerIdFor = (order) => order.customer_id || reviewLink.guestReviewerId(order.order_id);

// GET: The order's items, and any reviews already left from this link
router.get('/review-link/:orderId', async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  try {
    const order = await loadOrderForReview(req, res);
    if (!order) return;
    const recipeIds = reviewLink.orderedRecipeIds(order.items);
    const [{ data: recipes, error: recipeError }, { data: reviews, error: reviewError }] = await Promise.all([
      supabase.from('bakery_recipes').select('id, name, images').in('id', recipeIds),
      supabase.from('bakery_reviews').select('*').eq('tenant_id', req.tenantId).eq('customer_id', reviewerIdFor(order)).in('recipe_id', recipeIds)
    ]);
    if (recipeError) throw recipeError;
    if (reviewError) throw reviewError;
    res.json({
      orderId: order.order_id,
      firstName: String(order.customer_name || '').trim().split(/\s+/)[0] || '',
      items: recipeIds
        .map(id => (recipes || []).find(r => r.id === id))
        .filter(Boolean)
        .map(r => {
          const mine = (reviews || []).find(rv => rv.recipe_id === r.id);
          return { recipeId: r.id, name: r.name, imageUrl: (Array.isArray(r.images) && r.images[0]) || null, review: mine ? { rating: mine.rating, comment: mine.comment } : null };
        })
    });
  } catch (error) {
    console.error('[Reviews] review link load failed:', error.message);
    res.status(500).json({ error: 'Failed to load your order' });
  }
});

// POST: Review one item from the order
router.post('/review-link/:orderId', async (req, res) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  const valid = reviewLink.validateReview(req.body || {});
  if (valid.error) return res.status(400).json({ error: valid.error });
  try {
    const order = await loadOrderForReview(req, res);
    if (!order) return;
    const recipeId = String((req.body && req.body.recipeId) || '');
    if (!reviewLink.orderedRecipeIds(order.items).includes(recipeId)) {
      return res.status(400).json({ error: 'That item isn\'t in this order.' });
    }
    const review = await saveReview({
      tenantId: req.tenantId,
      recipeId,
      customerId: reviewerIdFor(order),
      customerName: reviewLink.displayName(order.customer_name),
      rating: valid.rating,
      comment: valid.comment
    });
    res.status(201).json(review);
  } catch (error) {
    console.error('[Reviews] review link save failed:', error.message);
    res.status(500).json({ error: 'Failed to save review' });
  }
});

// DELETE: Remove a review
router.delete('/reviews/:id', requireCustomer(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { id } = req.params;
  try {
    // The reviewer can delete their own review; the baker can remove any on their bakery.
    const bakerTenant = bakerTenantOf(req.authUser);
    let query = supabase.from('bakery_reviews').delete().eq('id', id);
    query = bakerTenant ? query.eq('tenant_id', bakerTenant) : query.eq('customer_id', req.customerId);
    const { error } = await query;

    if (error) throw error;
    res.json({ message: 'Review deleted' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete review' });
  }
});

// PATCH: Update a review (comment/rating)
router.patch('/reviews/:id', requireCustomer(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { id } = req.params;
  const valid = reviewLink.validateReview(req.body || {});
  if (valid.error) return res.status(400).json({ error: valid.error });
  const { rating, comment } = valid;
  try {
    const { data, error } = await supabase
      .from('bakery_reviews')
      .update({ rating, comment })
      .eq('id', id)
      .eq('customer_id', req.customerId)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update review' });
  }
});

// PATCH: Reply to a review
router.patch('/reviews/:id/reply', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { id } = req.params;
  const { reply } = req.body;
  try {
    const { data, error } = await supabase
      .from('bakery_reviews')
      .update({ reply })
      .eq('id', id)
      .eq('tenant_id', req.bakerTenantId)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to reply to review' });
  }
});

// ---------------------------------------------------------------------------
// Baker alert settings: which events reach the baker by text and/or email.
// ---------------------------------------------------------------------------
router.get('/baker-notifications', requireBaker(supabase), async (req, res) => {
  try {
    const { settings } = await bakerNotify.getSettings(supabase, req.tenantId);
    res.json(settings);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load notification settings' });
  }
});

router.put('/baker-notifications', requireBaker(supabase), async (req, res) => {
  try {
    const settings = await bakerNotify.saveSettings(supabase, req.tenantId, req.body || {});
    res.json(settings);
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message || 'Failed to save notification settings' });
  }
});

// POST: send a test alert so the baker can confirm her number/email work.
router.post('/baker-notifications/test', requireBaker(supabase), async (req, res) => {
  try {
    const result = await bakerNotify.notifyBaker(supabase, req.tenantId, 'newOrder', {
      subject: 'Test alert from The Daily Dough',
      text: '🍞 This is a test alert from your bakery dashboard. If you can read this, new-order alerts are set up.'
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to send test alert' });
  }
});

// Phone push notifications: the baker's devices (see server/utils/push.cjs).
router.get('/baker-notifications/push/public-key', requireBaker(supabase), (req, res) => {
  const key = push.publicKey();
  if (!key) return res.status(503).json({ error: 'Phone notifications aren\'t set up on the server yet.' });
  res.json({ publicKey: key });
});

router.post('/baker-notifications/push/subscribe', requireBaker(supabase), async (req, res) => {
  const subscription = push.parseSubscription(req.body);
  if (!subscription) return res.status(400).json({ error: 'That push subscription is incomplete.' });
  try {
    await push.saveSubscription(supabase, {
      tenantId: req.tenantId,
      userId: req.customerId,
      userAgent: req.headers['user-agent'],
      subscription
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('[Push] subscribe failed:', error.message);
    res.status(500).json({ error: 'Failed to save this device' });
  }
});

router.delete('/baker-notifications/push/subscribe', requireBaker(supabase), async (req, res) => {
  const endpoint = req.body && typeof req.body.endpoint === 'string' ? req.body.endpoint : '';
  if (!endpoint) return res.status(400).json({ error: 'endpoint is required' });
  try {
    await push.removeSubscription(supabase, req.tenantId, endpoint);
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to remove this device' });
  }
});

router.post('/baker-notifications/push/test', requireBaker(supabase), async (req, res) => {
  const result = await push.sendPush(supabase, req.tenantId, {
    title: '🍞 Test from The Daily Dough',
    body: 'Phone notifications are on. New orders will show up here.',
    url: '/manage-orders',
    tag: 'push-test'
  });
  res.json(result);
});

// GET: Subscriptions for a user
router.get('/subscriptions/:customerId', requireCustomer(supabase), async (req, res) => {
  if (req.params.customerId !== req.customerId) {
    return res.status(403).json({ error: 'Those subscriptions belong to someone else' });
  }
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const query = supabase.from('bakery_subscriptions').select('*').eq('customer_id', req.params.customerId);
    if (req.tenantId) query.eq('tenant_id', req.tenantId);

    const { data, error } = await query;

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch subscriptions' });
  }
});

// Loads one subscription and checks the signed-in customer owns it.
const loadOwnedSubscription = async (req, res) => {
  const query = supabase.from('bakery_subscriptions').select('*').eq('id', req.params.subId);
  if (req.tenantId) query.eq('tenant_id', req.tenantId);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) {
    res.status(404).json({ error: 'Subscription not found' });
    return null;
  }
  if (data.customer_id !== req.customerId) {
    res.status(403).json({ error: 'That subscription belongs to someone else' });
    return null;
  }
  return data;
};

const SUBSCRIPTION_STATUSES = new Set(['ACTIVE', 'PAUSED', 'CANCELLED']);

// PATCH: Update subscription status (owner only)
router.patch('/subscriptions/:subId/status', requireCustomer(supabase), async (req, res) => {
  const status = String(req.body?.status || '').toUpperCase();
  if (!SUBSCRIPTION_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Status must be ACTIVE, PAUSED or CANCELLED' });
  }
  try {
    const sub = await loadOwnedSubscription(req, res);
    if (!sub) return;
    const { data, error } = await supabase
      .from('bakery_subscriptions')
      .update({ status })
      .eq('id', sub.id)
      .select()
      .single();
    if (error) throw error;
    res.json(data);
  } catch (error) {
    console.error('[Subscriptions] Status update failed:', error.message);
    res.status(500).json({ error: 'Failed to update subscription status' });
  }
});

// POST: Skip the upcoming bake week (owner only). Credits the week on Stripe
// when the subscription is billed there. Same helper the SMS "SKIP" reply uses.
router.post('/subscriptions/:subId/skip', requireCustomer(supabase), async (req, res) => {
  try {
    const sub = await loadOwnedSubscription(req, res);
    if (!sub) return;
    if (sub.status !== 'ACTIVE') {
      return res.status(400).json({ error: 'Only an active subscription can skip a week' });
    }
    const updated = await subscriptions.skipWeek(supabase, stripe, sub);
    res.json(updated);
  } catch (error) {
    console.error('[Subscriptions] Skip failed:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to skip this week' });
  }
});

// POST: Undo the most recent skip (owner only).
router.post('/subscriptions/:subId/unskip', requireCustomer(supabase), async (req, res) => {
  try {
    const sub = await loadOwnedSubscription(req, res);
    if (!sub) return;
    const updated = await subscriptions.unskipWeek(supabase, stripe, sub);
    res.json(updated);
  } catch (error) {
    console.error('[Subscriptions] Unskip failed:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Failed to undo the skip' });
  }
});

// PATCH: Update order notes
router.patch('/:orderId/notes', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { notes } = req.body;
  try {
    const query = supabase
      .from('bakery_orders')
      .update({ notes })
      .eq('order_id', req.params.orderId);

    if (req.tenantId) query.eq('tenant_id', req.tenantId);

    const { data, error } = await query.select();

    if (error) throw error;
    res.json(data[0]);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update order notes' });
  }
});

/** After pickup: a "how was it?" text or email with a link to review the order. */
const sendReviewRequest = async (order) => {
  const frontend = (process.env.FRONTEND_URL || '').trim();
  const url = reviewLink.reviewUrl(frontend, order.order_id);
  if (!url) return;
  const recipeIds = reviewLink.orderedRecipeIds(order.items);
  if (recipeIds.length === 0) return;
  const { data: reviewed } = await supabase
    .from('bakery_reviews').select('recipe_id')
    .eq('tenant_id', order.tenant_id)
    .eq('customer_id', order.customer_id || reviewLink.guestReviewerId(order.order_id))
    .in('recipe_id', recipeIds);
  if ((reviewed || []).length >= recipeIds.length) return; // already reviewed everything
  await orderNotify.sendReviewRequest({
    orderId: order.order_id,
    customerName: order.customer_name,
    customerEmail: order.customer_email,
    customerPhone: order.customer_phone,
    notificationPreference: order.notification_preference,
    url
  });
};

// PATCH: Update order status
router.patch('/:orderId/status', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const { status } = req.body;
  if (!['PENDING', 'READY', 'SHIPPED', 'COMPLETED', 'CANCELLED'].includes(status)) {
    return res.status(400).json({ error: 'Unknown order status' });
  }
  try {
    const { data: before } = await supabase
      .from('bakery_orders').select('status')
      .eq('order_id', req.params.orderId).eq('tenant_id', req.bakerTenantId).maybeSingle();

    const { data, error } = await supabase
      .from('bakery_orders')
      .update({ status })
      .eq('order_id', req.params.orderId)
      .eq('tenant_id', req.bakerTenantId)
      .select();

    if (error) throw error;

    // Picked up: ask how it was (once, and not for items they've reviewed).
    if (status === 'COMPLETED' && before && before.status !== 'COMPLETED' && data && data[0]) {
      sendReviewRequest(data[0]).catch(err => console.warn('[Reviews] review request failed:', err.message));
    }
    // Completed orders take their ingredients out of stock; reopening puts them back.
    if (status === 'COMPLETED' && data && data[0]) {
      inventoryLog.recordOrderUsage(supabase, req.bakerTenantId, data[0])
        .catch(err => console.warn('[Inventory] usage failed:', err.message));
    } else if (before && before.status === 'COMPLETED' && status !== 'COMPLETED') {
      inventoryLog.reverseOrderUsage(supabase, req.bakerTenantId, req.params.orderId)
        .catch(err => console.warn('[Inventory] usage reversal failed:', err.message));
    }
    res.json(data[0]);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update order status' });
  }
});

// --- PROMO CODES ROUTES ---

// GET: All promo codes
router.get('/promos/all', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const query = supabase.from('bakery_promos').select('*');
    if (req.tenantId) {
      query.eq('tenant_id', req.tenantId);
    } else {
      console.warn('[Supabase Warning] Promos requested but tenantId is missing from request.');
      return res.status(400).json({ error: 'Tenant not identified' });
    }

    const { data, error } = await query.order('created_at', { ascending: false });

    if (error) {
      console.error('[Supabase Error] Fetch Promos Failed:', error.message);
      if (error.message.includes('column') && error.message.includes('does not exist')) {
        return res.status(500).json({
          error: 'Database schema mismatch: missing tenant_id column in bakery_promos. Please run the latest supabase_schema.sql.'
        });
      }
      throw error;
    }
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch promo codes' });
  }
});

// POST: Create or update promo code
router.post('/promos', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  const promo = req.body;
  try {
    const { data, error } = await supabase
      .from('bakery_promos')
      .upsert({
        id: promo.id,
        tenant_id: req.tenantId,
        code: promo.code.toUpperCase(),
        type: promo.type,
        value: promo.value,
        description: promo.description,
        is_active: promo.isActive ?? true
      })
      .select();

    if (error) throw error;
    res.status(201).json(data[0]);
  } catch (error) {
    res.status(500).json({ error: 'Failed to save promo code' });
  }
});

// DELETE: Remove a promo code
router.delete('/promos/:id', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  try {
    const query = supabase
      .from('bakery_promos')
      .delete()
      .eq('id', req.params.id);

    if (req.tenantId) query.eq('tenant_id', req.tenantId);

    const { error } = await query;

    if (error) throw error;
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete promo code' });
  }
});

// POST: Generate and Email PO
router.post('/generate-po', requireBaker(supabase), async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: 'Database connection not configured' });
  }
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant not identified' });
  }

  const { poItems, supplierEmail } = req.body;

  try {
    // 1. Get Tenant Info for Branding
    const { data: tenant } = await supabase
      .from('bakery_tenants')
      .select('*')
      .eq('id', req.tenantId)
      .single();

    const recipient = supplierEmail || tenant.email || process.env.DEFAULT_CONTACT_EMAIL;

    // 2. Send Email using central utility
    const { sendEmail } = require('../utils/email.cjs');
    const itemsHtml = poItems.map(item => `
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${item.name}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${item.amountNeeded}g</td>
      </tr>
    `).join('');

    const result = await sendEmail({
      to: recipient,
      subject: `Purchase Order: ${tenant.name}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px;">
          <h2 style="color: #7D8F69;">Purchase Order</h2>
          <p><strong>From:</strong> ${tenant.name}</p>
          <p><strong>Address:</strong> ${tenant.address || 'Not provided'}</p>
          <hr>
          <table style="width: 100%; border-collapse: collapse;">
            <thead>
              <tr style="background: #f9f9f9;">
                <th style="text-align: left; padding: 8px;">Ingredient</th>
                <th style="text-align: left; padding: 8px;">Amount Needed</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>
          <p style="margin-top: 20px; color: #666; font-size: 12px;">This PO was generated automatically by The Daily Dough Production Engine.</p>
        </div>
      `
    });

    if (!result.success) {
      console.warn('[PO Warning] PO email failed to send:', result.error);
      return res.status(200).json({
        success: false,
        message: 'PO generated but email failed to send. Check your SMTP settings.',
        error: result.error
      });
    }

    res.json({ success: true, message: `PO sent to ${recipient}` });

  } catch (error) {
    console.error('[PO Error]', error);
    res.status(500).json({ error: 'Failed to generate or send PO' });
  }
});

module.exports = router;
