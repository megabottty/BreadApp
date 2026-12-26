import { Injectable, signal, inject } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, tap } from 'rxjs';
import { MeasureUnit } from '../logic/units';
import { environment } from '../../environments/environment';
import { TenantService } from './tenant.service';

export interface InventoryItem {
  id?: string;
  tenant_id?: string;
  ingredient_name: string;
  current_stock: number;
  unit: string;
  min_stock_threshold: number;
  last_updated?: string;
}

/** One thing bought, in grams (converted with logic/units.ts before sending). */
export interface RestockLine {
  ingredient_name: string;
  grams: number;
  /** What it cost, dollars (optional). */
  cost?: number | null;
  /** Receipt lines: also update the pantry's package price from this purchase. */
  updatePantryPrice?: boolean;
  packAmount?: number;
  packUnit?: MeasureUnit;
}

export interface RestockRequest {
  items: RestockLine[];
  kind?: 'restock' | 'receipt';
  note?: string;
  expense?: { amount: number; date?: string | null; description?: string };
}

export interface RestockResponse {
  items: InventoryItem[];
  expense: { id: string } | null;
}

export interface CountLine {
  ingredient_name: string;
  grams: number;
}

export interface WeeklyStock {
  /** Monday of the week, YYYY-MM-DD. */
  week: string;
  used: number;
  added: number;
}

export interface IngredientTrend {
  ingredientName: string;
  stock: number;
  minThreshold: number;
  avgDailyUsage: number;
  /** null when there's no recent usage to go on. */
  daysLeft: number | null;
  runOutDate: string | null;
  weekly: WeeklyStock[];
}

export interface InventoryTrends {
  windowDays: number;
  weeks: string[];
  items: IngredientTrend[];
}

export interface ReceiptLine {
  text: string;
  pantryItem: string | null;
  quantity: number | null;
  unit: MeasureUnit | null;
  price: number | null;
  isIngredient: boolean;
}

export interface ReceiptScan {
  store: string | null;
  date: string | null;
  total: number | null;
  lines: ReceiptLine[];
}

@Injectable({
  providedIn: 'root'
})
export class InventoryService {
  private http = inject(HttpClient);
  private tenantService = inject(TenantService);
  private apiUrl = environment.apiUrl + '/orders/inventory';

  inventory = signal<InventoryItem[]>([]);

  private get headers() {
    const slug = this.tenantService.tenant()?.slug;
    if (!slug) return new HttpHeaders();
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  loadInventory() {
    const headers = this.headers;
    if (!headers.has('x-tenant-slug')) return;

    this.http.get<InventoryItem[]>(this.apiUrl, { headers }).subscribe({
      next: (items) => this.inventory.set(items),
      error: (err) => console.error('Failed to load inventory:', err)
    });
  }

  updateStock(ingredientName: string, currentStock: number, minThreshold: number = 0) {
    const headers = this.headers;
    return this.http.post<InventoryItem>(this.apiUrl, {
      ingredient_name: ingredientName,
      current_stock: currentStock,
      min_stock_threshold: minThreshold
    }, { headers }).subscribe({
      next: (updatedItem) => {
        this.inventory.update(items => {
          const index = items.findIndex(i => i.ingredient_name === updatedItem.ingredient_name);
          if (index !== -1) {
            items[index] = updatedItem;
            return [...items];
          }
          return [...items, updatedItem];
        });
      },
      error: (err) => console.error('Failed to update inventory:', err)
    });
  }

  /** Adds purchases to stock (and, for receipts, pantry prices / one expense). */
  restock(request: RestockRequest): Observable<RestockResponse> {
    return this.http.post<RestockResponse>(`${this.apiUrl}/restock`, request, { headers: this.headers }).pipe(
      tap(res => this.mergeItems(res.items))
    );
  }

  /** Sets exact counts for several ingredients. */
  recount(items: CountLine[]): Observable<{ items: InventoryItem[] }> {
    return this.http.post<{ items: InventoryItem[] }>(`${this.apiUrl}/count`, { items }, { headers: this.headers }).pipe(
      tap(res => this.mergeItems(res.items))
    );
  }

  trends(days: number = 90): Observable<InventoryTrends> {
    return this.http.get<InventoryTrends>(`${this.apiUrl}/trends`, { headers: this.headers, params: { days } });
  }

  receiptStatus(): Observable<{ enabled: boolean }> {
    return this.http.get<{ enabled: boolean }>(`${this.apiUrl}/receipt/status`, { headers: this.headers });
  }

  scanReceipt(imageDataUrl: string): Observable<ReceiptScan> {
    return this.http.post<ReceiptScan>(`${this.apiUrl}/receipt`, { image: imageDataUrl }, { headers: this.headers });
  }

  private mergeItems(updated: InventoryItem[]): void {
    this.inventory.update(items => {
      const byName = new Map(items.map(i => [i.ingredient_name, i]));
      for (const item of updated) byName.set(item.ingredient_name, item);
      return [...byName.values()];
    });
  }
}
