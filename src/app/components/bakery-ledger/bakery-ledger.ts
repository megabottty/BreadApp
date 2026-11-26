import { Component, OnInit, signal, computed, inject, effect } from '@angular/core';
import { HelpService } from '../../services/help.service';
import { logger } from '../../utils/logger';
import { CommonModule, CurrencyPipe, DatePipe } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { Order, PromoCode, CalculatedRecipe, calculateBakersMath } from '../../logic/bakers-math';
import { RecipeService } from '../../services/recipe.service';
import { FormsModule } from '@angular/forms';
import { ModalService } from '../../services/modal.service';
import { TenantService } from '../../services/tenant.service';
import { NotificationPreferencesService } from '../../services/notification-preferences.service';
import { ToastService } from '../../services/toast.service';
import { collectLedgerCostWarnings, findRecipeForItem, LedgerCostWarning } from '../../logic/ledger-cost-warnings';

@Component({
  selector: 'app-bakery-ledger',
  standalone: true,
  imports: [CommonModule, CurrencyPipe, DatePipe, FormsModule],
  templateUrl: './bakery-ledger.html',
  styleUrls: ['./bakery-ledger.css']
})
export class BakeryLedgerComponent implements OnInit {
  private http = inject(HttpClient);
  private modalService = inject(ModalService);
  private helpService = inject(HelpService);
  private recipeService = inject(RecipeService);
  private readonly notificationPreferences = inject(NotificationPreferencesService);
  private readonly toastService = inject(ToastService);

  /** "Send to subscribers" inline form state. */
  promoToSend = signal<PromoCode | null>(null);
  promoSubject = signal<string>('');
  promoMessage = signal<string>('');
  promoViaSms = signal<boolean>(false);
  promoViaEmail = signal<boolean>(true);
  isSendingPromo = signal<boolean>(false);

  allOrders = signal<Order[]>([]);
  savedRecipes = signal<CalculatedRecipe[]>([]);
  searchTerm = signal<string>('');
  statusFilter = signal<string>('ALL');

  // Promo management
  availablePromos = signal<PromoCode[]>([]);
  showPromoManager = signal(false);

  // New promo form
  newPromo = signal<Partial<PromoCode>>({
    code: '',
    type: 'FIXED',
    value: 5,
    description: '',
    isActive: true
  });

  // Statistics
  stats = computed(() => {
    const orders = this.allOrders();
    const recipes = this.savedRecipes();

    const completedOrders = orders.filter(o => o.status === 'COMPLETED');

    const totalRevenue = completedOrders.reduce((sum, o) => sum + (o.totalPrice || 0), 0);
    const pendingRevenue = orders.filter(o => o.status !== 'COMPLETED' && o.status !== 'CANCELLED')
                                 .reduce((sum, o) => sum + (o.totalPrice || 0), 0);

    // Calculate total cost and profit
    let totalCost = 0;
    completedOrders.forEach(o => {
      o.items.forEach(item => {
        const recipe = findRecipeForItem(item, recipes);

        if (recipe) {
          totalCost += (Number(recipe.totalCost) || 0) * (Number(item.quantity) || 1);
        }
      });
    });

    const totalProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;

    return {
      totalOrders: orders.length,
      completedCount: completedOrders.length,
      totalRevenue,
      pendingRevenue,
      totalCost,
      totalProfit,
      profitMargin,
      averageOrderValue: completedOrders.length > 0 ? totalRevenue / completedOrders.length : 0
    };
  });

  /** Suspicious ingredient costs on recipes feeding the profit numbers above —
   * a swapped package price/weight can turn a $3 loaf into a $19,000 one. */
  costWarnings = computed<LedgerCostWarning[]>(() =>
    collectLedgerCostWarnings(this.allOrders(), this.savedRecipes())
  );

  filteredOrders = computed(() => {
    let orders = this.allOrders();
    const search = this.searchTerm().toLowerCase();
    const status = this.statusFilter();

    if (status !== 'ALL') {
      orders = orders.filter(o => o.status === status);
    }

    if (search) {
      orders = orders.filter(o =>
        o.customerName.toLowerCase().includes(search) ||
        o.id.toLowerCase().includes(search)
      );
    }

    return orders;
  });

  private tenantService = inject(TenantService);

  private headers() {
    const slug = this.tenantService.tenant()?.slug || 'thedailydough';
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  constructor() {
    // React to tenant changes to reload data
    effect(() => {
      const tenant = this.tenantService.tenant();
      if (tenant) {
        logger.info('[BakeryLedger] Tenant identified, loading orders and promos:', tenant.slug);
        this.loadOrders();
        this.loadPromos();
        this.recipeService.loadRecipes();
      }
    });

    // When recipes are available, compute fully-calculated versions for ledger calculations
    effect(() => {
      const recipes = this.recipeService.savedRecipes();
      if (recipes && recipes.length > 0) {
        const fullyCalculated = recipes.map(r => {
          try {
            return calculateBakersMath(r);
          } catch (e) {
            console.error('Error re-calculating recipe for ledger:', r.name, e);
            return r;
          }
        });
        this.savedRecipes.set(fullyCalculated);
      }
    });
  }

  ngOnInit() {
  }

  loadSavedRecipes(): void {
    // Delegate to RecipeService; we compute fully-calculated recipes from the service signal
    this.recipeService.loadRecipes();
  }

  loadOrders() {
    this.http.get<Order[]>(`${environment.apiUrl}/orders`, { headers: this.headers() }).subscribe({
      next: (orders) => this.allOrders.set(orders),
      error: (err) => console.error('Failed to load ledger orders:', err)
    });
  }

  loadPromos() {
    this.http.get<any[]>(`${environment.apiUrl}/orders/promos/all`, { headers: this.headers() }).subscribe({
      next: (data) => {
        const mapped: PromoCode[] = data.map(p => ({
          id: p.id,
          code: p.code,
          type: p.type,
          value: p.value,
          description: p.description,
          isActive: p.is_active,
          usageCount: this.allOrders().filter(o => o.promoCode === p.code).length
        }));
        this.availablePromos.set(mapped);
      },
      error: (err) => console.error('Failed to load promos', err)
    });
  }

  savePromo() {
    const promo = this.newPromo();
    if (!promo.code) return;

    this.http.post(`${environment.apiUrl}/orders/promos`, promo, { headers: this.headers() }).subscribe({
      next: () => {
        this.loadPromos();
        this.newPromo.set({ code: '', type: 'FIXED', value: 5, description: '', isActive: true });
        this.modalService.showAlert('Promo code saved! 🎟️', 'Success', 'success');
      }
    });
  }

  /** Opens the inline form, prefilled from the promo. */
  startSendPromo(promo: PromoCode) {
    const value = promo.type === 'PERCENT'
      ? `${promo.value}%`
      : promo.type === 'FREE_LOAF' ? 'a free loaf' : `$${promo.value}`;
    this.promoToSend.set(promo);
    this.promoSubject.set(`A little something from The Daily Dough`);
    this.promoMessage.set(`Use code ${promo.code} for ${value} off your next order at thedailydough.store.${promo.description ? ' ' + promo.description : ''}`);
    this.promoViaSms.set(false);
    this.promoViaEmail.set(true);
  }

  cancelSendPromo() {
    this.promoToSend.set(null);
  }

  sendPromo() {
    const channels: ('sms' | 'email')[] = [];
    if (this.promoViaSms()) channels.push('sms');
    if (this.promoViaEmail()) channels.push('email');
    if (!channels.length || !this.promoMessage().trim()) {
      this.toastService.error('Pick at least one channel and write a message.');
      return;
    }
    this.isSendingPromo.set(true);
    this.notificationPreferences.sendPromotion(this.promoSubject().trim(), this.promoMessage().trim(), channels).subscribe({
      next: (result) => {
        this.isSendingPromo.set(false);
        this.promoToSend.set(null);
        this.toastService.success(`Sent to ${result.sent.sms} by text, ${result.sent.email} by email.`, 6000);
      },
      error: (err: { error?: { error?: string } }) => {
        this.isSendingPromo.set(false);
        this.toastService.error(err?.error?.error || 'Couldn\'t send the promotion. Please try again.');
      }
    });
  }

  deletePromo(id: string) {
    if (confirm('Are you sure you want to delete this promo code?')) {
      this.http.delete(`${environment.apiUrl}/orders/promos/${id}`, { headers: this.headers() }).subscribe({
        next: () => this.loadPromos()
      });
    }
  }

  getStatusClass(status: string): string {
    return `status-badge ${status.toLowerCase()}`;
  }

  showHint() {
    const hint = this.helpService.getHint('ledger');
    this.modalService.showAlert(hint.content, hint.title, 'info');
  }
}
