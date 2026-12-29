import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Observable, catchError, debounceTime, of, switchMap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { HelpService } from '../../services/help.service';
import { TenantService } from '../../services/tenant.service';
import { ModalService } from '../../services/modal.service';
import { TaxService } from '../../services/tax.service';
import { ToastService } from '../../services/toast.service';
import { RecipeService } from '../../services/recipe.service';
import { Order, Recipe } from '../../logic/bakers-math';
import {
  ManualOrderOption,
  buildManualOrderOptions,
  filterManualOrderOptions,
  toManualOrderItem
} from '../../logic/manual-order-options';
import {
  PosCartLine,
  PosPaymentMethod,
  PosQuote,
  PosQuoteLine,
  PosTotals,
  addToCart,
  cartCount,
  changeQuantity,
  posTotals,
  toQuoteLines
} from '../../logic/pos-cart';
import { bakeryToday } from '../../logic/order-due';

/** Body for POST /api/payments/pos-checkout-session. */
interface PosCheckoutRequest {
  lines: PosQuoteLine[];
  customerName: string;
  customerPhone: string;
  tableNumber: string;
}

interface PosCheckoutResponse {
  url: string;
  orderId: string;
  total: number;
}

interface ApiErrorBody {
  error?: string;
}

const DEFAULT_CUSTOMER = 'Walk-in Customer';

@Component({
  selector: 'app-pos-terminal',
  standalone: true,
  imports: [FormsModule, CurrencyPipe],
  templateUrl: './pos-terminal.html',
  styleUrls: ['./pos-terminal.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PosTerminalComponent {
  private http = inject(HttpClient);
  public tenantService = inject(TenantService);
  private modalService = inject(ModalService);
  private helpService = inject(HelpService);
  private taxService = inject(TaxService);
  private toastService = inject(ToastService);
  private recipeService = inject(RecipeService);
  private destroyRef = inject(DestroyRef);

  savedRecipes = this.recipeService.savedRecipes;
  cart = signal<PosCartLine[]>([]);
  searchTerm = signal<string>('');
  categoryFilter = signal<string>('ALL');

  // Checkout form
  customerName = signal<string>(DEFAULT_CUSTOMER);
  customerPhone = signal<string>('');
  tableNumber = signal<string>('');
  paymentMethod = signal<PosPaymentMethod>('CARD');
  isProcessing = signal<boolean>(false);
  paymentQrCode = signal<string | null>(null);
  showQrModal = signal<boolean>(false);
  qrPaymentTotal = signal<number>(0);

  /** Mobile only: the current order slides up as a sheet over the products. */
  cartOpen = signal<boolean>(false);
  showCustomerDetails = signal<boolean>(false);
  /** Briefly true after an item is added, so the mobile bar can pulse. */
  justAdded = signal<boolean>(false);
  private justAddedTimer: ReturnType<typeof setTimeout> | null = null;

  /** The server's price for the current cart (null while loading or empty). */
  quote = signal<PosQuote | null>(null);
  /** Why the cart couldn't be priced (shown in place of the total). */
  quoteError = signal<string | null>(null);

  private recipesById = computed<Map<string, Recipe>>(() =>
    new Map(this.savedRecipes().filter(r => !!r.id).map(r => [r.id as string, r]))
  );

  /** One tile per product or pack; hidden products can't be checked out. */
  private allOptions = computed<ManualOrderOption[]>(() =>
    buildManualOrderOptions(this.savedRecipes()).filter(o => !o.isHidden)
  );

  categories = computed<string[]>(() => {
    const cats = new Set(this.savedRecipes().filter(r => !r.isHidden).map(r => r.category));
    return ['ALL', ...Array.from(cats)];
  });

  filteredOptions = computed<ManualOrderOption[]>(() => {
    const cat = this.categoryFilter();
    const byId = this.recipesById();
    const inCategory = cat === 'ALL'
      ? this.allOptions()
      : this.allOptions().filter(o => byId.get(o.recipeId)?.category === cat);
    return filterManualOrderOptions(inCategory, this.searchTerm());
  });

  itemCount = computed<number>(() => cartCount(this.cart()));
  totals = computed<PosTotals>(() => posTotals(this.cart(), this.quote(), this.paymentMethod()));

  private get headers(): HttpHeaders {
    const slug = this.tenantService.tenant()?.slug;
    if (!slug) return new HttpHeaders();
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  constructor() {
    effect(() => {
      const tenant = this.tenantService.tenant();
      if (tenant) {
        this.recipeService.loadRecipes();
        this.taxService.loadTaxSettings();
      }
    });

    // Re-price the cart on the server whenever it changes (tax + card fee).
    toObservable(this.cart).pipe(
      debounceTime(200),
      switchMap((cart: PosCartLine[]): Observable<PosQuote | null> => {
        this.quoteError.set(null);
        if (cart.length === 0) return of(null);
        return this.http.post<PosQuote>(
          `${environment.apiUrl}/payments/quote`,
          { lines: toQuoteLines(cart) },
          { headers: this.headers }
        ).pipe(catchError((err: HttpErrorResponse) => {
          console.error('POS quote failed:', err);
          this.quoteError.set(this.errorMessage(err, 'Couldn\'t price this order. Check your connection.'));
          return of(null);
        }));
      }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((quote: PosQuote | null) => this.quote.set(quote));

    this.destroyRef.onDestroy(() => {
      if (this.justAddedTimer) clearTimeout(this.justAddedTimer);
    });
  }

  /** The recipe's category, shown on each product tile. */
  categoryOf(option: ManualOrderOption): string {
    return this.recipesById().get(option.recipeId)?.category ?? '';
  }

  add(option: ManualOrderOption): void {
    this.quote.set(null);
    this.cart.update(lines => addToCart(lines, option));
    this.justAdded.set(true);
    if (this.justAddedTimer) clearTimeout(this.justAddedTimer);
    this.justAddedTimer = setTimeout(() => this.justAdded.set(false), 400);
  }

  removeFromCart(key: string): void {
    this.quote.set(null);
    this.cart.update(lines => lines.filter(l => l.option.key !== key));
    if (this.cart().length === 0) this.cartOpen.set(false);
  }

  updateQuantity(key: string, delta: number): void {
    this.quote.set(null);
    this.cart.update(lines => changeQuantity(lines, key, delta));
  }

  clearCart(): void {
    this.cart.set([]);
    this.quote.set(null);
    this.customerName.set(DEFAULT_CUSTOMER);
    this.customerPhone.set('');
    this.tableNumber.set('');
    this.showCustomerDetails.set(false);
    this.cartOpen.set(false);
  }

  checkout(): void {
    if (this.cart().length === 0 || this.isProcessing()) return;
    this.isProcessing.set(true);
    if (this.paymentMethod() === 'CASH') {
      this.completeCashOrder();
    } else {
      this.createCardPayment();
    }
  }

  private completeCashOrder(): void {
    const totals = this.totals();
    const orderId = 'POS-' + Math.random().toString(36).substring(2, 9).toUpperCase();
    const finalOrder: Order = {
      id: orderId,
      customerId: 'pos',
      customerName: this.customerName() || DEFAULT_CUSTOMER,
      customerPhone: this.customerPhone(),
      type: 'PICKUP',
      orderSource: 'WALK_IN',
      status: 'COMPLETED',
      paymentStatus: 'PAID',
      pickupDate: bakeryToday(),
      tableNumber: this.tableNumber(),
      items: this.cart().map(l => toManualOrderItem(l.option, l.packCount)),
      subtotal: totals.subtotal,
      taxAmount: totals.tax,
      totalPrice: totals.total,
      shippingCost: 0,
      paymentMethod: { brand: 'CASH', last4: 'CASH' },
      createdAt: new Date().toISOString()
    };

    this.http.post(`${environment.apiUrl}/orders`, finalOrder, { headers: this.headers }).subscribe({
      next: () => {
        this.isProcessing.set(false);
        this.toastService.success(`Cash payment received! Order #${orderId} - Total: $${totals.total.toFixed(2)}`);
        this.clearCart();
      },
      error: (err: HttpErrorResponse) => {
        this.isProcessing.set(false);
        console.error('POS checkout failed:', err);
        this.toastService.error(this.errorMessage(err, 'Could not save the cash sale.'));
      }
    });
  }

  private createCardPayment(): void {
    const body: PosCheckoutRequest = {
      lines: toQuoteLines(this.cart()),
      customerName: this.customerName(),
      customerPhone: this.customerPhone(),
      tableNumber: this.tableNumber()
    };

    this.http.post<PosCheckoutResponse>(`${environment.apiUrl}/payments/pos-checkout-session`, body, {
      headers: this.headers
    }).subscribe({
      next: async (session: PosCheckoutResponse) => {
        this.isProcessing.set(false);
        if (!session.url) return;
        this.qrPaymentTotal.set(session.total);
        try {
          const qrCodeDataUrl = await (await import('qrcode')).toDataURL(session.url, {
            width: 300,
            margin: 2,
            color: { dark: '#000000', light: '#FFFFFF' }
          });
          this.paymentQrCode.set(qrCodeDataUrl);
          this.showQrModal.set(true);
        } catch (err) {
          console.error('Failed to generate QR code:', err);
          this.modalService.showAlert(
            `Payment link created! Have customer visit:\n\n${session.url}\n\nOrder will be created when payment is received.`,
            `Total: $${session.total.toFixed(2)}`,
            'info'
          );
        }
        this.clearCart();
      },
      error: (err: HttpErrorResponse) => {
        this.isProcessing.set(false);
        console.error('Failed to create payment link:', err);
        this.toastService.error(this.errorMessage(err, 'Failed to create payment link.'));
      }
    });
  }

  private errorMessage(err: HttpErrorResponse, fallback: string): string {
    const body = err.error as ApiErrorBody | null;
    return body && typeof body.error === 'string' && body.error ? body.error : fallback;
  }

  closeQrModal(): void {
    this.showQrModal.set(false);
    this.paymentQrCode.set(null);
    this.qrPaymentTotal.set(0);
  }

  showHint(): void {
    const hint = this.helpService.getHint('pos');
    this.modalService.showAlert(hint.content, hint.title, 'info');
  }
}
