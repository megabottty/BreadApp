/**
 * Recipe Book entries (bakery_recipe_book): how many items one batch makes,
 * the method steps, and notes. Pure helpers, unit-tested in
 * recipe-book.spec.cjs; the routes are in server/routes/recipe-book.cjs.
 */

const MAX_YIELD = 500;
const MAX_STEPS = 60;
const MAX_STEP_CHARS = 2000;
const MAX_NOTES_CHARS = 5000;

class RecipeBookError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

// Control characters except tab and newline, which steps and notes keep.
const stripControl = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');

/**
 * Validates what the editor sends. Returns { batch_yield, steps, notes } for
 * the database, or throws RecipeBookError with a message for the baker.
 */
const cleanBookEntry = (body) => {
  const input = body || {};
  const batchYield = Number(input.batchYield);
  if (!Number.isInteger(batchYield) || batchYield < 1 || batchYield > MAX_YIELD) {
    throw new RecipeBookError(`Batch size must be a whole number from 1 to ${MAX_YIELD}.`);
  }
  if (input.steps !== undefined && !Array.isArray(input.steps)) {
    throw new RecipeBookError('Steps must be a list.');
  }
  const steps = (input.steps || [])
    .map(s => stripControl(s).trim())
    .filter(Boolean);
  if (steps.length > MAX_STEPS) throw new RecipeBookError(`Please keep it to ${MAX_STEPS} steps or fewer.`);
  if (steps.some(s => s.length > MAX_STEP_CHARS)) {
    throw new RecipeBookError(`Each step can be up to ${MAX_STEP_CHARS} characters. Try splitting a long one.`);
  }
  const notes = stripControl(input.notes).trim();
  if (notes.length > MAX_NOTES_CHARS) throw new RecipeBookError(`Notes can be up to ${MAX_NOTES_CHARS} characters.`);
  return { batch_yield: batchYield, steps, notes };
};

/** A recipe row + its book row (or none yet) -> what the Recipes tab shows. */
const toBookRecipe = (recipe, entry) => ({
  id: recipe.id,
  name: recipe.name,
  category: recipe.category,
  isHidden: !!recipe.is_hidden,
  images: Array.isArray(recipe.images) ? recipe.images : [],
  ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients : [],
  itemWeightGrams: recipe.item_weight_grams || null,
  prepTimeMinutes: recipe.prep_time_minutes || 0,
  bakeTimeMinutes: recipe.bake_time_minutes || 0,
  batchYield: entry ? Number(entry.batch_yield) || 1 : 1,
  steps: entry && Array.isArray(entry.steps) ? entry.steps.map(String) : [],
  notes: entry ? String(entry.notes || '') : '',
  updatedAt: entry ? entry.updated_at || null : null
});

module.exports = { cleanBookEntry, toBookRecipe, RecipeBookError, MAX_YIELD, MAX_STEPS };
