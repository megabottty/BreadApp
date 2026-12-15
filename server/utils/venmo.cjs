/**
 * Venmo for pay-later orders: the bakery's handle (VENMO_HANDLE, no "@") and
 * a link that opens Venmo with the amount and order number filled in.
 */
const venmoHandle = () => String(process.env.VENMO_HANDLE || 'megan-muirhead').trim().replace(/^@/, '');

const venmoPayUrl = (amount, orderId) => {
  const params = new URLSearchParams({
    txn: 'pay',
    amount: (Math.round((Number(amount) || 0) * 100) / 100).toFixed(2),
    note: `The Daily Dough order #${orderId}`
  });
  return `https://venmo.com/${encodeURIComponent(venmoHandle())}?${params.toString()}`;
};

module.exports = { venmoHandle, venmoPayUrl };
