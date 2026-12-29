import { Ingredient, RecipeCategory, calculateBakersMath } from './bakers-math';

/** One recipe as the Recipes tab gets it from GET /api/recipe-book. */
export interface BookRecipe {
  id: string;
  name: string;
  category: RecipeCategory;
  isHidden: boolean;
  images: string[];
  /** Ingredients for ONE item, in grams (how every recipe is stored). */
  ingredients: Ingredient[];
  itemWeightGrams: number | null;
  prepTimeMinutes: number;
  bakeTimeMinutes: number;
  /** Items one batch makes. */
  batchYield: number;
  steps: string[];
  notes: string;
  updatedAt: string | null;
}

/** What the editor saves (PUT /api/recipe-book/:id). */
export interface BookEntryUpdate {
  batchYield: number;
  steps: string[];
  notes: string;
}

/** One row of the ingredient table. */
export interface BatchIngredient {
  name: string;
  grams: number;
  /** Baker's percentage (of total flour, levain flour included); null when the recipe has no flour. */
  bakersPercent: number | null;
}

/**
 * The ingredients for `batches` batches of a recipe: per-item grams x items
 * per batch x batches. Baker's % comes from calculateBakersMath on the
 * per-item grams, so it doesn't change with the batch size.
 */
export function batchIngredients(recipe: Pick<BookRecipe, 'name' | 'category' | 'ingredients' | 'batchYield'>, batches: number): BatchIngredient[] {
  const multiplier = Math.max(1, recipe.batchYield || 1) * Math.max(0, batches || 0);
  const math = calculateBakersMath({ name: recipe.name, category: recipe.category, price: 0, ingredients: recipe.ingredients });
  const hasFlour = math.totalFlour > 0;
  return math.ingredients.map(ing => ({
    name: ing.name,
    grams: (Number(ing.weight) || 0) * multiplier,
    bakersPercent: hasFlour ? ing.percentage : null
  }));
}

/** Grams for the table: whole grams, tenths under 10 g (yeast, salt, spices). */
export function formatGrams(grams: number): string {
  if (grams > 0 && grams < 10) return `${Math.round(grams * 10) / 10} g`;
  return `${Math.round(grams).toLocaleString('en-US')} g`;
}

/** Steps typed in the editor: one per paragraph (blank line between steps). */
export function stepsFromText(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map(s => s.trim())
    .filter(Boolean);
}

export function stepsToText(steps: string[]): string {
  return steps.join('\n\n');
}

/** Recipes whose name or category contains every typed word. */
export function filterBookRecipes(recipes: BookRecipe[], query: string, category: string): BookRecipe[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return recipes.filter(r => {
    if (category !== 'ALL' && r.category !== category) return false;
    const hay = `${r.name} ${r.category}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

const PRINT_STYLES = `
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #222; margin: 24px; line-height: 1.45; }
  img { display: none; }
  .eyebrow { margin: 0; font-size: 11px; letter-spacing: .08em; color: #666; }
  h2 { margin: 2px 0 4px; font-size: 24px; }
  .meta { margin: 0 0 12px; color: #444; }
  h3 { margin: 18px 0 6px; font-size: 16px; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid #ddd; }
  thead th { font-size: 12px; color: #666; }
  .num { text-align: right; white-space: nowrap; }
  tfoot th, tfoot td { font-weight: 700; border-bottom: none; }
  ol { padding-left: 20px; } li { margin-bottom: 8px; white-space: pre-line; }
  .notes { white-space: pre-line; }
  .no-print, button, input, a { display: none !important; }
`;

/** A standalone page for printing one recipe (the recipe's rendered HTML, plain styles, no app around it). */
export function buildPrintPage(title: string, recipeHtml: string): string {
  const safeTitle = title.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>${PRINT_STYLES}</style></head><body>${recipeHtml}</body></html>`;
}
