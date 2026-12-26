/**
 * Reads a grocery receipt photo with Claude and returns its lines, each
 * matched to one of the baker's pantry items when possible. Nothing is saved
 * here: the baker reviews and edits the lines before anything touches stock.
 * Needs ANTHROPIC_API_KEY; without it the feature reports itself as off.
 */
const AnthropicModule = require('@anthropic-ai/sdk');

const Anthropic = AnthropicModule.default || AnthropicModule;
const MODEL = 'claude-opus-5-5';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const UNITS = ['g', 'kg', 'oz', 'lb', 'cup', 'tbsp', 'tsp', 'each'];

let client = null;
function isEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}
function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['store', 'date', 'total', 'lines'],
  properties: {
    store: { type: ['string', 'null'] },
    date: { type: ['string', 'null'], description: 'Purchase date as YYYY-MM-DD, if printed' },
    total: { type: ['number', 'null'], description: 'Receipt grand total in dollars' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'pantryItem', 'quantity', 'unit', 'price', 'isIngredient'],
        properties: {
          text: { type: 'string', description: 'The line as printed, expanded if abbreviated' },
          pantryItem: { type: ['string', 'null'], description: 'Exact name from the pantry list, or null if none fits' },
          quantity: { type: ['number', 'null'], description: 'Total amount bought (package size × count)' },
          unit: { type: ['string', 'null'], enum: [...UNITS, null] },
          price: { type: ['number', 'null'], description: 'Line total in dollars' },
          isIngredient: { type: 'boolean', description: 'False for non-food items, bags, tax, deposits, etc.' }
        }
      }
    }
  }
};

/** "data:image/jpeg;base64,..." -> { mediaType, data } after size/type checks. */
function parseDataUrl(dataUrl) {
  const match = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!match || !MEDIA_TYPES.has(match[1])) {
    throw Object.assign(new Error('Send the receipt as a JPEG or PNG photo.'), { status: 400 });
  }
  const bytes = Math.floor(match[2].length * 3 / 4);
  if (bytes > MAX_IMAGE_BYTES) throw Object.assign(new Error('That photo is too large. Try again.'), { status: 413 });
  return { mediaType: match[1], data: match[2] };
}

function buildPrompt(pantryNames) {
  return [
    'This is a photo of a grocery receipt from a home bakery owner. List every purchased line.',
    'For each line, pick the matching item from the pantry list below (use the name exactly as written there), or null if none fits.',
    'Quantity is the total amount bought: a "25 LB FLOUR" line is quantity 25, unit "lb"; "2 @ BUTTER 16OZ" is quantity 32, unit "oz"; "EGGS 18CT" is quantity 18, unit "each".',
    'If the size is not printed but the product clearly has a standard size, use it. If you cannot tell, use null.',
    'Mark non-ingredient lines (bags, paper towels, tax, totals, discounts, deposits) with isIngredient false.',
    '',
    'Pantry list:',
    ...pantryNames.map(n => `- ${n}`)
  ].join('\n');
}

/** Keeps only well-formed lines and drops pantry matches that aren't real pantry names. */
function cleanResult(raw, pantryNames) {
  const pantry = new Set(pantryNames);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const lines = (Array.isArray(raw && raw.lines) ? raw.lines : []).slice(0, 80).map((line) => ({
    text: String((line && line.text) || '').slice(0, 120),
    pantryItem: line && pantry.has(line.pantryItem) ? line.pantryItem : null,
    quantity: num(line && line.quantity),
    unit: line && UNITS.includes(line.unit) ? line.unit : null,
    price: num(line && line.price),
    isIngredient: Boolean(line && line.isIngredient)
  })).filter(line => line.text);
  return {
    store: raw && typeof raw.store === 'string' ? raw.store.slice(0, 80) : null,
    date: raw && /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : null,
    total: num(raw && raw.total),
    lines
  };
}

/**
 * @param {string} dataUrl receipt photo as a data URL
 * @param {string[]} pantryNames the baker's pantry item names
 */
async function scanReceipt(dataUrl, pantryNames, { anthropic = null } = {}) {
  const { mediaType, data } = parseDataUrl(dataUrl);
  const api = anthropic || getClient();
  const response = await api.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: RECEIPT_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
        { type: 'text', text: buildPrompt(pantryNames) }
      ]
    }]
  });
  if (response.stop_reason === 'refusal') {
    throw Object.assign(new Error('Couldn\'t read that receipt. Try another photo.'), { status: 422 });
  }
  if (response.stop_reason === 'max_tokens') {
    throw Object.assign(new Error('That receipt is too long to read in one go. Try photographing half at a time.'), { status: 422 });
  }
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Couldn\'t read that receipt. Try a clearer, flatter photo.'), { status: 422 });
  }
  return cleanResult(parsed, pantryNames);
}

module.exports = { isEnabled, scanReceipt, parseDataUrl, cleanResult, buildPrompt, RECEIPT_SCHEMA, MODEL };
