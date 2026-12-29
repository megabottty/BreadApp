const path = require('path');
const fs = require('fs');
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const compression = require('compression');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 3000;
const pkg = require('../package.json');
const serverStartedAt = new Date();
const deployCommit =
  process.env.RENDER_GIT_COMMIT
  || process.env.VERCEL_GIT_COMMIT_SHA
  || process.env.RAILWAY_GIT_COMMIT_SHA
  || process.env.SOURCE_VERSION
  || process.env.GITHUB_SHA
  || '';
const deployVersion = `${pkg.version}+${Math.floor(serverStartedAt.getTime() / 1000)}`;
const siteMode = (process.env.SITE_MODE || 'admin-preview').toLowerCase() === 'public' ? 'public' : 'admin-preview';
const frontendUrl = process.env.FRONTEND_URL || 'https://thedailydough.store';

const defaultAllowedOrigins = [
  'https://thedailydough.store',
  'https://www.thedailydough.store',
  'http://localhost:4200',
  'http://localhost:4300'
];
const configuredCorsOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
const allowedOrigins = new Set([
  ...defaultAllowedOrigins,
  ...configuredCorsOrigins,
  // The server's own addresses (Render hostname, FRONTEND_URL) are always allowed.
  ...[process.env.FRONTEND_URL, process.env.RENDER_EXTERNAL_URL, 'https://bread-app-backend.onrender.com']
    .filter(Boolean)
    .map(url => url.replace(/\/$/, ''))
]);

// Environment validation (fail fast in production for critical secrets)
if (process.env.NODE_ENV === 'production') {
  const required = ['STRIPE_SECRET_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'STRIPE_WEBHOOK_SECRET'];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) {
    console.error('[ENV ERROR] Missing required environment variables in production:', missing.join(', '));
    console.error('TIP: Check for typos. You might have SUPABASE_KEY instead of SUPABASE_SERVICE_KEY.');
    console.error('TIP: If you are deploying to Render, ensure these variables are added in the Dashboard > Environment section.');
    console.error('Current environment variables:', Object.keys(process.env).filter(k => !k.includes('KEY') && !k.includes('SECRET') && !k.includes('TOKEN')).join(', '));
    // Exit so deployments clearly fail rather than run insecurely
    process.exit(1);
  }
} else {
  // Development-time helpful warnings
  if (!process.env.SUPABASE_URL) console.warn('[ENV WARNING] SUPABASE_URL not set');
  if (!process.env.STRIPE_SECRET_KEY) console.warn('[ENV WARNING] STRIPE_SECRET_KEY not set');
}

// Request logging can significantly slow production traffic; keep it opt-in there.
if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_REQUEST_LOGS === 'true') {
  app.use((req, res, next) => {
    console.log(`[DEBUG LOG] ${new Date().toLocaleTimeString()} - ${req.method} ${req.url}`);
    next();
  });
}

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", 'https://js.stripe.com', 'https://maps.googleapis.com'],
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
      fontSrc: ["'self'", 'https:', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: [
        "'self'",
        'https://*.supabase.co',
        'https://api.stripe.com',
        'https://maps.googleapis.com',
        'https://maps.gstatic.com',
        'https://bread-app-backend.onrender.com'
      ],
      frameSrc: [
        "'self'",
        'https://js.stripe.com',
        'https://hooks.stripe.com',
        'https://maps.google.com',
        'https://www.google.com'
      ]
    }
  }
}));

const corsOptions = {
  origin: (origin, callback) => {
    // Allow same-origin/non-browser requests (no Origin header)
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin)) return callback(null, true);
    // Unknown origin: send no CORS headers (the browser blocks cross-site
    // reads) instead of throwing, which turned every request -- including
    // the page's own scripts -- into a 500.
    return callback(null, false);
  },
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(compression());

// Render puts one proxy in front of the app; trust it so rate limits are per
// visitor (X-Forwarded-For) rather than one bucket for everyone.
app.set('trust proxy', 1);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false
});

const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false
});

app.use('/api', apiLimiter);
app.use('/api/contact-us', sensitiveLimiter);
app.use('/api/orders/register-bakery', sensitiveLimiter);
app.use('/api/payments/create-checkout-session', sensitiveLimiter);
app.use('/api/payments/pos-checkout-session', sensitiveLimiter);
app.use('/api/payments/create-setup-session', sensitiveLimiter);

// Specifically mount the webhook route BEFORE global body parser
// This is critical for Stripe signature verification
const paymentRoutes = require('./routes/payments.cjs');
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

// Small bodies everywhere, except saving a recipe, which carries its photos
// (resized to <=800px JPEG in the browser) and is baker-only.
const jsonParser = bodyParser.json({ limit: '1mb' });
const recipeJsonParser = bodyParser.json({ limit: '15mb' });
app.use((req, res, next) => {
  if (req.path === '/api/payments/webhook') return next();
  if (req.method === 'POST' && req.path === '/api/orders/recipes') return recipeJsonParser(req, res, next);
  // Receipt photos (downscaled JPEG, baker-only) for the inventory scanner.
  if (req.method === 'POST' && req.path === '/api/orders/inventory/receipt') return recipeJsonParser(req, res, next);
  return jsonParser(req, res, next);
});

const urlencodedParser = bodyParser.urlencoded({ limit: '1mb', extended: true });
app.use((req, res, next) => {
  if (req.path === '/api/payments/webhook') return next();
  return urlencodedParser(req, res, next);
});

// Health Check Endpoint (publicly accessible)
app.get('/api/ping', (req, res) => {
  res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Version / deployment info endpoint
// Anyone can see which commit is live (that's how a deploy is confirmed). Which
// integrations are set up is only shown with the x-scheduler-secret header, so
// a stranger can't read off which services the server is missing.
app.get('/api/version', (req, res) => {
  const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
  const schedulerSecret = process.env.SCHEDULER_SECRET || '';
  const showDetails = Boolean(schedulerSecret) && req.header('x-scheduler-secret') === schedulerSecret;
  const info = {
    version: deployVersion,
    appVersion: pkg.version,
    name: pkg.name,
    deployedAt: serverStartedAt.toISOString(),
    commit: deployCommit || null
  };
  if (!showDetails) return res.status(200).json(info);
  res.status(200).json({
    ...info,
    nodeEnv: process.env.NODE_ENV || 'development',
    stripeMode: stripeSecret.startsWith('sk_live') ? 'live' : 'test',
    integrations: {
      stripeConfigured: Boolean(stripeSecret),
      // A pk_ key here is the classic mix-up; checkout fails with a Stripe error.
      stripeSecretKeyLooksValid: stripeSecret.startsWith('sk_'),
      stripeWebhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
      stripePublicKeyConfigured: Boolean(process.env.STRIPE_PUBLIC_KEY),
      twilioConfigured: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER),
      smtpConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
      // Must be true: the server relies on the service key, and the DB rules give the anon key no access.
      supabaseServiceKeyConfigured: Boolean(process.env.SUPABASE_SERVICE_KEY),
    }
  });
});

app.get('/api/config', (_req, res) => {
  const configuredSupabasePublicKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || '';
  const serviceKey = process.env.SUPABASE_SERVICE_KEY || '';
  const safeSupabaseKey = configuredSupabasePublicKey && configuredSupabasePublicKey === serviceKey
    ? ''
    : configuredSupabasePublicKey;

  if (configuredSupabasePublicKey && configuredSupabasePublicKey === serviceKey) {
    console.error('[ENV ERROR] SUPABASE public key is misconfigured and matches SUPABASE_SERVICE_KEY. Refusing to expose it via /api/config.');
  }

  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    siteMode,
    apiUrl: '/api',
    frontendUrl,
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseKey: safeSupabaseKey,
    stripePublicKey: process.env.STRIPE_PUBLIC_KEY || ''
  });
});

// API Routes (all under /api prefix)
const orderRoutes = require('./routes/orders.cjs');
const notificationRoutes = require('./routes/notifications.cjs');
const contactRoutes = require('./routes/contact.cjs');
const taxRoutes = require('./routes/tax.cjs');
const recipeBookRoutes = require('./routes/recipe-book.cjs');
const expenseRoutes = require('./routes/expenses.cjs');
const notificationSchedulerRoutes = require('./routes/notifications-scheduler.cjs');

app.use('/api/orders', orderRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/contact-us', contactRoutes);
app.use('/api/tax', taxRoutes);
app.use('/api/recipe-book', recipeBookRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/notifications-scheduler', notificationSchedulerRoutes);

// Serve Angular static files from the dist directory
const distPath = path.join(__dirname, '../dist/BreadApp/browser');
// With Angular's server output mode the client-rendered shell is emitted as
// index.csr.html (index.html only exists in browser-only builds).
const spaIndexPath = ['index.csr.html', 'index.html']
  .map((name) => path.join(distPath, name))
  .find((candidate) => fs.existsSync(candidate)) || path.join(distPath, 'index.html');
const HASHED_ASSET_REGEX = /-[A-Za-z0-9]{8,}\.(?:js|css|mjs)$/;

app.use(express.static(distPath, {
  maxAge: '1y',
  etag: true,
  setHeaders: (res, filePath) => {
    const filename = path.basename(filePath);
    if (filename === 'index.html' || filename === 'index.csr.html') {
      // "no-cache" forces revalidation on every load (so deploys are picked up immediately)
      // without the "no-store" directive, which would otherwise disable the
      // browser's back/forward cache for every page on the site.
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      return;
    }

    if (HASHED_ASSET_REGEX.test(filename)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return;
    }

    // Manifest/favicon and other non-hashed assets get modest caching.
    res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

// Server-side render the public storefront routes ("/front" and "/b/:slug")
// so the initial HTML already contains product data/images. This is the
// single biggest lever for LCP: without it, nothing renders until the JS
// bundle boots and fetches products from the API. All other routes
// (dashboard, admin, checkout, etc.) keep the previous client-rendered
// behavior below, since they require client-side auth state anyway and
// aren't part of the public, LCP-sensitive storefront path.
//
// Rendered HTML is cached in memory per host+URL (see utils/ssr-cache.cjs):
// the render costs ~1s of server time, which was most of mobile TTFB. Writes
// under /api/orders invalidate the cache so admins see their edits immediately.
const ssrCache = require('./utils/ssr-cache.cjs');
const { allowInlineScripts } = require('./utils/csp-inline.cjs');
// Keep in step with trustProxyHeaders in src/server.ts.
const SSR_TRUSTED_PROXY_HEADERS = new Set(['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-for', 'x-forwarded-port']);
let angularRenderPromise = null;
function getAngularRenderer() {
  if (!angularRenderPromise) {
    const ssrServerPath = path.join(__dirname, '../dist/BreadApp/server/server.mjs');
    angularRenderPromise = import(require('node:url').pathToFileURL(ssrServerPath).href)
      .then((mod) => mod.renderRoute)
      .catch((err) => {
        console.error('[SSR] Failed to load Angular SSR handler, falling back to CSR:', err.message);
        angularRenderPromise = null;
        return null;
      });
  }
  return angularRenderPromise;
}

app.get(['/front', '/b/:slug'], async (req, res, next) => {
  const render = await getAngularRenderer();
  if (!render) {
    return next();
  }
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  const cacheKey = `${req.hostname}|${req.originalUrl}`;
  const cached = ssrCache.get(cacheKey);
  if (cached) {
    res.setHeader('X-SSR-Cache', 'HIT');
    allowInlineScripts(res, cached);
    return res.status(200).send(cached);
  }

  // Angular serves the empty client shell if it sees any X-Forwarded-* header
  // it doesn't trust (see src/server.ts), so drop any others the proxy adds.
  for (const name of Object.keys(req.headers)) {
    if (name.startsWith('x-forwarded-') && !SSR_TRUSTED_PROXY_HEADERS.has(name)) delete req.headers[name];
  }

  try {
    const result = await render(req);
    if (!result) return next();
    // Only cache a real server render. Angular sometimes hands back the empty
    // client-side shell instead (e.g. a request header it won't trust), and
    // caching that would serve the empty page to every visitor until the next deploy.
    if (result.status === 200 && result.html.includes('ng-server-context="ssr"')) ssrCache.set(cacheKey, result.html);
    res.setHeader('X-SSR-Cache', 'MISS');
    allowInlineScripts(res, result.html);
    res.status(result.status).send(result.html);
  } catch (err) {
    console.error('[SSR] Render failed, falling back to CSR:', err.message);
    if (!res.headersSent) {
      next();
    }
  }
});

// The "Catch-all" route for Angular routing — MUST be after express.static
// This regex matches paths that don't start with /api and don't have file extensions
app.use((req, res, next) => {
  // If it's not an API route and doesn't have a file extension, it's an Angular route
  if (!req.path.startsWith('/api') && !req.path.match(/\.[a-zA-Z0-9]+$/)) {
    // See comment above: "no-store" would disable back/forward cache site-wide.
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.sendFile(spaIndexPath);
  } else {
    next();
  }
});

/**
 * Render's free tier spins the service down after ~15 idle minutes and takes
 * up to a minute to wake, which looks like "the site is down". A GitHub
 * Actions cron pings us, but when GitHub Actions has an outage the pings
 * stop and we fall asleep. So the server also pings its own public URL
 * (through Render's proxy, which counts as inbound traffic) every 10
 * minutes. Render sets RENDER_EXTERNAL_URL automatically; KEEP_ALIVE_URL
 * overrides it, KEEP_ALIVE=off disables it.
 */
function startKeepAlive() {
  if (['off', 'false', '0'].includes(String(process.env.KEEP_ALIVE || '').toLowerCase())) return;
  const base = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base || typeof fetch !== 'function') return;
  const url = `${base.replace(/\/$/, '')}/api/ping`;
  const intervalMs = 10 * 60 * 1000;
  const ping = async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) console.warn(`[KeepAlive] ${url} responded ${res.status}`);
    } catch (err) {
      console.warn('[KeepAlive] self-ping failed:', err.message);
    }
  };
  const timer = setInterval(ping, intervalMs);
  timer.unref();
  console.log(`[KeepAlive] Self-ping every ${intervalMs / 60000} min -> ${url}`);
}

// Last-resort error handler: log the detail here, never send stack traces or
// internal messages to the browser.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status === 413) return res.status(413).json({ error: 'That request is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  console.error(`[Server Error] ${req.method} ${req.path}:`, err.message);
  if (!res.headersSent) res.status(status >= 400 && status < 600 ? status : 500).json({ error: 'Something went wrong. Please try again.' });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  startKeepAlive();
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (key.startsWith('sk_live')) {
    console.log('⚠️  SERVER STATUS: Running in LIVE mode (sk_live)');
  } else if (key.startsWith('sk_test')) {
    console.log('✅ SERVER STATUS: Running in TEST mode (sk_test)');
  } else {
    console.log('❌ SERVER STATUS: Stripe key not found or invalid format');
  }
});
