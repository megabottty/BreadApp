#!/usr/bin/env node
/**
 * One-off: corrects pantry items whose package price and package weight were
 * entered in each other's fields (e.g. "$2040 for 17 g" instead of "$17 for
 * 2040 g"), which made the Double Chocolate Chip and Pumpkin Swirl loaves
 * cost ~$20,000 each and drove the ledger's total profit deeply negative.
 *
 * Fixes both places the price lives: the pantry row in
 * `bakery_ingredient_costs`, and the copy snapshotted into each recipe's
 * `ingredients` JSON in `bakery_recipes` (recipes don't re-read the pantry).
 * Only rows still holding the exact bad values are touched, so it's safe to
 * re-run.
 *
 * Usage: node server/scripts/fix-swapped-pack-prices.cjs [--dry-run]
 */
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');

// ---- Config ---------------------------------------------------------------
/** name (case-insensitive) -> the bad values to look for, and the real ones. Weights in grams. */
const FIXES = [
  { name: 'Chocolate Chips', bad: { price: 2040, weight: 17 }, good: { price: 17, weight: 2040 } },
  { name: 'Cocoa Powder', bad: { price: 709, weight: 15 }, good: { price: 15, weight: 709 } },
  { name: 'pumpkin puree', bad: { price: 425, weight: 3 }, good: { price: 3, weight: 425 } }
];
// ---------------------------------------------------------------------------

const dryRun = process.argv.includes('--dry-run');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_KEY in environment.');
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey);

const norm = (s) => String(s || '').trim().toLowerCase();
const isBad = (fix, price, weight) => Number(price) === fix.bad.price && Number(weight) === fix.bad.weight;
const fixFor = (name) => FIXES.find(f => norm(f.name) === norm(name));

async function fixPantry() {
  const { data, error } = await supabase
    .from('bakery_ingredient_costs')
    .select('id, name, bulk_price, bulk_weight, pack_size, pack_unit');
  if (error) throw new Error(error.message);

  for (const row of data) {
    const fix = fixFor(row.name);
    if (!fix || !isBad(fix, row.bulk_price, row.bulk_weight)) continue;
    console.log(`  pantry  ${row.name} (#${row.id}): $${row.bulk_price} / ${row.bulk_weight}g  ->  $${fix.good.price} / ${fix.good.weight}g`);
    if (dryRun) continue;
    const { error: updateError } = await supabase
      .from('bakery_ingredient_costs')
      .update({ bulk_price: fix.good.price, bulk_weight: fix.good.weight, pack_size: fix.good.weight, pack_unit: 'g', updated_at: new Date().toISOString() })
      .eq('id', row.id);
    if (updateError) throw new Error(`Updating pantry ${row.name}: ${updateError.message}`);
  }
}

async function fixRecipes() {
  const { data, error } = await supabase.from('bakery_recipes').select('id, name, ingredients');
  if (error) throw new Error(error.message);

  for (const recipe of data) {
    let changed = false;
    const ingredients = (recipe.ingredients || []).map(ing => {
      const fix = fixFor(ing.name);
      if (!fix || !isBad(fix, ing.bulkPrice, ing.bulkWeight)) return ing;
      changed = true;
      console.log(`  recipe  ${recipe.name} / ${ing.name}: $${ing.bulkPrice} / ${ing.bulkWeight}g  ->  $${fix.good.price} / ${fix.good.weight}g`);
      return { ...ing, bulkPrice: fix.good.price, bulkWeight: fix.good.weight };
    });
    if (!changed || dryRun) continue;
    const { error: updateError } = await supabase.from('bakery_recipes').update({ ingredients }).eq('id', recipe.id);
    if (updateError) throw new Error(`Updating recipe ${recipe.name}: ${updateError.message}`);
  }
}

async function main() {
  console.log(`[Fix Pack Prices]${dryRun ? ' -- DRY RUN' : ''}`);
  await fixPantry();
  await fixRecipes();
  console.log('[Fix Pack Prices] Done.');
}

main().catch(err => {
  console.error('[Fix Pack Prices] Failed:', err.message);
  process.exit(1);
});
