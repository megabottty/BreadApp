/**
 * Recipe Book: every recipe with its batch size, method and notes, for the
 * baker's Bake Book tab. Baker only; the method lives in bakery_recipe_book,
 * which (unlike bakery_recipes) has no public read policy.
 */
const express = require('express');
const router = express.Router();
const { createClient } = require('@supabase/supabase-js');
const { requireBaker } = require('../utils/auth.cjs');
const { cleanBookEntry, toBookRecipe, RecipeBookError } = require('../utils/recipe-book.cjs');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

router.use((req, res, next) => {
  if (!supabase) return res.status(500).json({ error: 'Database connection not configured' });
  next();
});
router.use((req, res, next) => requireBaker(supabase)(req, res, next));

const RECIPE_COLUMNS = 'id, name, category, is_hidden, images, ingredients, item_weight_grams, prep_time_minutes, bake_time_minutes';

/** Table not created yet (schema not re-run): the book still lists recipes, just with no methods. */
const isMissingTable = (error) => error && (error.code === 'PGRST205' || error.code === '42P01'
  || /bakery_recipe_book/.test(error.message || ''));

// GET /api/recipe-book: every recipe for this bakery, A-Z, with its book entry.
router.get('/', async (req, res) => {
  try {
    const tenantId = req.bakerTenantId;
    const { data: recipes, error } = await supabase
      .from('bakery_recipes')
      .select(RECIPE_COLUMNS)
      .eq('tenant_id', tenantId)
      .order('name', { ascending: true });
    if (error) throw error;

    const { data: entries, error: bookError } = await supabase
      .from('bakery_recipe_book')
      .select('recipe_id, batch_yield, steps, notes, updated_at')
      .eq('tenant_id', tenantId);
    if (bookError && !isMissingTable(bookError)) throw bookError;

    const byRecipe = new Map((entries || []).map(e => [String(e.recipe_id), e]));
    res.json((recipes || []).map(r => toBookRecipe(r, byRecipe.get(String(r.id)))));
  } catch (error) {
    console.error('[RecipeBook] Load failed:', error.message);
    res.status(500).json({ error: 'Could not load your recipes.' });
  }
});

// PUT /api/recipe-book/:recipeId  { batchYield, steps: string[], notes }
router.put('/:recipeId', async (req, res) => {
  try {
    const tenantId = req.bakerTenantId;
    const recipeId = String(req.params.recipeId || '');
    const entry = cleanBookEntry(req.body);

    const { data: recipe, error: recipeError } = await supabase
      .from('bakery_recipes')
      .select(RECIPE_COLUMNS)
      .eq('id', recipeId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (recipeError) throw recipeError;
    if (!recipe) return res.status(404).json({ error: 'Recipe not found' });

    const { data: saved, error } = await supabase
      .from('bakery_recipe_book')
      .upsert({ recipe_id: recipe.id, tenant_id: tenantId, ...entry, updated_at: new Date().toISOString() }, { onConflict: 'recipe_id' })
      .select('recipe_id, batch_yield, steps, notes, updated_at')
      .single();
    if (error) {
      if (isMissingTable(error)) {
        return res.status(503).json({ error: 'The recipe book table isn\'t set up yet. Re-run supabase_schema.sql in Supabase, then try again.' });
      }
      throw error;
    }
    res.json(toBookRecipe(recipe, saved));
  } catch (error) {
    if (error instanceof RecipeBookError) return res.status(error.status).json({ error: error.message });
    console.error('[RecipeBook] Save failed:', error.message);
    res.status(500).json({ error: 'Could not save the recipe.' });
  }
});

module.exports = router;
