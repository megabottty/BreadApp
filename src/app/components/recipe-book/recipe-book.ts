import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { TenantService } from '../../services/tenant.service';
import { ToastService } from '../../services/toast.service';
import {
  BatchIngredient,
  BookEntryUpdate,
  BookRecipe,
  batchIngredients,
  buildPrintPage,
  filterBookRecipes,
  formatGrams,
  stepsFromText,
  stepsToText
} from '../../logic/recipe-book';
import { smallPhoto } from '../../logic/photo-variants';

interface ApiErrorBody {
  error?: string;
}

/** Quick batch-size buttons. */
const BATCH_PRESETS: readonly number[] = [0.5, 1, 2, 3];

@Component({
  selector: 'app-recipe-book',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './recipe-book.html',
  styleUrls: ['./recipe-book.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RecipeBookComponent {
  private http = inject(HttpClient);
  private tenantService = inject(TenantService);
  private toastService = inject(ToastService);

  readonly batchPresets = BATCH_PRESETS;
  readonly formatGrams = formatGrams;
  readonly smallPhoto = smallPhoto;

  /** The rendered recipe, copied into a clean frame for printing. */
  private recipeArticle = viewChild<ElementRef<HTMLElement>>('recipeArticle');

  recipes = signal<BookRecipe[]>([]);
  isLoading = signal<boolean>(true);
  loadError = signal<string | null>(null);
  searchTerm = signal<string>('');
  categoryFilter = signal<string>('ALL');
  selectedId = signal<string | null>(null);
  /** How many batches to show the ingredients for. */
  batches = signal<number>(1);

  // Edit mode
  isEditing = signal<boolean>(false);
  isSaving = signal<boolean>(false);
  editYield = signal<number>(1);
  editSteps = signal<string>('');
  editNotes = signal<string>('');

  categories = computed<string[]>(() => ['ALL', ...new Set(this.recipes().map(r => r.category))]);
  filtered = computed<BookRecipe[]>(() => filterBookRecipes(this.recipes(), this.searchTerm(), this.categoryFilter()));
  withMethodCount = computed<number>(() => this.recipes().filter(r => r.steps.length > 0).length);
  selected = computed<BookRecipe | null>(() => this.recipes().find(r => r.id === this.selectedId()) ?? null);
  ingredientRows = computed<BatchIngredient[]>(() => {
    const recipe = this.selected();
    return recipe ? batchIngredients(recipe, this.batches()) : [];
  });
  totalGrams = computed<number>(() => this.ingredientRows().reduce((sum, row) => sum + row.grams, 0));
  /** Items this many batches make (can be fractional for half batches). */
  makes = computed<number>(() => {
    const recipe = this.selected();
    return recipe ? Math.round(recipe.batchYield * this.batches() * 10) / 10 : 0;
  });

  private get headers(): HttpHeaders {
    const slug = this.tenantService.tenant()?.slug;
    return slug ? new HttpHeaders().set('x-tenant-slug', slug) : new HttpHeaders();
  }

  constructor() {
    effect(() => {
      if (this.tenantService.tenant()) this.load();
    });
  }

  load(): void {
    this.isLoading.set(true);
    this.loadError.set(null);
    this.http.get<BookRecipe[]>(`${environment.apiUrl}/recipe-book`, { headers: this.headers }).subscribe({
      next: (recipes: BookRecipe[]) => {
        this.recipes.set(recipes);
        this.isLoading.set(false);
      },
      error: (err: HttpErrorResponse) => {
        console.error('[RecipeBook] load failed:', err);
        this.loadError.set(this.errorMessage(err, 'Could not load the bake book.'));
        this.isLoading.set(false);
      }
    });
  }

  open(recipe: BookRecipe): void {
    this.selectedId.set(recipe.id);
    this.batches.set(1);
    this.isEditing.set(false);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  }

  back(): void {
    this.selectedId.set(null);
    this.isEditing.set(false);
  }

  setBatches(value: number): void {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0 && n <= 50) this.batches.set(n);
  }

  startEdit(recipe: BookRecipe): void {
    this.editYield.set(recipe.batchYield);
    this.editSteps.set(stepsToText(recipe.steps));
    this.editNotes.set(recipe.notes);
    this.isEditing.set(true);
  }

  cancelEdit(): void {
    this.isEditing.set(false);
  }

  save(recipe: BookRecipe): void {
    const body: BookEntryUpdate = {
      batchYield: Math.floor(Number(this.editYield())) || 0,
      steps: stepsFromText(this.editSteps()),
      notes: this.editNotes()
    };
    this.isSaving.set(true);
    this.http.put<BookRecipe>(`${environment.apiUrl}/recipe-book/${encodeURIComponent(recipe.id)}`, body, { headers: this.headers }).subscribe({
      next: (saved: BookRecipe) => {
        this.recipes.update(list => list.map(r => (r.id === saved.id ? saved : r)));
        this.isSaving.set(false);
        this.isEditing.set(false);
        this.toastService.success(`Saved ${saved.name}.`);
      },
      error: (err: HttpErrorResponse) => {
        this.isSaving.set(false);
        this.toastService.error(this.errorMessage(err, 'Could not save this bake book entry.'));
      }
    });
  }

  /**
   * Prints just the recipe: its rendered HTML goes into a hidden iframe with
   * plain print styles, so none of the dashboard around it prints.
   */
  print(): void {
    const article = this.recipeArticle()?.nativeElement;
    const recipe = this.selected();
    if (!article || !recipe || typeof document === 'undefined') return;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) {
      frame.remove();
      return;
    }
    doc.open();
    doc.write(buildPrintPage(recipe.name, article.outerHTML));
    doc.close();
    win.focus();
    win.print();
    setTimeout(() => frame.remove(), 1000);
  }

  formatPercent(value: number | null): string {
    if (value === null) return '';
    return `${Math.round(value * 10) / 10}%`;
  }

  batchLabel(n: number): string {
    return n === 0.5 ? '½×' : `${n}×`;
  }

  private errorMessage(err: HttpErrorResponse, fallback: string): string {
    const body = err.error as ApiErrorBody | null;
    return body && typeof body.error === 'string' && body.error ? body.error : fallback;
  }
}
