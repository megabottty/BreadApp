#!/usr/bin/env node
/**
 * Loads recipe methods into the Recipe Book (bakery_recipe_book): batch size,
 * steps and notes, matched to products by exact name. Ingredients are not
 * touched (they live on bakery_recipes and are edited in the calculator).
 *
 * Add each recipe to RECIPES as the baker sends it, then run. Re-running
 * overwrites the entries listed (an upsert), so it's safe to run again.
 * Validation is the same as the app's editor (utils/recipe-book.cjs).
 *
 * Usage: node server/scripts/set-recipe-book.cjs [--dry-run] [--only "Name"]
 *        node server/scripts/set-recipe-book.cjs --list   (products and whether each has a method)
 */
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');
const { cleanBookEntry } = require('../utils/recipe-book.cjs');

const TENANT_SLUG = 'thedailydough';

/**
 * name: the product's exact name on the menu.
 * batchYield: how many items one batch makes.
 * steps: one string per step.
 */
// The plain sourdough method; other loaves build on it.
const PLAIN_SOURDOUGH_STEPS = [
      'Autolyse: Dissolve 100 g of active starter in 300 g of the water in a large bowl. Add 400 g of flour and mix until a shaggy dough forms. Cover and let rest for 1 hour.',
      'Dissolve salt: Sprinkle the 10 g of salt over the top of the dough as evenly as you can, and start your first round of stretch and folds.',
      'Knead & stretch/fold: After your first set of stretch and folds, cover the dough and rest for 30 minutes. With wet hands, gently stretch and fold the dough three more times, rotating the bowl between each fold. Repeat every 30 minutes for a total of 4 sets, until the dough is smooth and manageable.',
      'Bulk rise: Cover and let the dough double in size (typically 3–4 hours, depending on room temperature).',
      'Shape & cold ferment: Turn the dough onto a floured surface. Stretch and shape into a round ball, cover with a bowl, and rest for 30 minutes. Reshape gently into a round, transfer to a basket or bowl lined with a cloth dusted with rice flour (or parchment paper), cover loosely, and refrigerate overnight.',
      'Bake: Preheat a Dutch oven to 475–500°F. Turn the cold dough out onto heat-proof parchment paper and score the top. Put 2–4 ice cubes in the Dutch oven around the bread for steam, cover with the lid, and immediately lower the oven to 425°F. Bake with the lid on for 6 minutes, then take the Dutch oven out, score again in the same spot, and bake with the lid on for another 18–22 minutes. Remove the lid and bake 6–8 minutes more, until golden brown.',
      'Done when the inside reaches 195°F. Don’t cut into it until it has cooled; it keeps cooking as it rests out of the oven.'
];

const RECIPES = [
  // { name: 'Snickerdoodle', batchYield: 13, steps: ['…', '…'], notes: '' },
  {
    name: 'Plain Sourdough Bread',
    batchYield: 1,
    steps: PLAIN_SOURDOUGH_STEPS,
    notes: 'Flour: you can swap 40–80 g of the 400 g for whole grain wheat or spelt.'
  },
  {
    name: 'Cheddar Garlic Bread',
    batchYield: 1,
    steps: [
      ...PLAIN_SOURDOUGH_STEPS.slice(0, 4),
      'Shape, add cheese & garlic, cold ferment: Turn the dough onto a floured surface and gently stretch it out. Spread 114 g of shredded cheddar and about 1½ tsp (7 g) of jarred minced garlic over it, then fold the dough over the fillings and shape into a round ball. Cover with a bowl and rest for 30 minutes. Reshape gently into a round, transfer to a basket or bowl lined with a cloth dusted with rice flour (or parchment paper), cover loosely, and refrigerate overnight.',
      ...PLAIN_SOURDOUGH_STEPS.slice(5)
    ],
    notes: 'Same dough as the Plain Sourdough Bread; the cheese and garlic go in at shaping, right before the basket.'
  },
  {
    name: 'Cinnamon Swirl Sourdough Loaf',
    batchYield: 1,
    steps: [
      ...PLAIN_SOURDOUGH_STEPS.slice(0, 4),
      'Shape, add the cinnamon, cold ferment: Turn the dough onto a floured surface and gently spread it out. Sprinkle 10 g of cinnamon all throughout. Fold or roll the dough up over the cinnamon and shape into a round. Cover with a bowl and rest for 30 minutes. Reshape gently into a round, transfer to a basket or bowl lined with a cloth dusted with rice flour (or parchment paper), cover loosely, and refrigerate overnight.',
      ...PLAIN_SOURDOUGH_STEPS.slice(5)
    ],
    notes: 'Same dough as the Plain Sourdough Bread; the cinnamon goes in at shaping, right before the basket.'
  },
  {
    name: 'Cinnamon Raisin Brown Sugar Butter Sourdough',
    batchYield: 1,
    steps: [
      'Levain: Mix 28 g ripe starter, 28 g flour and 28 g water. Let it ripen 3–4 hours at about 78°F, until doubled, very bubbly, milky-sweet smelling and just about to fall. Keep the dough at 78°F throughout for best results.',
      'Fermentolyse: Mix 80 g of the levain with 280 g of water in a large bowl (warm or cool the water so the dough stays near 78°F). Add 400 g bread flour and mix until a shaggy dough forms. Rest 30 minutes.',
      'Mix: Add 10 g salt and the remaining 20 g of water. Squeeze and pinch the dough through your fingers until it breaks apart and comes back together, then fold, slap and stretch it against the bowl (wet hands help) until the salt and water are fully absorbed and the dough is cohesive and strong. A stand mixer works too.',
      'Stretch & folds: 1 hour into bulk, do the first set (wet hand, pull the dough up and over itself, quarter turn, repeat 4 times), then cover and rest 30 minutes. Set 2: add 100 g raisins and fold them in. Set 3, 30 minutes later: the raisins keep spreading and the dough should feel strong; add a couple more folds if it still feels loose. Set 4, 30 minutes later, is optional.',
      'Finish bulk: Rest the dough somewhere warm for about 2–3 hours more at 78°F, until it has puffed 30–40%, looks aerated, pulls away from the bowl edges and has a few bubbles on the top and sides. If not, give it another 30 minutes or so.',
      'Filling & basket: Mix 44 g softened butter, 48 g brown sugar, 5 g ground cinnamon, about 2 g flour and a pinch of salt into a paste. Line a banneton or bowl, or dust it well with rice flour.',
      'Shape: Turn the dough out and gently pull it into roughly a 12 × 16 inch rectangle (it doesn’t need to be thin). Dollop most of the filling over it, fold one side to the middle and then the other, spread the rest of the filling on top, and roll it up into a cylinder or round. Put it straight into the basket with minimal handling: the sugar pulls moisture out of the dough, so work quickly.',
      'Cold ferment: Cover and refrigerate overnight, about 18–20 hours. (Same-day option: rise 3–4 hours at room temperature instead, then chill it a few minutes in the fridge or freezer before scoring.)',
      'Preheat: Put the Dutch oven, lid on, in the oven and preheat to 500°F; let it heat about 30 minutes.',
      'Score: Take the loaf straight from the fridge, uncover, put parchment on top and flip it onto the parchment. Dust with a little flour if you like and make one slash about 1 inch deep (loaves with inclusions don’t take fancy scoring).',
      'Bake: Lower the loaf on its parchment into the hot Dutch oven, cover, and bake at 450°F for 25 minutes. Remove the lid, lower to 400°F and bake about 20 minutes more, until the inside reaches 205°F. Cool completely before cutting.'
    ],
    notes: 'Scaled from a 500 g flour recipe to 400 g (0.8×). If your oven runs hot or the pot is dark cast iron, put a sheet pan on the rack below and bake the first 25 minutes at 425°F instead of 450°F so the bottom doesn’t burn.'
  },
];

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const listOnly = args.includes('--list');
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 ? args[onlyIdx + 1] : null;

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set (see .env)');
  const supabase = createClient(url, key);

  const { data: tenant, error: tenantError } = await supabase.from('bakery_tenants').select('id').eq('slug', TENANT_SLUG).single();
  if (tenantError || !tenant) throw new Error(`Bakery "${TENANT_SLUG}" not found`);

  const { data: recipes, error } = await supabase
    .from('bakery_recipes').select('id, name, category, is_hidden').eq('tenant_id', tenant.id).order('category').order('name');
  if (error) throw error;

  if (listOnly) {
    const { data: entries, error: bookError } = await supabase
      .from('bakery_recipe_book').select('recipe_id, batch_yield, steps').eq('tenant_id', tenant.id);
    if (bookError) throw bookError;
    const byId = new Map((entries || []).map(e => [e.recipe_id, e]));
    for (const r of recipes) {
      const e = byId.get(r.id);
      const status = e && Array.isArray(e.steps) && e.steps.length ? `method (${e.steps.length} steps, makes ${e.batch_yield})` : 'no method yet';
      console.log(`${r.category.padEnd(8)} ${r.name}${r.is_hidden ? ' [hidden]' : ''}: ${status}`);
    }
    return;
  }

  const byName = new Map(recipes.map(r => [r.name.trim().toLowerCase(), r]));
  const todo = RECIPES.filter(r => !only || r.name === only);
  if (todo.length === 0) {
    console.log(only ? `No entry named "${only}" in RECIPES.` : 'RECIPES is empty: add the next recipe first.');
    return;
  }

  for (const item of todo) {
    const recipe = byName.get(item.name.trim().toLowerCase());
    if (!recipe) {
      console.error(`✗ ${item.name}: no product with that name (try --list).`);
      process.exitCode = 1;
      continue;
    }
    const entry = cleanBookEntry(item);
    if (dryRun) {
      console.log(`• ${recipe.name}: makes ${entry.batch_yield}, ${entry.steps.length} steps${entry.notes ? ', notes' : ''} (dry run)`);
      continue;
    }
    const { error: saveError } = await supabase.from('bakery_recipe_book').upsert({
      recipe_id: recipe.id,
      tenant_id: tenant.id,
      ...entry,
      updated_at: new Date().toISOString()
    }, { onConflict: 'recipe_id' });
    if (saveError) throw new Error(`${recipe.name}: ${saveError.message}`);
    console.log(`✓ ${recipe.name}: makes ${entry.batch_yield}, ${entry.steps.length} steps`);
  }
}

main().catch(err => {
  console.error(err.message);
  process.exit(1);
});
