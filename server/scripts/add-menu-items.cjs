#!/usr/bin/env node
/**
 * Adds new products to the menu from a batch recipe.
 *
 * Every recipe in the app is ONE item (the ledger, prep timeline, shopping
 * list and nutrition all multiply by quantity), so each batch below is divided
 * by its yield before saving. Ingredient prices come from the bakery's pantry
 * (bakery_ingredient_costs) when it has the ingredient; nutrition comes from
 * the pantry, else the per-100g values listed here.
 *
 * Photos are uploaded through utils/image-storage.cjs, which also makes the
 * phone-sized and card-cropped renditions.
 *
 * Products whose name already exists for the bakery are skipped, so it's safe
 * to re-run after adding the next product to PRODUCTS.
 *
 * Usage: node server/scripts/add-menu-items.cjs [--dry-run] [--only "Name"]
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { uploadInlineImage } = require('../utils/image-storage.cjs');

const TENANT_SLUG = 'thedailydough';

/** Same price for every cookie: 1 for $3, 6 for $12, 12 for $22. */
const COOKIE_PACKS = [
  { id: '1-pack', label: 'Single', size: 1, price: 3 },
  { id: '6-pack', label: '6 Pack', size: 6, price: 12 },
  { id: '12-pack', label: '12 Pack', size: 12, price: 22 }
];

/** Per-100g nutrition for ingredients the pantry has no nutrition for. */
const NUTRITION = {
  'Bread Flour': { caloriesPer100g: 364, proteinPer100g: 12, carbsPer100g: 76, fatPer100g: 1.5 },
  // 100% hydration starter: half flour, half water.
  'Starter': { caloriesPer100g: 182, proteinPer100g: 6, carbsPer100g: 38, fatPer100g: 0.75 },
  'Salt': { caloriesPer100g: 0, proteinPer100g: 0, carbsPer100g: 0, fatPer100g: 0 },
  'Baking Soda': { caloriesPer100g: 0, proteinPer100g: 0, carbsPer100g: 0, fatPer100g: 0 },
  'Cinnamon': { caloriesPer100g: 247, proteinPer100g: 4, carbsPer100g: 81, fatPer100g: 1.2 },
  'Butter': { caloriesPer100g: 717, proteinPer100g: 0.9, carbsPer100g: 0.1, fatPer100g: 81 },
  'Sugar': { caloriesPer100g: 387, proteinPer100g: 0, carbsPer100g: 100, fatPer100g: 0 },
  // Turbinado: essentially sucrose, same as granulated.
  'Sugar in the raw': { caloriesPer100g: 387, proteinPer100g: 0, carbsPer100g: 100, fatPer100g: 0 },
  'Brown Sugar': { caloriesPer100g: 380, proteinPer100g: 0, carbsPer100g: 98, fatPer100g: 0 },
  'Egg': { caloriesPer100g: 155, proteinPer100g: 13, carbsPer100g: 1.1, fatPer100g: 11 },
  'Vanilla Extract': { caloriesPer100g: 288, proteinPer100g: 0, carbsPer100g: 13, fatPer100g: 0.1 },
  'All-Purpose Flour': { caloriesPer100g: 364, proteinPer100g: 10, carbsPer100g: 76, fatPer100g: 1 },
  'Baking Powder': { caloriesPer100g: 53, proteinPer100g: 0, carbsPer100g: 28, fatPer100g: 0 },
  'Chocolate Chips': { caloriesPer100g: 478, proteinPer100g: 4, carbsPer100g: 65, fatPer100g: 23 },
  'Oatmeal': { caloriesPer100g: 389, proteinPer100g: 16.9, carbsPer100g: 66, fatPer100g: 6.9 },
  'Raisins': { caloriesPer100g: 299, proteinPer100g: 3, carbsPer100g: 79, fatPer100g: 0.5 },
  'Cocoa Powder': { caloriesPer100g: 228, proteinPer100g: 19.6, carbsPer100g: 57.9, fatPer100g: 13.7 },
  'Vegetable Oil': { caloriesPer100g: 884, proteinPer100g: 0, carbsPer100g: 0, fatPer100g: 100 },
  'powdered sugar': { caloriesPer100g: 389, proteinPer100g: 0, carbsPer100g: 99.8, fatPer100g: 0 },
  'Water': { caloriesPer100g: 0, proteinPer100g: 0, carbsPer100g: 0, fatPer100g: 0 },
  'Olive Oil': { caloriesPer100g: 884, proteinPer100g: 0, carbsPer100g: 0, fatPer100g: 100 },
  'Minced garlic': { caloriesPer100g: 149, proteinPer100g: 6.4, carbsPer100g: 33, fatPer100g: 0.5 },
  'Rosemary': { caloriesPer100g: 131, proteinPer100g: 3.3, carbsPer100g: 20.7, fatPer100g: 5.9 }, // fresh
  'Milk': { caloriesPer100g: 61, proteinPer100g: 3.2, carbsPer100g: 4.8, fatPer100g: 3.3 } // whole milk
};

/**
 * batch: [name, grams for the whole batch, type]. type defaults to INCLUSION;
 * FLOUR / SALT / LEVAIN / WATER feed baker's math.
 * perItemExtras: grams added to ONE item after dividing (e.g. coating that
 * actually sticks, when the batch makes more coating than gets used).
 */
const PRODUCTS = [
  {
    name: 'Snickerdoodle',
    category: 'COOKIE',
    flavorProfile: 'SWEET',
    description: 'Chewy sourdough snickerdoodles made with my active starter, turbinado and brown sugar, then rolled in cinnamon sugar. Crackly on the outside, soft in the middle — and best after they\'ve set for a couple of hours, if you can wait that long.',
    batchYield: 13,
    batch: [
      ['Bread Flour', 345, 'FLOUR'],
      ['Baking Soda', 6],
      ['Salt', 4, 'SALT'],
      ['Cinnamon', 4],
      ['Butter', 226],
      ['Sugar in the raw', 180],
      ['Brown Sugar', 80],
      ['Egg', 50],
      ['Starter', 120, 'LEVAIN'],
      ['Vanilla Extract', 10]
    ],
    // ~4g of the 150g sugar + 6g cinnamon coating sticks to each cookie.
    perItemExtras: [
      ['Sugar', 3.85],
      ['Cinnamon', 0.15]
    ],
    itemWeightGrams: 65,
    prepMinutes: 180, // mix, freeze 30 min, fridge 2 h
    bakeMinutes: 15,
    packs: COOKIE_PACKS,
    photo: '~/Desktop/signal-2026-12-13-14-04-28-248.jpg'
  },
  {
    name: 'Chocolate Chip',
    category: 'COOKIE',
    flavorProfile: 'SWEET',
    description: 'Chewy sourdough chocolate chip cookies made with my starter discard, a mix of bread and all-purpose flour for extra chew, and a generous amount of chocolate chips. The dough rests in the fridge before baking for deeper flavor — golden edges, soft middles.',
    batchYield: 14, // 70-75g scoops
    batch: [
      ['All-Purpose Flour', 95, 'FLOUR'],
      ['Bread Flour', 125, 'FLOUR'],
      ['Salt', 5, 'SALT'], // fine sea salt
      ['Baking Soda', 1.5], // 1/4 tsp
      ['Baking Powder', 2], // 1/2 tsp
      ['Egg', 50],
      ['Starter', 125, 'LEVAIN'], // discard
      ['Vanilla Extract', 5],
      ['Butter', 113],
      ['Brown Sugar', 100],
      ['Sugar', 100],
      ['Chocolate Chips', 340]
    ],
    itemWeightGrams: 65,
    prepMinutes: 150, // mix, chill at least 2 h
    bakeMinutes: 17,
    packs: COOKIE_PACKS,
    photo: '~/Desktop/signal-2026-12-13-14-20-26-764_002.png'
  },
  {
    name: 'Oatmeal Raisin',
    category: 'COOKIE',
    flavorProfile: 'SWEET',
    description: 'Soft sourdough oatmeal raisin cookies made with my active starter, old-fashioned oats, turbinado and brown sugar, and vanilla-soaked raisins, finished with a dusting of cinnamon. Best after they\'ve set for a couple of hours — or eat them gooey right away. I do both.',
    batchYield: 17, // 70-75g scoops
    batch: [
      ['Bread Flour', 300, 'FLOUR'],
      ['Baking Soda', 6],
      ['Salt', 4, 'SALT'],
      ['Cinnamon', 2.6], // 1 tsp
      ['Oatmeal', 80], // old-fashioned oats
      ['Raisins', 175],
      ['Butter', 226],
      ['Sugar in the raw', 180],
      ['Brown Sugar', 80],
      ['Egg', 50],
      ['Starter', 120, 'LEVAIN'],
      ['Vanilla Extract', 10]
    ],
    itemWeightGrams: 65,
    prepMinutes: 180, // soak raisins, mix, freeze 30 min, fridge 2 h
    bakeMinutes: 18,
    packs: COOKIE_PACKS,
    // Swapped 2026-12-13 for the baker's own packaged-cookie photo, with the
    // street address on the label blurred (the first one wasn't hers).
    photo: null
  },
  {
    name: 'Chocolate Crinkle',
    category: 'COOKIE',
    flavorProfile: 'SWEET',
    description: 'Fudgy sourdough chocolate crinkle cookies made with my starter discard and rich cocoa, rolled generously in powdered sugar so they bake up with that crackly, snowy top. Soft and brownie-like in the middle.',
    batchYield: 7, // 70-75g scoops (the source recipe uses 33-35g)
    batch: [
      ['All-Purpose Flour', 120, 'FLOUR'],
      ['Cocoa Powder', 50],
      ['Baking Powder', 4], // 1 tsp
      ['Salt', 3, 'SALT'], // 1/2 tsp
      ['Starter', 50, 'LEVAIN'], // discard
      ['Vegetable Oil', 45],
      ['Brown Sugar', 100],
      ['Sugar', 100],
      ['Egg', 50],
      ['Vanilla Extract', 4] // 1 tsp
    ],
    // Rolled very generously: ~4g of powdered sugar sticks to each cookie.
    perItemExtras: [['powdered sugar', 4]],
    itemWeightGrams: 65,
    prepMinutes: 210, // mix, chill at least 3 h
    bakeMinutes: 14, // 9-11 min in the recipe is for 35g cookies
    packs: COOKIE_PACKS,
    // Uploaded 2026-12-13: the baker's own packaged-cookie photo with the
    // label's street address blurred. Set a path here to add one when re-running.
    photo: null
  },
  {
    name: 'Dinner Rolls',
    category: 'BREAD',
    flavorProfile: 'PLAIN',
    description: 'Soft, pillowy sourdough dinner rolls made with my starter, whole milk and butter, plus a tangzhong (a cooked flour-and-milk paste) that keeps them tender for days. Egg-washed for golden tops and finished with a sprinkle of salt — perfect for pulling apart at the table.',
    batchYield: 18, // 60-70g pieces
    // Levain + tangzhong + main dough, combined. Egg wash is too little to count.
    batch: [
      ['All-Purpose Flour', 443, 'FLOUR'], // 74 levain + 41 tangzhong + 328 dough
      ['Bread Flour', 148, 'FLOUR'],
      ['Water', 255, 'WATER'], // 74 levain + 181 dough
      ['Milk', 166],
      ['Butter', 95],
      ['Sugar', 53], // 15 levain + 38 dough
      ['Salt', 11, 'SALT'],
      ['Starter', 30, 'LEVAIN']
    ],
    itemWeightGrams: 60,
    prepMinutes: 420, // mix, 3.5 h bulk, shape, 2.5 h proof (levain ripens overnight before)
    bakeMinutes: 40,
    packs: [
      { id: '6-pack', label: '6 Pack', size: 6, price: 12 },
      { id: '12-pack', label: '12 Pack', size: 12, price: 22 }
    ],
    photo: '~/Desktop/signal-2026-12-13-15-01-18-541_002.jpg'
  },
  {
    name: 'Lemon Crinkle',
    category: 'COOKIE',
    flavorProfile: 'SWEET',
    description: 'Bright, chewy sourdough lemon crinkle cookies made with my starter discard and fresh lemon juice and zest, rolled in powdered sugar for that crackly, snowy top. Sweet, zesty, and soft in the middle.',
    batchYield: 10, // ~70g scoops
    batch: [
      ['All-Purpose Flour', 270, 'FLOUR'],
      ['Baking Powder', 4],
      ['Salt', 3, 'SALT'], // fine sea salt
      ['Starter', 50, 'LEVAIN'], // discard
      ['Butter', 56], // melted
      ['Sugar', 200],
      ['Egg', 50],
      ['Vanilla Extract', 2],
      // 3 small lemons: 3 tbsp juice (~45g) + zest (~6g). Priced per lemon in
      // the pantry item, so the batch counts the 3 lemons ($2.25).
      ['Lemon Juice & Zest', 51]
    ],
    perItemExtras: [['powdered sugar', 3]], // 30g for the batch, rolled generously
    itemWeightGrams: 65,
    prepMinutes: 210, // mix, chill
    bakeMinutes: 14,
    packs: COOKIE_PACKS,
    photo: '~/Desktop/signal-2026-12-13-15-06-01-551_002.jpg'
  },
  {
    name: 'Garlic Rosemary Focaccia',
    category: 'BREAD',
    flavorProfile: 'SAVORY',
    description: 'Golden, dimpled sourdough focaccia made with my starter and plenty of olive oil, topped with roasted garlic, fresh rosemary and a sprinkle of coarse salt. Crisp on the bottom, soft and airy inside — perfect for dipping, sandwiches, or tearing into warm.',
    batchYield: 1, // the plain loaf dough, pressed into one pan
    batch: [
      ['Bread Flour', 400, 'FLOUR'],
      ['Water', 300, 'WATER'],
      ['Starter', 75, 'LEVAIN'],
      ['Salt', 10, 'SALT'],
      ['Olive Oil', 45],
      ['Minced garlic', 25],
      ['Rosemary', 25]
    ],
    itemWeightGrams: 760, // about the plain loaf's 710g, plus oil and toppings
    servingSizeGrams: 50, // same as the loaves
    prepMinutes: 0, // same as the loaves
    bakeMinutes: 40, // 35-40 min
    price: 18, // sold whole only (raised from $15 on 2026-12-13)
    photo: '~/Desktop/signal-2026-12-13-15-02-36-481_002.jpg'
  },
  {
    name: 'Garden Veggie Focaccia',
    category: 'BREAD',
    flavorProfile: 'SAVORY',
    description: 'Golden, dimpled sourdough focaccia made with my starter and plenty of olive oil, topped with sliced cherry tomatoes, sweet bell peppers, red onion and fresh basil. Colorful, crisp on the bottom and soft inside — great on its own, with soup, or as the base for a sandwich.',
    batchYield: 1, // the plain loaf dough, pressed into one pan
    batch: [
      ['Bread Flour', 400, 'FLOUR'],
      ['Water', 300, 'WATER'],
      ['Starter', 75, 'LEVAIN'],
      ['Salt', 10, 'SALT'],
      ['Olive Oil', 45],
      ['Bell Pepper', 75], // about half a pepper
      ['Cherry Tomatoes', 100], // about 10
      ['Onion', 75], // about half, red onion
      ['Fresh Basil', 10] // "$1 for what I use"; pantry prices it at $1 per 10g
    ],
    itemWeightGrams: 820, // about the plain loaf's 710g, plus oil and toppings
    servingSizeGrams: 50,
    prepMinutes: 0,
    bakeMinutes: 40, // 35-40 min
    price: 21, // sold whole only (raised from $18 on 2026-12-13)
    photo: '~/Desktop/signal-2026-12-13-15-02-57-453_002.jpg'
  },
  {
    // The Sourdough Hoe's "Pumpernickel Artisan Loaf... My Way", scaled from
    // 485g to 400g flour (x0.825) so it matches the other loaves (2026-12-26).
    name: 'Pumpernickel Sourdough Loaf',
    category: 'BREAD',
    flavorProfile: 'SAVORY',
    description: 'Dark, hearty sourdough pumpernickel made with my starter, molasses and cocoa for that deep color and gentle sweetness, and caraway seeds for the classic deli-rye flavor. Chewy crust, soft tangy crumb. Perfect for Reubens, toast with butter, or alongside a bowl of soup.',
    batchYield: 1,
    batch: [
      ['Bread Flour', 400, 'FLOUR'],
      ['Water', 256, 'WATER'],
      ['Starter', 82, 'LEVAIN'],
      ['Salt', 8, 'SALT'],
      ['Molasses', 25],
      ['Cocoa Powder', 8],
      ['Caraway Seed', 4]
    ],
    itemWeightGrams: 710, // ~783g dough, same as the plain loaf (710g baked)
    servingSizeGrams: 50, // same as the loaves
    prepMinutes: 0, // same as the loaves
    bakeMinutes: 45, // 450F in a preheated Dutch oven, like the other loaves
    price: 16, // sold whole only
    photo: null // the user will send one
  },
  {
    // Must match STARTER_PRODUCT_NAME in src/app/logic/starter-product.ts.
    name: "Bernie's Sourdough Starter",
    category: 'BREAD',
    flavorProfile: 'PLAIN',
    description: "Take home a piece of Bernie — Bernadette, my 32-year-old sourdough starter that raises every loaf I bake. You'll get about 125 g of active starter in a jar, ready to feed and bake with, plus my starter guide to keep her happy. She's been going for over three decades; with a little flour and water, she'll keep going in your kitchen too.",
    batchYield: 1,
    batch: [
      ['Bread Flour', 62.5, 'FLOUR'],
      ['Water', 62.5, 'WATER']
    ],
    itemWeightGrams: 125,
    servingSizeGrams: 125,
    prepMinutes: 0,
    bakeMinutes: 0,
    price: 15,
    photo: null // the user will send one
  },
  {
    name: 'Cinnamon Sugar Star Bread',
    category: 'SPECIAL', // the Experimental tab
    flavorProfile: 'SWEET',
    description: "A showpiece for the season: soft, buttery sourdough made with my starter, layered with cinnamon sugar, then cut, twisted and shaped by hand into a star. Finished with a snowy dusting of powdered sugar. Pull it apart petal by petal — it's as much art as it is bread, and it makes a gorgeous centerpiece for the holiday table.",
    batchYield: 1,
    // Dough + cinnamon sugar filling, combined. Egg-yolk wash is too little to count.
    batch: [
      ['All-Purpose Flour', 540, 'FLOUR'],
      ['Milk', 180],
      ['Butter', 155], // 113 dough + 42 filling
      ['Sugar', 150], // 50 dough + 100 filling
      ['Egg', 100], // 2 large
      ['Starter', 100, 'LEVAIN'],
      ['Salt', 6, 'SALT'],
      ['Vanilla Extract', 4],
      ['Cinnamon', 4],
      ['powdered sugar', 15] // dusting on top
    ],
    itemWeightGrams: 1100,
    servingSizeGrams: 80,
    prepMinutes: 0,
    bakeMinutes: 25,
    price: 30, // sold whole; priced for the shaping work, not ingredients
    // Cropped to the bread on its board (the original showed the baker's feet).
    photo: null // uploaded 2026-12-15 (cropped from the baker's photo)
  }
];

const dryRun = process.argv.includes('--dry-run');
const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex > -1 ? process.argv[onlyIndex + 1] : null;

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL / SUPABASE_SERVICE_KEY in environment.');
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey);

const round1 = (n) => Math.round(n * 10) / 10;
const norm = (s) => String(s || '').trim().toLowerCase();
const expandHome = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

function buildIngredients(product, pantry) {
  const grams = new Map();
  const types = new Map();
  for (const [name, batchGrams, type] of product.batch) {
    grams.set(name, (grams.get(name) || 0) + batchGrams / product.batchYield);
    types.set(name, type || 'INCLUSION');
  }
  for (const [name, itemGrams, type] of product.perItemExtras || []) {
    grams.set(name, (grams.get(name) || 0) + itemGrams);
    if (!types.has(name)) types.set(name, type || 'INCLUSION');
  }

  const missingNutrition = [];
  const missingPrice = [];
  const ingredients = [...grams.entries()].map(([name, weight]) => {
    const live = pantry.filter((p) => !p.is_archived);
    const row = live.find((p) => p.name === name) || live.find((p) => norm(p.name) === norm(name));
    const nutrition = (row && row.nutrition) || NUTRITION[name];
    if (!nutrition) missingNutrition.push(name);
    const bulkPrice = row && Number(row.bulk_price) > 0 ? Number(row.bulk_price) : undefined;
    const bulkWeight = row && Number(row.bulk_weight) > 0 ? Number(row.bulk_weight) : undefined;
    if (!bulkPrice || !bulkWeight) missingPrice.push(name);
    const ing = { name: row ? row.name : name, type: types.get(name), weight: round1(weight), amount: round1(weight), unit: 'g' };
    if (nutrition) ing.nutrition = nutrition;
    if (bulkPrice && bulkWeight) Object.assign(ing, { bulkPrice, bulkWeight });
    return ing;
  });
  return { ingredients, missingNutrition, missingPrice };
}

async function main() {
  const { data: tenant, error: tenantError } = await supabase.from('bakery_tenants').select('id').eq('slug', TENANT_SLUG).single();
  if (tenantError || !tenant) throw new Error(`Bakery "${TENANT_SLUG}" not found`);

  const [{ data: pantry, error: pantryError }, { data: existing, error: existingError }] = await Promise.all([
    supabase.from('bakery_ingredient_costs').select('name, bulk_price, bulk_weight, nutrition, is_archived').eq('tenant_id', tenant.id),
    supabase.from('bakery_recipes').select('name').eq('tenant_id', tenant.id)
  ]);
  if (pantryError) throw new Error(pantryError.message);
  if (existingError) throw new Error(existingError.message);
  const existingNames = new Set(existing.map((r) => norm(r.name)));

  for (const product of PRODUCTS) {
    if (only && norm(only) !== norm(product.name)) continue;
    if (existingNames.has(norm(product.name))) {
      console.log(`- ${product.name}: already on the menu, skipped`);
      continue;
    }

    const { ingredients, missingNutrition, missingPrice } = buildIngredients(product, pantry);
    const dough = ingredients.reduce((sum, i) => sum + i.weight, 0);
    const cost = ingredients.reduce((sum, i) => sum + (i.bulkPrice ? (i.bulkPrice / i.bulkWeight) * i.weight : 0), 0);
    console.log(`+ ${product.name} (${product.category}) — ${round1(dough)}g per item, ingredient cost ~$${cost.toFixed(2)}`);
    ingredients.forEach((i) => console.log(`    ${i.name}: ${i.weight}g`));
    console.log(product.packs
      ? `    packs: ${product.packs.map((p) => `${p.label} $${p.price}`).join(', ')}`
      : `    price: $${product.price} (sold whole, no packs)`);
    if (missingPrice.length) console.log(`    no pantry price yet: ${missingPrice.join(', ')}`);
    if (missingNutrition.length) console.log(`    NO NUTRITION: ${missingNutrition.join(', ')}`);

    let images = [];
    if (product.photo) {
      const photoPath = expandHome(product.photo);
      if (!fs.existsSync(photoPath)) throw new Error(`Photo not found: ${photoPath}`);
      if (!dryRun) {
        const ext = path.extname(photoPath).slice(1).toLowerCase().replace('jpg', 'jpeg');
        const dataUrl = `data:image/${ext};base64,${fs.readFileSync(photoPath).toString('base64')}`;
        const url = await uploadInlineImage(supabase, dataUrl, { tenantId: tenant.id });
        if (!url || url.startsWith('data:')) throw new Error(`Photo upload failed for ${product.name}`);
        images = [url];
        console.log(`    photo: ${url}`);
      }
    }

    if (dryRun) continue;
    const row = {
      tenant_id: tenant.id,
      name: product.name,
      category: product.category,
      price: product.packs ? Math.min(...product.packs.map((p) => p.price)) : product.price,
      description: product.description,
      flavor_profile: product.flavorProfile || null,
      ingredients,
      images,
      prep_time_minutes: product.prepMinutes || 0,
      bake_time_minutes: product.bakeMinutes || 0,
      is_hidden: false,
      product_type: 'PHYSICAL',
      available_addons: [],
      serving_size_grams: product.servingSizeGrams || product.itemWeightGrams,
      item_weight_grams: product.itemWeightGrams,
      pack_options: product.packs || []
    };
    const { data, error } = await supabase.from('bakery_recipes').insert(row).select('id').single();
    if (error) throw new Error(`Saving ${product.name}: ${error.message}`);
    console.log(`    saved (${data.id})`);
  }
  console.log(dryRun ? '[Menu] Dry run, nothing saved.' : '[Menu] Done.');
}

main().catch((err) => {
  console.error('[Menu] Failed:', err.message);
  process.exit(1);
});
