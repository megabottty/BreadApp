#!/usr/bin/env node
/**
 * One-off: converts the bagel recipes from "one batch of dough" to "one
 * bagel", and sets 4 / 8 / 12 pack pricing.
 *
 * Every other part of the app treats a recipe as ONE item: the ledger and
 * analytics charge recipe cost × items sold, and the orders manager, prep
 * timeline and shopping list scale ingredient weights × items ordered. The
 * bagels were entered as a whole 12-bagel batch, so an 8-pack would have
 * been costed and prepped as 8 batches. Dividing the ingredients by the
 * batch yield fixes all of those at once with no code change.
 *
 * Ingredient `weight` and `amount` (both grams here) are divided by
 * BATCH_YIELD; the stored per-ingredient `cost` snapshot is divided too
 * (it's recalculated on load anyway). Baker's percentages, cost per gram and
 * hydration don't change. Recipes already at one-bagel size (dough under
 * MAX_SINGLE_BAGEL_GRAMS) are skipped, so it's safe to re-run.
 *
 * Usage: node server/scripts/bagels-per-bagel.cjs [--dry-run]
 */
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');

// ---- Config ---------------------------------------------------------------
const RECIPE_NAMES = [
  'Everything Flavored Bagels',
  'Poppy Seed Bagels',
  'Cinnamon Raisin Bagels',
  'Plain Bagels',
  'Pumpernickel Bagels'
];
/** Bagels one batch of the current recipe makes. */
const BATCH_YIELD = 12;
/** Finished (baked) weight of one bagel, in grams — shown to customers. */
const BAKED_BAGEL_GRAMS = 165;
/** Pack sizes → total pack price. Base `price` is set to the smallest pack's. */
const PACK_PRICES = { 4: 12, 8: 20, 12: 28 };
/** A recipe whose dough is already under this is treated as converted. */
const MAX_SINGLE_BAGEL_GRAMS = 500;
// ---------------------------------------------------------------------------

const dryRun = process.argv.includes('--dry-run');

if (!(Number(BAKED_BAGEL_GRAMS) > 0) && !dryRun) {
  console.error('[Bagels] Set BAKED_BAGEL_GRAMS to one baked bagel\'s weight first.');
  process.exit(1);
}

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_KEY in environment.');
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey);

const round1 = (n) => Math.round(n * 10) / 10;

/** Keeps each existing pack's id (carts may hold it); new sizes get the
 * `${size}-pack` id the admin pack editor would assign. */
function buildPackOptions(existing) {
  return Object.entries(PACK_PRICES)
    .map(([size, price]) => ({ size: Number(size), price }))
    .sort((a, b) => a.size - b.size)
    .map(({ size, price }) => {
      const prior = (existing || []).find(p => Number(p.size) === size);
      return { id: prior ? prior.id : `${size}-pack`, label: `${size} Pack`, size, price };
    });
}

function scaleIngredient(ing) {
  const scaled = { ...ing, weight: round1(Number(ing.weight) / BATCH_YIELD) };
  if (ing.amount !== undefined && ing.amount !== null && (ing.unit === 'g' || !ing.unit)) {
    scaled.amount = round1(Number(ing.amount) / BATCH_YIELD);
  }
  if (typeof ing.cost === 'number') scaled.cost = ing.cost / BATCH_YIELD;
  return scaled;
}

async function main() {
  console.log(`[Bagels] ${BATCH_YIELD} bagels per batch, baked bagel ${BAKED_BAGEL_GRAMS ?? '(not set)'}g${dryRun ? ' -- DRY RUN' : ''}`);

  const { data: recipes, error } = await supabase
    .from('bakery_recipes')
    .select('id, name, price, ingredients, item_weight_grams, pack_options')
    .in('name', RECIPE_NAMES);
  if (error) throw new Error(error.message);

  const missing = RECIPE_NAMES.filter(n => !recipes.some(r => r.name === n));
  if (missing.length) console.warn(`  missing: ${missing.join(', ')}`);

  for (const recipe of recipes) {
    const ingredients = recipe.ingredients || [];
    const doughGrams = ingredients.reduce((sum, ing) => sum + Number(ing.weight || 0), 0);
    const alreadySingle = doughGrams < MAX_SINGLE_BAGEL_GRAMS;
    const newIngredients = alreadySingle ? ingredients : ingredients.map(scaleIngredient);
    const newDough = newIngredients.reduce((sum, ing) => sum + Number(ing.weight || 0), 0);
    const packOptions = buildPackOptions(recipe.pack_options);
    const basePrice = packOptions[0].price;

    console.log(`  ${recipe.name}`);
    console.log(`    dough   ${round1(doughGrams)}g -> ${round1(newDough)}g${alreadySingle ? ' (already one bagel, unchanged)' : ''}`);
    if (!alreadySingle) {
      newIngredients.forEach((ing, i) => console.log(`            ${ing.name}: ${ingredients[i].weight}g -> ${ing.weight}g`));
    }
    console.log(`    item    ${recipe.item_weight_grams}g -> ${BAKED_BAGEL_GRAMS ?? '?'}g`);
    console.log(`    price   $${recipe.price} -> $${basePrice}; packs ${packOptions.map(p => `${p.label} $${p.price}`).join(', ')}`);

    if (dryRun) continue;
    const { error: updateError } = await supabase
      .from('bakery_recipes')
      .update({ ingredients: newIngredients, item_weight_grams: BAKED_BAGEL_GRAMS, price: basePrice, pack_options: packOptions })
      .eq('id', recipe.id);
    if (updateError) throw new Error(`Updating ${recipe.name}: ${updateError.message}`);
  }
  console.log('[Bagels] Done.');
}

main().catch(err => {
  console.error('[Bagels] Failed:', err.message);
  process.exit(1);
});
