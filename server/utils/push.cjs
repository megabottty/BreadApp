/**
 * Web Push to the baker's own devices (the installed site on her phone).
 * Subscriptions live in bakery_push_subscriptions; endpoints the push service
 * reports as gone (404/410) are deleted. Never throws into the caller.
 * Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT (mailto: or https:).
 */
const webpush = require('web-push');

const TABLE = 'bakery_push_subscriptions';

let configured = null;
/** True once VAPID keys are set; push is silently off without them. */
function isConfigured() {
  if (configured !== null) return configured;
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return (configured = false);
  const subject = process.env.VAPID_SUBJECT || 'https://thedailydough.store';
  try {
    webpush.setVapidDetails(subject, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    configured = true;
  } catch (err) {
    console.warn('[Push] Invalid VAPID settings:', err.message);
    configured = false;
  }
  return configured;
}

function publicKey() {
  return isConfigured() ? process.env.VAPID_PUBLIC_KEY : null;
}

/** Checks a PushSubscription JSON from the browser; returns the row fields or null. */
function parseSubscription(body) {
  const endpoint = body && typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
  const keys = (body && body.keys) || {};
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 2000) return null;
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' || !keys.p256dh || !keys.auth) return null;
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

async function saveSubscription(supabase, { tenantId, userId, userAgent, subscription }) {
  const row = {
    tenant_id: tenantId,
    user_id: userId || null,
    user_agent: userAgent ? String(userAgent).slice(0, 300) : null,
    ...subscription
  };
  const { error } = await supabase.from(TABLE).upsert(row, { onConflict: 'endpoint' });
  if (error) throw error;
}

async function removeSubscription(supabase, tenantId, endpoint) {
  const { error } = await supabase.from(TABLE).delete().eq('tenant_id', tenantId).eq('endpoint', endpoint);
  if (error) throw error;
}

/**
 * Sends `payload` ({ title, body, url, tag }) to every device of the tenant.
 * @returns {Promise<{ sent: number, removed: number, skipped?: string }>}
 */
async function sendPush(supabase, tenantId, payload, { sender = webpush } = {}) {
  const result = { sent: 0, removed: 0 };
  if (sender === webpush && !isConfigured()) return { ...result, skipped: 'push not configured' };
  let subs;
  try {
    const { data, error } = await supabase.from(TABLE).select('id, endpoint, p256dh, auth').eq('tenant_id', tenantId);
    if (error) throw error;
    subs = data || [];
  } catch (err) {
    console.warn('[Push] Could not load subscriptions:', err.message);
    return { ...result, skipped: 'no subscriptions table' };
  }
  if (subs.length === 0) return { ...result, skipped: 'no devices' };

  const body = JSON.stringify(payload);
  await Promise.all(subs.map(async (sub) => {
    try {
      await sender.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        { TTL: 60 * 60 * 24, urgency: 'high' }
      );
      result.sent++;
    } catch (err) {
      if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        await supabase.from(TABLE).delete().eq('id', sub.id);
        result.removed++;
      } else {
        console.warn('[Push] Send failed:', err && (err.body || err.message));
      }
    }
  }));
  return result;
}

module.exports = { isConfigured, publicKey, parseSubscription, saveSubscription, removeSubscription, sendPush };
