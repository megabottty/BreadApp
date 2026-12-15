/**
 * Review links: sent to a customer when their order is completed, so they can
 * review what they actually bought, with or without an account. The token is
 * an HMAC of the order id with a server-only secret, so links can't be guessed
 * or made up for orders that don't exist.
 */
const crypto = require('crypto');

const secret = () => process.env.REVIEW_LINK_SECRET || process.env.SUPABASE_SERVICE_KEY || '';

const reviewToken = (orderId) => {
  const key = secret();
  if (!key || !orderId) return null;
  return crypto.createHmac('sha256', key).update(`review:${orderId}`).digest('hex').slice(0, 32);
};

const isValidReviewToken = (orderId, token) => {
  const expected = reviewToken(orderId);
  if (!expected || typeof token !== 'string' || token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token));
};

/** Stands in for customer_id on a guest's review: stable per order, reveals nothing. */
const guestReviewerId = (orderId) =>
  `guest:${crypto.createHmac('sha256', secret() || 'unset').update(`guest:${orderId}`).digest('hex').slice(0, 16)}`;

const reviewUrl = (frontendUrl, orderId) => {
  const token = reviewToken(orderId);
  if (!token || !frontendUrl) return null;
  return `${frontendUrl.replace(/\/$/, '')}/review/${encodeURIComponent(orderId)}?t=${token}`;
};

/** "Megan Muirhead" -> "Megan M." -- shown on reviews; never the full name. */
const displayName = (fullName) => {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'A customer';
  const first = parts[0].slice(0, 40);
  return parts.length > 1 ? `${first} ${parts[parts.length - 1][0].toUpperCase()}.` : first;
};

/** Rating 1-5 (whole stars) and a non-empty comment up to 1000 characters. */
const validateReview = ({ rating, comment }) => {
  const stars = Number(rating);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { error: 'Please choose 1 to 5 stars.' };
  const text = String(comment ?? '').trim();
  if (!text) return { error: 'Please write a few words about it.' };
  if (text.length > 1000) return { error: 'Please keep your review under 1000 characters.' };
  return { rating: stars, comment: text };
};

/** The distinct recipes in an order (split two-flavor packs count both flavors). */
const orderedRecipeIds = (items) => [...new Set((items || []).map(item => item && item.recipeId).filter(Boolean))];

module.exports = { guestReviewerId, reviewToken, isValidReviewToken, reviewUrl, displayName, validateReview, orderedRecipeIds };
