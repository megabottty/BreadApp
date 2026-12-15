/**
 * Order confirmation messages sent by the server. Both checkout paths (the
 * pay-at-pickup POST in routes/orders.cjs and the Stripe webhook in
 * routes/payments.cjs) send through here, so a customer gets exactly one
 * text and/or one email per order, and the baker gets one order email.
 *
 * Everything a customer typed (name, notes, item names) is HTML-escaped
 * before it goes into an email.
 */
const { venmoHandle, venmoPayUrl } = require('./venmo.cjs');
const { computeCardFee } = require('./checkout-pricing.cjs');
const twilio = require('twilio');
const { sendEmail } = require('./email.cjs');
const { normalizePhone } = require('./phone.cjs');

const twilioPhoneNumber = process.env.TWILIO_PHONE_NUMBER;
const twilioClient = (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN)
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

// The full pickup street address goes only to customers who ordered, never on
// the public site. Set PICKUP_ADDRESS on the server (it's kept out of the code).
const pickupAddress = () => String(process.env.PICKUP_ADDRESS || '').trim();

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;

const wantsSms = (pref) => pref === 'SMS' || pref === 'BOTH';
const wantsEmail = (pref) => pref === 'EMAIL' || pref === 'BOTH';

/** Price shown for one order line: lineTotal if the server priced it, else blank. */
const linePrice = (item) => (item.lineTotal != null ? money(item.lineTotal) : '');

const itemsTableHtml = (items) => {
  const rows = (items || []).map(item => `
    <tr>
      <td style="padding: 6px 8px; border-bottom: 1px solid #eee;">${escapeHtml(item.name || 'Item')}</td>
      <td style="padding: 6px 8px; border-bottom: 1px solid #eee;">${escapeHtml(item.packCount ?? item.quantity ?? 0)}</td>
      <td style="padding: 6px 8px; border-bottom: 1px solid #eee;">${linePrice(item)}</td>
    </tr>`).join('');
  return `
    <table style="width: 100%; border-collapse: collapse;">
      <thead>
        <tr style="background: #f9f9f9;">
          <th style="text-align: left; padding: 6px 8px;">Item</th>
          <th style="text-align: left; padding: 6px 8px;">Qty</th>
          <th style="text-align: left; padding: 6px 8px;">Price</th>
        </tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="3" style="padding: 6px 8px;">No items</td></tr>'}
      </tbody>
    </table>`;
};

const sendSms = async (to, body) => {
  const normalized = normalizePhone(to);
  if (!normalized) return { skipped: 'invalid-phone' };
  if (!twilioClient || !twilioPhoneNumber) {
    console.log('[OrderNotify] Twilio not configured; skipping SMS.');
    return { skipped: 'twilio-not-configured' };
  }
  try {
    const msg = await twilioClient.messages.create({ body, from: twilioPhoneNumber, to: normalized });
    return { sid: msg.sid };
  } catch (err) {
    console.error('[OrderNotify] SMS failed:', err.message);
    return { error: err.message };
  }
};

/**
 * How the customer pays, in one line: paid already, Venmo (with a link that
 * fills in the amount), or at pickup (cash, or card with the processing fee).
 */
const paymentLine = (order) => {
  if (order.paymentStatus === 'PAID') return 'You\'re all paid.';
  if (order.paymentMethod?.type === 'VENMO') {
    return `Please send ${money(order.totalPrice)} on Venmo to @${venmoHandle()}: ${venmoPayUrl(order.totalPrice, order.id)}`;
  }
  const total = Number(order.totalPrice) || 0;
  return `Pay ${money(total)} in cash at pickup, or ${money(total + computeCardFee(total))} by card.`;
};

/**
 * One confirmation to the customer, by text and/or email per their choice.
 * order: { id, customerName, customerPhone, customerEmail, notificationPreference,
 *          pickupDate, items, totalPrice, paymentStatus }
 */
const sendCustomerConfirmation = async (order, { skipSms = false } = {}) => {
  const pref = order.notificationPreference || 'NONE';
  const name = order.customerName || 'there';
  const paidLine = paymentLine(order);

  if (!skipSms && wantsSms(pref) && order.customerPhone) {
    await sendSms(
      order.customerPhone,
      `Hi ${name}, thanks for your order from The Daily Dough! Order #${order.id}` +
      (order.pickupDate ? ` for pickup ${order.pickupDate}` : '') +
      `. ${paidLine}` +
      (pickupAddress() ? ` Pickup is at ${pickupAddress()}.` : '') +
      ` We'll text you when it's ready.`
    );
  }

  if (wantsEmail(pref) && order.customerEmail) {
    await sendEmail({
      to: order.customerEmail,
      subject: `Order confirmation #${order.id}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px;">
          <h2 style="color: #7D8F69;">Thanks for your order!</h2>
          <p>Hi ${escapeHtml(name)},</p>
          <p>Your confirmation number is <strong>#${escapeHtml(order.id)}</strong>.</p>
          ${order.pickupDate ? `<p><strong>Pickup:</strong> ${escapeHtml(order.pickupDate)}</p>` : ''}
          ${pickupAddress() ? `<p><strong>Pickup address:</strong> ${escapeHtml(pickupAddress())}</p>` : ''}
          ${itemsTableHtml(order.items)}
          ${Number(order.taxAmount) > 0 ? `<p style="margin-top: 16px;"><strong>Sales tax:</strong> ${money(order.taxAmount)}</p>` : ''}
          ${Number(order.processingFee) > 0 ? `<p><strong>Card processing fee:</strong> ${money(order.processingFee)}</p>` : ''}
          <p style="margin-top: 16px;"><strong>Total:</strong> ${money(order.totalPrice)}</p>
          <p>${escapeHtml(paidLine)} We'll let you know as soon as it's ready.</p>
        </div>`
    });
  }
};

/** The order email to the bakery (separate from baker-notify's text/email switches). */
const sendBakerOrderEmail = async (supabase, tenantId, order) => {
  let tenant = null;
  try {
    ({ data: tenant } = await supabase.from('bakery_tenants').select('name, email').eq('id', tenantId).single());
  } catch { /* fall through to env fallbacks */ }

  const recipient = process.env.ORDER_NOTIFICATION_EMAIL || tenant?.email || process.env.DEFAULT_CONTACT_EMAIL;
  if (!recipient) {
    console.warn('[OrderNotify] No bakery email configured; skipping baker order email.');
    return;
  }

  await sendEmail({
    to: recipient,
    subject: `New Order: ${order.id}`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px;">
        <h2 style="color: #7D8F69;">New Order Received</h2>
        <p><strong>Bakery:</strong> ${escapeHtml(tenant?.name || 'Your Bakery')}</p>
        <p><strong>Order ID:</strong> ${escapeHtml(order.id)}</p>
        <p><strong>Customer:</strong> ${escapeHtml(order.customerName || 'Guest')}</p>
        <p><strong>Payment:</strong> ${order.paymentStatus === 'PAID' ? 'Paid by card' : (order.paymentMethod?.type === 'VENMO' ? 'Venmo (check it arrived)' : 'Pay at pickup')}</p>
        <p><strong>Pickup Date:</strong> ${escapeHtml(order.pickupDate || 'N/A')}</p>
        ${order.notes ? `<p><strong>Notes:</strong> ${escapeHtml(order.notes)}</p>` : ''}
        <hr>
        ${itemsTableHtml(order.items)}
        ${Number(order.taxAmount) > 0 ? `<p style="margin-top: 16px;"><strong>Sales tax:</strong> ${money(order.taxAmount)}</p>` : ''}
          ${Number(order.processingFee) > 0 ? `<p><strong>Card processing fee:</strong> ${money(order.processingFee)}</p>` : ''}
          <p style="margin-top: 16px;"><strong>Total:</strong> ${money(order.totalPrice)}</p>
      </div>`
  });
};

/** The one text a new subscriber gets (instead of the plain order confirmation text). */
const sendSubscriptionWelcome = async (order, subs, firstDateLabel) => {
  if (!wantsSms(order.notificationPreference) || !order.customerPhone || subs.length === 0) return;
  const what = subs.length === 1 ? `${subs[0].quantity} × ${subs[0].recipe_name}` : `${subs.length} weekly bakes`;
  await sendSms(
    order.customerPhone,
    `Hi ${order.customerName || 'there'}, it's Megan at The Daily Dough 🍞 Your weekly subscription for ${what} is confirmed ` +
    `(order #${order.id}). First pickup: ${firstDateLabel}` +
    (pickupAddress() ? ` at ${pickupAddress()}` : '') +
    `. I'll text you each Thursday to confirm or skip.`
  );
};

/**
 * "How was it?" after pickup: one message, by email when they get emails
 * (else by text), linking to a page where they review what they ordered.
 */
const sendReviewRequest = async ({ orderId, customerName, customerEmail, customerPhone, notificationPreference, url }) => {
  const pref = notificationPreference || 'NONE';
  const name = String(customerName || '').trim().split(/\s+/)[0] || 'there';
  if (wantsEmail(pref) && customerEmail) {
    await sendEmail({
      to: customerEmail,
      subject: 'How was your bread?',
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #eee; padding: 20px;">
          <h2 style="color: #7D8F69;">How was it?</h2>
          <p>Hi ${escapeHtml(name)},</p>
          <p>Thanks for picking up order #${escapeHtml(orderId)} from The Daily Dough. If you have a minute, I'd love to hear what you thought. Honest reviews help other neighbors find good bread (and help me bake it better).</p>
          <p style="margin: 24px 0;"><a href="${escapeHtml(url)}" style="background: #677656; color: #fff; padding: 12px 20px; border-radius: 8px; text-decoration: none;">Leave a review</a></p>
          <p style="color: #888; font-size: 13px;">No account needed. This link is just for your order.</p>
        </div>`
    });
    return;
  }
  if (wantsSms(pref) && customerPhone) {
    await sendSms(customerPhone, `Hi ${name}, thanks for picking up your Daily Dough order! How was it? I'd love an honest review: ${url}`);
  }
};

module.exports = { escapeHtml, sendCustomerConfirmation, sendBakerOrderEmail, sendSubscriptionWelcome, sendReviewRequest };
