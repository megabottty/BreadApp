#!/usr/bin/env node
/**
 * One-off: replaces a bagel recipe's ingredients with the baker's own
 * whole-batch recipe, converted to one bagel.
 *
 * The bagel flavors were cloned from Everything Flavored Bagels, so every
 * flavor carried the Everything seasoning. Each entry in FLAVORS below is
 * the batch exactly as the baker makes it (grams for BATCH_YIELD bagels);
 * the script divides by BATCH_YIELD, since recipes are one item each (see
 * bagels-per-bagel.cjs).
 *
 * Each ingredient is looked up in the pantry (`bakery_ingredient_costs`) by
 * name, and its package price/weight copied in so the cost is right. If an
 * ingredient already exists in the recipe, its nutrition is kept; otherwise
 * the pantry's nutrition, else the `nutrition` given here. A missing pantry
 * item aborts that recipe rather than saving it unpriced.
 *
 * Usage: node server/scripts/set-bagel-flavor.cjs [--dry-run] [recipe name...]
 *   With names, only those recipes are updated.
 */
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');

// ---- Config ---------------------------------------------------------------
const BATCH_YIELD = 12;

/** Nutrition (per 100 g) for ingredients that have none in the pantry. */
const NUTRITION = {
  // Same as regular sugar for practical purposes.
  'Sugar in the raw': { caloriesPer100g: 387, proteinPer100g: 0, carbsPer100g: 100, fatPer100g: 0 },
  // USDA FoodData Central, "Spices, poppy seed".
  'Poppy seed seasoning': { caloriesPer100g: 525, proteinPer100g: 18, carbsPer100g: 28.1, fatPer100g: 41.6 },
  // USDA FoodData Central, "Raisins, seedless".
  'Raisins': { caloriesPer100g: 299, proteinPer100g: 3.1, carbsPer100g: 79.2, fatPer100g: 0.5 },
  // Matches MOCK_INGREDIENTS_DB in src/app/logic/bakers-math.ts.
  'Cinnamon': { caloriesPer100g: 247, proteinPer100g: 4, carbsPer100g: 81, fatPer100g: 1.2 },
  // USDA FoodData Central: "Cocoa, dry powder, unsweetened", "Molasses", "Spices, caraway seed".
  'Cocoa Powder': { caloriesPer100g: 228, proteinPer100g: 19.6, carbsPer100g: 57.9, fatPer100g: 13.7 },
  'Molasses': { caloriesPer100g: 290, proteinPer100g: 0, carbsPer100g: 74.7, fatPer100g: 0.1 },
  'Caraway Seed': { caloriesPer100g: 333, proteinPer100g: 19.8, carbsPer100g: 49.9, fatPer100g: 14.6 }
};

const BASE_DOUGH = [
  { pantry: 'Starter', grams: 332, type: 'LEVAIN' },
  { pantry: 'Water', grams: 519, type: 'WATER' },
  { pantry: 'Bread Flour', grams: 1112, type: 'FLOUR' },
  { pantry: 'Sugar in the raw', grams: 54, type: 'INCLUSION' },
  { pantry: 'Maple Syrup', grams: 54, type: 'INCLUSION' },
  { pantry: 'Salt', grams: 22, type: 'SALT' }
];

/** recipe name -> whole-batch ingredients, as the baker gave them. */
const FLAVORS = {
  'Poppy Seed Bagels': [
    ...BASE_DOUGH,
    { pantry: 'Poppy seed seasoning', grams: 30, type: 'INCLUSION' }
  ],
  // Less water / more flour than the base dough — the raisins add moisture.
  'Cinnamon Raisin Bagels': [
    { pantry: 'Starter', grams: 332, type: 'LEVAIN' },
    { pantry: 'Water', grams: 469, type: 'WATER' },
    { pantry: 'Bread Flour', grams: 1132, type: 'FLOUR' },
    { pantry: 'Sugar in the raw', grams: 54, type: 'INCLUSION' }, // turbinado
    { pantry: 'Maple Syrup', grams: 54, type: 'INCLUSION' },
    { pantry: 'Salt', grams: 22, type: 'SALT' },
    { pantry: 'Raisins', grams: 150, type: 'INCLUSION' },
    { pantry: 'Cinnamon', grams: 12, type: 'INCLUSION' }
  ],
  // No topping; a little less water than the base dough.
  'Plain Bagels': [
    { pantry: 'Starter', grams: 332, type: 'LEVAIN' },
    { pantry: 'Water', grams: 464, type: 'WATER' },
    { pantry: 'Bread Flour', grams: 1112, type: 'FLOUR' },
    { pantry: 'Sugar in the raw', grams: 54, type: 'INCLUSION' }, // turbinado
    { pantry: 'Maple Syrup', grams: 54, type: 'INCLUSION' },
    { pantry: 'Salt', grams: 22, type: 'SALT' }
  ],
  // Cocoa + molasses for the dark color, caraway for the classic flavor.
  'Pumpernickel Bagels': [
    { pantry: 'Starter', grams: 332, type: 'LEVAIN' },
    { pantry: 'Water', grams: 440, type: 'WATER' },
    { pantry: 'Bread Flour', grams: 1112, type: 'FLOUR' },
    { pantry: 'Sugar in the raw', grams: 54, type: 'INCLUSION' },
    { pantry: 'Maple Syrup', grams: 54, type: 'INCLUSION' },
    { pantry: 'Salt', grams: 22, type: 'SALT' },
    { pantry: 'Cocoa Powder', grams: 24, type: 'INCLUSION' },
    { pantry: 'Molasses', grams: 90, type: 'INCLUSION' },
    { pantry: 'Caraway Seed', grams: 10, type: 'INCLUSION' }
  ]
};
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const only = args.filter(a => a !== '--dry-run');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_KEY in environment.');
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey);

const round1 = (n) => Math.round(n * 10) / 10;
const norm = (s) => String(s || '').trim().toLowerCase();

function costOf(ing) {
  const bw = Number(ing.bulkWeight);
  if (ing.bulkPrice && bw > 0) return (Number(ing.bulkPrice) / bw) * ing.weight;
  if (ing.costPerUnit !== null && ing.costPerUnit !== undefined) return (Number(ing.costPerUnit) / 100) * ing.weight;
  return 0;
}

async function main() {
  const targets = Object.keys(FLAVORS).filter(name => only.length === 0 || only.includes(name));
  if (targets.length === 0) {
    console.error(`[Bagel Flavor] Nothing to do. Configured: ${Object.keys(FLAVORS).join(', ')}`);
    process.exit(1);
  }
  console.log(`[Bagel Flavor] ${targets.join(', ')}${dryRun ? ' -- DRY RUN' : ''}`);

  const { data: recipes, error } = await supabase.from('bakery_recipes').select('id, tenant_id, name, price, ingredients').in('name', targets);
  if (error) throw new Error(error.message);

  for (const name of targets) {
    const recipe = recipes.find(r => r.name === name);
    if (!recipe) { console.warn(`  skip    ${name}: recipe not found`); continue; }

    const { data: pantry, error: pantryError } = await supabase
      .from('bakery_ingredient_costs')
      .select('name, bulk_price, bulk_weight, cost_per_unit, nutrition, is_archived')
      .eq('tenant_id', recipe.tenant_id);
    if (pantryError) throw new Error(pantryError.message);

    const missing = [];
    const ingredients = FLAVORS[name].map(entry => {
      // Prefer an active pantry row whose name matches exactly, then any case-insensitive match.
      const matches = pantry.filter(p => norm(p.name) === norm(entry.pantry) && !p.is_archived);
      const row = matches.find(p => p.name === entry.pantry) || matches[0];
      if (!row) { missing.push(entry.pantry); return null; }
      const prior = (recipe.ingredients || []).find(i => norm(i.name) === norm(row.name));
      const grams = round1(entry.grams / BATCH_YIELD);
      const ing = {
        name: row.name,
        type: entry.type,
        weight: grams,
        amount: grams,
        unit: 'g',
        bulkPrice: row.bulk_price === null ? 0 : Number(row.bulk_price),
        bulkWeight: row.bulk_weight === null ? 0 : Number(row.bulk_weight),
        costPerUnit: row.cost_per_unit === null ? null : Number(row.cost_per_unit),
        nutrition: prior?.nutrition || row.nutrition || NUTRITION[row.name] || undefined
      };
      return { ...ing, cost: costOf(ing) };
    });

    if (missing.length) {
      console.error(`  ERROR   ${name}: not in pantry: ${missing.join(', ')} -- recipe not changed`);
      continue;
    }

    const before = (recipe.ingredients || []).map(i => `${i.name} ${i.weight}g`).join(', ');
    const total = ingredients.reduce((s, i) => s + i.cost, 0);
    const dough = ingredients.reduce((s, i) => s + i.weight, 0);
    console.log(`  ${name}`);
    console.log(`    before  ${before}`);
    ingredients.forEach(i => console.log(`    after   ${i.name}: ${i.weight}g  ($${i.cost.toFixed(3)})${i.nutrition ? '' : '  [no nutrition]'}`));
    console.log(`    one bagel: ${round1(dough)}g dough, ingredient cost $${total.toFixed(2)}`);

    if (dryRun) continue;
    const { error: updateError } = await supabase.from('bakery_recipes').update({ ingredients }).eq('id', recipe.id);
    if (updateError) throw new Error(`Updating ${name}: ${updateError.message}`);
  }
  console.log('[Bagel Flavor] Done.');
}

main().catch(err => {
  console.error('[Bagel Flavor] Failed:', err.message);
  process.exit(1);
});
