import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  CountLine,
  IngredientTrend,
  InventoryService,
  InventoryTrends,
  ReceiptScan,
  RestockLine
} from '../../services/inventory.service';
import { PantryService } from '../../services/pantry.service';
import { RecipeService } from '../../services/recipe.service';
import { ToastService } from '../../services/toast.service';
import { MEASURE_UNITS, MeasureUnit, fromGrams, normalizeIngredientName } from '../../logic/units';
import { formatGrams, restockToGrams, sortNames } from '../../logic/restock';

type ToolMode = 'none' | 'restock' | 'recount' | 'receipt';

/** One row of the restock form, as typed. */
interface RestockDraft {
  id: number;
  name: string;
  amount: number | null;
  unit: MeasureUnit;
  cost: number | null;
}

/** One reviewed receipt line. */
interface ReceiptDraft {
  id: number;
  include: boolean;
  text: string;
  name: string;
  quantity: number | null;
  unit: MeasureUnit;
  price: number | null;
}

interface ChartBar {
  week: string;
  used: number;
  x: number;
  y: number;
  height: number;
  label: string;
}

const MAX_RECEIPT_EDGE = 1600;
const CHART_WIDTH = 560;
const CHART_HEIGHT = 160;
const CHART_PAD_BOTTOM = 22;
const CHART_PAD_LEFT = 44;

/** Inventory tab tools: quick restock, recount, receipt scan, and usage trends. */
@Component({
  selector: 'app-inventory-tools',
  standalone: true,
  imports: [FormsModule, DecimalPipe, DatePipe],
  templateUrl: './inventory-tools.html',
  styleUrls: ['./inventory-tools.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InventoryToolsComponent implements OnInit {
  private readonly inventoryService = inject(InventoryService);
  private readonly pantryService = inject(PantryService);
  private readonly recipeService = inject(RecipeService);
  private readonly toast = inject(ToastService);

  readonly units = MEASURE_UNITS;
  readonly formatGrams = formatGrams;
  readonly mode = signal<ToolMode>('none');
  readonly isSaving = signal<boolean>(false);

  // --- Ingredient names: recipe spelling wins, so stock lines up with order usage.
  readonly ingredientNames = computed<string[]>(() => {
    const byKey = new Map<string, string>();
    const add = (name: string, overwrite: boolean): void => {
      const key = normalizeIngredientName(name);
      if (!key) return;
      if (overwrite || !byKey.has(key)) byKey.set(key, name.trim());
    };
    for (const item of this.pantryService.items()) if (!item.isArchived) add(item.name, false);
    for (const item of this.inventoryService.inventory()) add(item.ingredient_name, true);
    for (const recipe of this.recipeService.savedRecipes()) for (const ing of recipe.ingredients) add(ing.name, true);
    return sortNames(byKey.values());
  });

  private readonly stockByName = computed<Map<string, number>>(() =>
    new Map(this.inventoryService.inventory().map(i => [normalizeIngredientName(i.ingredient_name), Number(i.current_stock) || 0]))
  );

  // --- Restock
  private nextId = 1;
  readonly restockLines = signal<RestockDraft[]>([]);

  // --- Recount
  readonly recountUnit = signal<MeasureUnit>('g');
  readonly recountSearch = signal<string>('');
  readonly recountValues = signal<Record<string, string>>({});
  readonly recountNames = computed<string[]>(() => {
    const q = this.recountSearch().trim().toLowerCase();
    return q ? this.ingredientNames().filter(n => n.toLowerCase().includes(q)) : this.ingredientNames();
  });
  readonly recountChangedCount = computed<number>(() =>
    Object.values(this.recountValues()).filter(v => v !== '' && v !== null && v !== undefined).length
  );

  // --- Receipt
  readonly receiptEnabled = signal<boolean>(false);
  readonly isScanning = signal<boolean>(false);
  readonly receipt = signal<ReceiptScan | null>(null);
  readonly receiptLines = signal<ReceiptDraft[]>([]);
  readonly updatePantryPrices = signal<boolean>(true);
  readonly logExpense = signal<boolean>(true);
  readonly receiptKeptCount = computed<number>(() => this.receiptLines().filter(l => l.include).length);

  // --- Trends
  readonly trends = signal<InventoryTrends | null>(null);
  readonly trendsFailed = signal<boolean>(false);
  readonly selectedTrend = signal<string>('');
  readonly showTable = signal<boolean>(false);
  readonly runningOut = computed<IngredientTrend[]>(() =>
    (this.trends()?.items ?? []).filter(i => i.daysLeft !== null).slice(0, 8)
  );
  readonly trendOptions = computed<IngredientTrend[]>(() =>
    (this.trends()?.items ?? []).filter(i => i.weekly.some(w => w.used > 0 || w.added > 0))
  );
  readonly activeTrend = computed<IngredientTrend | null>(() => {
    const options = this.trendOptions();
    return options.find(o => o.ingredientName === this.selectedTrend()) ?? options[0] ?? null;
  });
  readonly chart = computed<{ bars: ChartBar[]; max: number; ticks: { y: number; label: string }[] } | null>(() => {
    const trend = this.activeTrend();
    if (!trend) return null;
    const weeks = trend.weekly;
    const max = Math.max(1, ...weeks.map(w => w.used));
    const plotH = CHART_HEIGHT - CHART_PAD_BOTTOM;
    const slot = (CHART_WIDTH - CHART_PAD_LEFT) / weeks.length;
    const barW = Math.max(4, Math.min(28, slot - 2));
    const bars = weeks.map((w, i) => {
      const height = Math.max(w.used > 0 ? 2 : 0, (w.used / max) * (plotH - 8));
      return {
        week: w.week,
        used: w.used,
        x: CHART_PAD_LEFT + i * slot + (slot - barW) / 2,
        y: plotH - height,
        height,
        label: `Week of ${w.week}: ${formatGrams(w.used)} used${w.added > 0 ? `, ${formatGrams(w.added)} added` : ''}`
      };
    });
    const ticks = [0, 0.5, 1].map(f => ({ y: plotH - f * (plotH - 8), label: formatGrams(max * f) }));
    return { bars, max, ticks };
  });
  readonly chartBarWidth = computed<number>(() => {
    const n = this.activeTrend()?.weekly.length ?? 1;
    return Math.max(4, Math.min(28, (CHART_WIDTH - CHART_PAD_LEFT) / n - 2));
  });
  readonly chartWidth = CHART_WIDTH;
  readonly chartHeight = CHART_HEIGHT;
  readonly chartPadLeft = CHART_PAD_LEFT;
  readonly chartBaseline = CHART_HEIGHT - CHART_PAD_BOTTOM;

  ngOnInit(): void {
    if (!this.pantryService.loaded()) this.pantryService.load();
    this.inventoryService.receiptStatus().subscribe({
      next: res => this.receiptEnabled.set(res.enabled),
      error: () => this.receiptEnabled.set(false)
    });
    this.loadTrends();
  }

  loadTrends(): void {
    this.inventoryService.trends(90).subscribe({
      next: t => { this.trends.set(t); this.trendsFailed.set(false); },
      error: () => this.trendsFailed.set(true)
    });
  }

  open(mode: ToolMode): void {
    this.mode.set(mode);
    if (mode === 'restock' && this.restockLines().length === 0) this.addRestockLine();
    if (mode === 'recount') this.recountValues.set({});
  }

  close(): void {
    this.mode.set('none');
    this.restockLines.set([]);
    this.receipt.set(null);
    this.receiptLines.set([]);
  }

  stockOf(name: string): number {
    return this.stockByName().get(normalizeIngredientName(name)) ?? 0;
  }

  /** Stock shown in the recount unit. */
  stockIn(name: string, unit: MeasureUnit): string {
    const pantry = this.pantryService.find(name);
    const value = fromGrams(this.stockOf(name), unit, {
      ingredientName: name,
      gramsPerCup: pantry?.gramsPerCup ?? undefined,
      gramsPerItem: pantry?.gramsPerItem ?? undefined
    });
    return value === null ? '—' : (Math.round(value * 10) / 10).toString();
  }

  // ---------------- Restock ----------------
  addRestockLine(): void {
    this.restockLines.update(lines => [...lines, { id: this.nextId++, name: '', amount: null, unit: 'lb', cost: null }]);
  }

  updateRestock(id: number, patch: Partial<RestockDraft>): void {
    this.restockLines.update(lines => lines.map(l => (l.id === id ? { ...l, ...patch } : l)));
  }

  removeRestock(id: number): void {
    this.restockLines.update(lines => lines.filter(l => l.id !== id));
  }

  restockHint(line: RestockDraft): string {
    if (!line.name || !line.amount) return '';
    const conv = restockToGrams(line.amount, line.unit, line.name, this.pantryService.find(line.name));
    if (conv.missing) return 'Can\'t convert. Use a weight unit.';
    return `${conv.assumed ? '≈ ' : '= '}${formatGrams(conv.grams)}`;
  }

  saveRestock(): void {
    const items: RestockLine[] = [];
    for (const line of this.restockLines()) {
      if (!line.name.trim() && !line.amount) continue;
      const name = this.canonicalName(line.name);
      const conv = restockToGrams(Number(line.amount), line.unit, name, this.pantryService.find(name));
      if (!name || conv.missing) {
        this.toast.error(`Check the amount for ${name || 'each row'}.`);
        return;
      }
      items.push({ ingredient_name: name, grams: conv.grams, cost: line.cost ?? null });
    }
    if (items.length === 0) {
      this.toast.error('Add at least one item.');
      return;
    }
    this.isSaving.set(true);
    this.inventoryService.restock({ items, kind: 'restock' }).subscribe({
      next: () => {
        this.isSaving.set(false);
        this.toast.success(`Added ${items.length} item${items.length === 1 ? '' : 's'} to stock.`);
        this.close();
        this.loadTrends();
      },
      error: (err: { error?: { error?: string } }) => {
        this.isSaving.set(false);
        this.toast.error(err?.error?.error || 'Couldn\'t save the restock.');
      }
    });
  }

  // ---------------- Recount ----------------
  setRecount(name: string, value: string): void {
    this.recountValues.update(v => ({ ...v, [name]: value }));
  }

  saveRecount(): void {
    const unit = this.recountUnit();
    const items: CountLine[] = [];
    for (const [name, raw] of Object.entries(this.recountValues())) {
      if (raw === '' || raw === null || raw === undefined) continue;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount < 0) {
        this.toast.error(`Check the count for ${name}.`);
        return;
      }
      const conv = amount === 0 ? { grams: 0, missing: false } : restockToGrams(amount, unit, name, this.pantryService.find(name));
      if (conv.missing) {
        this.toast.error(`Can't convert ${name} from ${unit}. Pick a weight unit.`);
        return;
      }
      items.push({ ingredient_name: name, grams: conv.grams });
    }
    if (items.length === 0) {
      this.toast.error('Type at least one new count.');
      return;
    }
    this.isSaving.set(true);
    this.inventoryService.recount(items).subscribe({
      next: () => {
        this.isSaving.set(false);
        this.toast.success(`Saved ${items.length} count${items.length === 1 ? '' : 's'}.`);
        this.close();
        this.loadTrends();
      },
      error: (err: { error?: { error?: string } }) => {
        this.isSaving.set(false);
        this.toast.error(err?.error?.error || 'Couldn\'t save the counts.');
      }
    });
  }

  // ---------------- Receipt ----------------
  async onReceiptFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.mode.set('receipt');
    this.isScanning.set(true);
    try {
      const dataUrl = await downscaleImage(file, MAX_RECEIPT_EDGE);
      this.inventoryService.scanReceipt(dataUrl).subscribe({
        next: scan => {
          this.isScanning.set(false);
          this.receipt.set(scan);
          this.receiptLines.set(scan.lines.map(line => ({
            id: this.nextId++,
            include: line.isIngredient && !!line.pantryItem,
            text: line.text,
            name: line.pantryItem ? this.canonicalName(line.pantryItem) : '',
            quantity: line.quantity,
            unit: line.unit ?? 'lb',
            price: line.price
          })));
          if (scan.lines.length === 0) this.toast.error('No items found on that receipt. Try a clearer photo.');
        },
        error: (err: { error?: { error?: string } }) => {
          this.isScanning.set(false);
          this.mode.set('none');
          this.toast.error(err?.error?.error || 'Couldn\'t read that receipt.');
        }
      });
    } catch {
      this.isScanning.set(false);
      this.mode.set('none');
      this.toast.error('Couldn\'t open that photo.');
    }
  }

  updateReceipt(id: number, patch: Partial<ReceiptDraft>): void {
    this.receiptLines.update(lines => lines.map(l => (l.id === id ? { ...l, ...patch } : l)));
  }

  receiptHint(line: ReceiptDraft): string {
    if (!line.name || !line.quantity) return '';
    const conv = restockToGrams(line.quantity, line.unit, line.name, this.pantryService.find(line.name));
    return conv.missing ? 'Can\'t convert' : `${conv.assumed ? '≈ ' : '= '}${formatGrams(conv.grams)}`;
  }

  saveReceipt(): void {
    const scan = this.receipt();
    const items: RestockLine[] = [];
    for (const line of this.receiptLines()) {
      if (!line.include) continue;
      const name = this.canonicalName(line.name);
      const conv = restockToGrams(Number(line.quantity), line.unit, name, this.pantryService.find(name));
      if (!name || conv.missing) {
        this.toast.error(`Pick an ingredient and amount for "${line.text}", or untick it.`);
        return;
      }
      items.push({
        ingredient_name: name,
        grams: conv.grams,
        cost: line.price,
        updatePantryPrice: this.updatePantryPrices() && !!line.price,
        packAmount: line.quantity ?? undefined,
        packUnit: line.unit
      });
    }
    if (items.length === 0) {
      this.toast.error('Tick at least one line to add.');
      return;
    }
    const total = scan?.total ?? null;
    this.isSaving.set(true);
    this.inventoryService.restock({
      items,
      kind: 'receipt',
      note: scan?.store ? `Receipt: ${scan.store}` : 'Receipt',
      expense: this.logExpense() && total ? { amount: total, date: scan?.date, description: `Groceries${scan?.store ? ` (${scan.store})` : ''}` } : undefined
    }).subscribe({
      next: res => {
        this.isSaving.set(false);
        const extra = res.expense ? ' and logged the expense' : '';
        this.toast.success(`Added ${items.length} item${items.length === 1 ? '' : 's'} to stock${extra}.`);
        this.pantryService.load();
        this.close();
        this.loadTrends();
      },
      error: (err: { error?: { error?: string } }) => {
        this.isSaving.set(false);
        this.toast.error(err?.error?.error || 'Couldn\'t save the receipt.');
      }
    });
  }

  /** The spelling already used for this ingredient (recipes first), so stock lines up with usage. */
  private canonicalName(name: string): string {
    const key = normalizeIngredientName(name);
    return this.ingredientNames().find(n => normalizeIngredientName(n) === key) ?? name.trim();
  }
}

/** Shrinks a photo so its longest edge is at most `maxEdge`, as a JPEG data URL. */
function downscaleImage(file: File, maxEdge: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) { URL.revokeObjectURL(url); reject(new Error('no canvas')); return; }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}
