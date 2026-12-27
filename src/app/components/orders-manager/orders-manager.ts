import { Component, OnInit, signal, computed, inject, effect } from '@angular/core';
import { HelpService } from '../../services/help.service';
import { CommonModule, DecimalPipe, DatePipe, KeyValuePipe } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../../environments/environment';
import { FormsModule } from '@angular/forms';
import { Order, OrderItem, CalculatedRecipe, aggregateOrders, calculateMasterDough, findRecipeForItemName } from '../../logic/bakers-math';
import { DueInfo, bakeryToday, compareByDue, describeDue } from '../../logic/order-due';
import { ManualOrderOption, buildManualOrderOptions, filterManualOrderOptions, toManualOrderItem } from '../../logic/manual-order-options';
import { RecipeService } from '../../services/recipe.service';
import { NotificationService } from '../../services/notification.service';
import { AuthService } from '../../services/auth.service';
import { SubscriptionService } from '../../services/subscription.service';
import { ModalService } from '../../services/modal.service';
import { TenantService } from '../../services/tenant.service';
import { logger } from '../../utils/logger';

@Component({
  selector: 'app-orders-manager',
  standalone: true,
  imports: [CommonModule, FormsModule, DecimalPipe, DatePipe, KeyValuePipe],
  templateUrl: './orders-manager.html',
  styleUrls: ['./orders-manager.css']
})
export class OrdersManagerComponent implements OnInit {
  protected notificationService = inject(NotificationService);
  protected authService = inject(AuthService);
  private http = inject(HttpClient);
  private subscriptionService = inject(SubscriptionService);
  private modalService = inject(ModalService);
  private helpService = inject(HelpService);
  private recipeService = inject(RecipeService);

  // Bakery-local day: toISOString() is UTC and jumped to tomorrow in the evening.
  bakeDate = signal<string>(bakeryToday());
  allOrders = signal<Order[]>([]);
  savedRecipes = this.recipeService.savedRecipes;
  showNotifications = signal<boolean>(false);
  showManualOrderModal = signal<boolean>(false);
  selectedOrder = signal<Order | null>(null);
  bakerNotes = signal<string>('');
  rightTab = signal<'ingredients' | 'batches'>('ingredients');
  // Toggle to view all open orders (not completed/cancelled)
  showOpenOrders = signal<boolean>(false);

  productionBatches = computed(() => {
    const agg = this.aggregatedOrders();
    const subs = this.subscriptionOrders();
    const orders = this.filteredOrders();
    const totalAgg = { ...agg };
    Object.entries(subs).forEach(([name, qty]) => {
      totalAgg[name] = (totalAgg[name] || 0) + qty;
    });

    if (Object.keys(totalAgg).length === 0) return [];

    // Map order notes to recipe names for this date
    const notesByRecipe: Record<string, string[]> = {};
    orders.forEach(o => {
      if (o.notes) {
        o.items.forEach(item => {
          if (!notesByRecipe[item.name]) notesByRecipe[item.name] = [];
          notesByRecipe[item.name].push(`${o.customerName}: ${o.notes}`);
        });
      }
    });

    // Simple heuristic for batches: Group by category and max capacity per batch
    const capacity = this.tenantService.tenant()?.oven_capacity || 6;
    const defaultTemp = this.tenantService.tenant()?.default_bake_temp || 450;
    const defaultSteam = this.tenantService.tenant()?.default_steam_time || 15;
    const defaultTime = this.tenantService.tenant()?.default_bake_time || '45m';

    const batches: any[] = [];
    let currentBatch: any[] = [];
    let currentBatchNotes: string[] = [];
    let countInBatch = 0;

    Object.entries(totalAgg).forEach(([name, qty]) => {
      for (let i = 0; i < qty; i++) {
        if (countInBatch >= capacity) {
          batches.push({
            items: this.summarizeItems(currentBatch),
            temp: defaultTemp,
            steamMinutes: defaultSteam,
            estimatedTime: defaultTime,
            notes: [...new Set(currentBatchNotes)] // Unique notes
          });
          currentBatch = [];
          currentBatchNotes = [];
          countInBatch = 0;
        }
        currentBatch.push(name);
        if (notesByRecipe[name]) {
          currentBatchNotes.push(...notesByRecipe[name]);
        }
        countInBatch++;
      }
    });

    if (currentBatch.length > 0) {
      batches.push({
        items: this.summarizeItems(currentBatch),
        temp: defaultTemp,
        steamMinutes: defaultSteam,
        estimatedTime: defaultTime,
        notes: [...new Set(currentBatchNotes)]
      });
    }

    return batches;
  });

  private summarizeItems(items: string[]) {
    const summary: Record<string, number> = {};
    items.forEach(name => summary[name] = (summary[name] || 0) + 1);
    return Object.entries(summary).map(([name, quantity]) => ({ name, quantity }));
  }

  // Manual Order Form State
  manualOrder = signal<Partial<Order>>({
    customerName: '',
    customerPhone: '',
    type: 'PICKUP',
    orderSource: 'PHONE',
    status: 'PENDING',
    items: [],
    notes: ''
  });
  /** Every product and pack, A→Z, for the manual-order picker. */
  manualOrderOptions = computed<ManualOrderOption[]>(() => buildManualOrderOptions(this.savedRecipes()));
  manualSearch = signal<string>('');
  manualQuantity = signal<number>(1);
  filteredManualOptions = computed<ManualOrderOption[]>(() =>
    filterManualOrderOptions(this.manualOrderOptions(), this.manualSearch())
  );
  manualOrderTotal = computed<number>(() =>
    (this.manualOrder().items || []).reduce((sum: number, item: OrderItem) => sum + (item.lineTotal || 0), 0)
  );

  aggregatedOrders = computed(() => {
    return aggregateOrders(this.allOrders(), this.bakeDate());
  });

  subscriptionOrders = computed(() => {
    const subs = this.subscriptionService.allSubscriptions().filter(s =>
      s.status === 'ACTIVE' && s.nextBakeDate === this.bakeDate()
    );
    const agg: Record<string, number> = {};
    subs.forEach(s => {
      agg[s.recipeName] = (agg[s.recipeName] || 0) + s.quantity;
    });
    return agg;
  });

  // Detailed Breakdown per Loaf Type
  loafBreakdown = computed(() => {
    const ordersAgg = this.aggregatedOrders();
    const subsAgg = this.subscriptionOrders();
    const recipes = this.savedRecipes();

    // Merge aggregations
    const totalAgg = { ...ordersAgg };
    Object.entries(subsAgg).forEach(([name, qty]) => {
      totalAgg[name] = (totalAgg[name] || 0) + qty;
    });

    const breakdown: Record<string, { quantity: number, ingredients: any[] }> = {};

    Object.entries(totalAgg).forEach(([recipeName, quantity]) => {
      const recipe = recipes.find(r => r.name === recipeName);
      if (recipe) {
        breakdown[recipeName] = {
          quantity,
          ingredients: recipe.ingredients.map(ing => ({
            name: ing.name,
            totalWeight: ing.weight * quantity
          }))
        };
      }
    });

    return breakdown;
  });

  masterDough = computed(() => {
    const ordersAgg = this.aggregatedOrders();
    const subsAgg = this.subscriptionOrders();

    const totalAgg = { ...ordersAgg };
    Object.entries(subsAgg).forEach(([name, qty]) => {
      totalAgg[name] = (totalAgg[name] || 0) + qty;
    });

    return calculateMasterDough(totalAgg, this.savedRecipes());
  });

  filteredOrders = computed(() => {
    return this.allOrders().filter(o => {
      const orderDate = o.pickupDate ? o.pickupDate.split('T')[0] : (o.createdAt ? o.createdAt.split('T')[0] : null);
      const normalizedOrderDate = orderDate ? orderDate.split(' ')[0] : null;
      return normalizedOrderDate === this.bakeDate();
    });
  });

  // All open orders across dates (not completed or cancelled)
  openOrders = computed(() => {
    return this.allOrders()
      .filter(o => o.status !== 'COMPLETED' && o.status !== 'CANCELLED')
      .sort(compareByDue);
  });

  /** "Due Mon, Dec 28 · Tomorrow" for each order card. */
  dueInfo(order: Order): DueInfo {
    return describeDue(order);
  }

  statusSummary = computed(() => {
    const orders = this.filteredOrders();
    return {
      pending: orders.filter(o => o.status === 'PENDING').length,
      ready: orders.filter(o => o.status === 'READY' || o.status === 'SHIPPED').length,
      completed: orders.filter(o => o.status === 'COMPLETED').length,
      total: orders.length
    };
  });

  constructor() {
    // React to tenant changes to reload data
    effect(() => {
      const tenant = this.tenantService.tenant();
      if (tenant) {
        logger.info('[OrdersManager] Tenant identified, loading orders and recipes:', tenant.slug);
        this.loadRealOrders();
        this.recipeService.loadRecipes();
      }
    });
  }

  /** How the order is (or will be) paid, for the order details. */
  paymentLabel(order: Order): string {
    const total = `$${(Number(order.totalPrice) || 0).toFixed(2)}`;
    if (order.paymentStatus === 'PAID') {
      const card = order.paymentMethod?.brand ? ` (${order.paymentMethod.brand} ending ${order.paymentMethod.last4})` : '';
      return `Paid ${total} by card${card}`;
    }
    if (order.paymentMethod?.type === 'VENMO') return `Venmo, ${total} (check it arrived)`;
    return `At pickup, ${total} cash (or + 3% + $1 by card)`;
  }

  ngOnInit(): void {
  }

  private tenantService = inject(TenantService);

  private get headers() {
    const slug = this.tenantService.tenant()?.slug;
    if (!slug) return new HttpHeaders();
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  loadSavedRecipes(): void {
    // Delegated to RecipeService which manages recipe fetching and caching.
    this.recipeService.loadRecipes();
  }

  loadRealOrders(): void {
    const headers = this.headers;
    if (!headers.has('x-tenant-slug')) {
      console.warn('[OrdersManager] Skipping loadRealOrders: No tenant slug identified yet.');
      return;
    }
    this.http.get<Order[]>(`${environment.apiUrl}/orders`, { headers }).subscribe({
      next: (orders) => this.allOrders.set(orders),
      error: (err) => console.error('Failed to load orders:', err)
    });
  }

  updateOrderStatus(orderId: string, status: Order['status']): void {
    this.http.patch(`${environment.apiUrl}/orders/${orderId}/status`, { status }).subscribe({
      next: () => {
        this.allOrders.update(orders =>
          orders.map(o => o.id === orderId ? { ...o, status } : o)
        );
        const order = this.allOrders().find(o => o.id === orderId);
        if (order) this.triggerNotification(order);
      }
    });
  }

  private triggerNotification(order: Order): void {
    if (order.status === 'READY' && order.type === 'PICKUP') {
      this.notificationService.sendReadyForPickup(order.customerName, order.customerPhone, order.customerEmail || '', order.notificationPreference);
    } else if (order.status === 'SHIPPED' && order.type === 'SHIPPING') {
      this.notificationService.sendOutForDelivery(order.customerName, order.customerPhone, order.customerEmail || '', 'https://daily-dough.com/track/' + order.id, order.notificationPreference);
    }
  }

  openOrderDetails(order: Order) {
    this.selectedOrder.set(order);
    this.bakerNotes.set(order.notes || '');
  }

  closeOrderDetails() {
    this.selectedOrder.set(null);
  }

  saveBakerNotes() {
    const order = this.selectedOrder();
    if (!order) return;
    this.http.patch(`${environment.apiUrl}/orders/${order.id}/notes`, { notes: this.bakerNotes() }).subscribe({
      next: () => {
        this.allOrders.update(orders =>
          orders.map(o => o.id === order.id ? { ...o, notes: this.bakerNotes() } : o)
        );
        this.modalService.showAlert('Notes updated! 📝', 'Success', 'success');
      }
    });
  }

  contactCustomer(order: Order) {
    const message = prompt(`Enter message for ${order.customerName}:`, `Hi ${order.customerName}, about your order #${order.id}...`);
    if (message) {
      this.notificationService.sendSMS(order.customerPhone, message);
      this.modalService.showAlert('Message sent! 📲', 'SMS Sent', 'success');
    }
  }

  canCancelOrder(order: Order): boolean {
    // Baker can cancel any order that isn't already completed or cancelled
    if (order.status === 'COMPLETED' || order.status === 'CANCELLED') {
      return false;
    }

    return true;
  }

  cancelOrder(order: Order) {
    console.log('cancelOrder called for order:', order.id);
    const pickupDate = order.pickupDate ? new Date(order.pickupDate) : null;
    const daysUntilPickup = pickupDate ? Math.ceil((pickupDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)) : 0;

    this.modalService.showConfirm(
      `Are you sure you want to cancel order #${order.id} for ${order.customerName}?\n\nThis order is scheduled for ${pickupDate?.toLocaleDateString()} (${daysUntilPickup} days away).\n\nCustomer will be notified of the cancellation.`,
      'Cancel Order',
      () => {
        console.log('onConfirm callback executing for order cancellation');
        this.http.patch(`${environment.apiUrl}/orders/${order.id}/status`, { status: 'CANCELLED' }, { headers: this.headers }).subscribe({
          next: () => {
            console.log('PATCH success');
            this.allOrders.update(orders =>
              orders.map(o => o.id === order.id ? { ...o, status: 'CANCELLED' } : o)
            );
            this.notificationService.sendSMS(order.customerPhone, `Your order #${order.id} has been cancelled. Please contact us if you have any questions.`);
            this.modalService.showAlert('Order cancelled and customer notified.', 'Cancelled', 'success');
          },
          error: (err) => {
            console.error('Failed to cancel order:', err);
            this.modalService.showAlert('Failed to cancel order. Please try again.', 'Error', 'error');
          }
        });
      },
      undefined,
      'Yes, cancel order',
      'Cancel'
    );
  }

  async sendTestNotifications() {
    const email = this.authService.user()?.email || '';
    const phone = prompt('Enter the phone number to receive a test SMS (optional):', '')?.trim() || '';

    if (!email && !phone) {
      this.modalService.showAlert('Add an email or phone number to send a test notification.', 'Missing Info', 'warning');
      return;
    }

    const sendEmail = email ? confirm(`Send a test email to ${email}?`) : false;
    const sendSms = phone ? confirm(`Send a test SMS to ${phone}?`) : false;

    if (!sendEmail && !sendSms) {
      this.modalService.showAlert('No notification was sent.', 'Cancelled', 'info');
      return;
    }

    const message = 'Test notification from The Daily Dough. Your alerts are working! 🥖';
    const subject = 'Test notification from The Daily Dough';
    const html = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
        <h2 style="color: #677656;">Test notification</h2>
        <p>Your Daily Dough notifications are configured and working.</p>
      </div>
    `;

    try {
      if (sendSms && phone) {
        await this.notificationService.sendSMS(phone, message);
      }
      if (sendEmail && email) {
        await this.notificationService.sendEmail(email, subject, html);
      }
      this.modalService.showAlert('Test notification sent. Check your inbox or phone.', 'Success', 'success');
    } catch (error) {
      console.error('Failed to send test notification:', error);
      this.modalService.showAlert('Failed to send test notification. Check your server logs and credentials.', 'Error', 'error');
    }
  }

  getRecipeCategory(recipeName: string): string {
    const recipe = findRecipeForItemName(recipeName, this.savedRecipes());
    return recipe?.category || 'BREAD';
  }

  getOrderWeight(order: Order): number {
    return order.items.reduce((sum, item) => sum + (item.weightGrams || 0), 0);
  }

  getItemIngredients(itemName: string, quantity: number) {
    const recipe = findRecipeForItemName(itemName, this.savedRecipes());
    if (!recipe) return [];
    return recipe.ingredients.map(ing => ({
      name: ing.name,
      weight: ing.weight * quantity
    }));
  }

  // Manual Order Methods
  openManualOrder(): void {
    this.manualOrder.set({
      customerName: '',
      customerPhone: '',
      type: 'PICKUP',
      orderSource: 'PHONE',
      status: 'PENDING',
      items: [],
      notes: '',
      pickupDate: this.bakeDate()
    });
    this.manualSearch.set('');
    this.manualQuantity.set(1);
    this.showManualOrderModal.set(true);
  }

  addManualItem(option: ManualOrderOption): void {
    const item = toManualOrderItem(option, this.manualQuantity());
    this.manualOrder.update(prev => ({ ...prev, items: [...(prev.items || []), item] }));
    this.manualQuantity.set(1);
    this.manualSearch.set('');
  }

  stepManualQuantity(delta: number): void {
    this.manualQuantity.update(q => Math.max(1, Math.min(99, (Number(q) || 1) + delta)));
  }

  removeManualItem(index: number): void {
    this.manualOrder.update(prev => ({ ...prev, items: (prev.items || []).filter((_, i) => i !== index) }));
  }

  saveManualOrder(): void {
    const order = this.manualOrder();
    if (!order.customerName || !order.items || order.items.length === 0) {
      this.modalService.showAlert('Please enter customer name and at least one item.', 'Missing Info', 'warning');
      return;
    }

    const orderId = 'M-' + Math.random().toString(36).substring(7).toUpperCase();
    const totalPrice = Math.round(this.manualOrderTotal() * 100) / 100;

    const finalOrder: Order = {
      id: orderId,
      customerId: 'manual',
      customerName: order.customerName || '',
      customerPhone: order.customerPhone || '',
      type: order.type as 'PICKUP' | 'SHIPPING',
      orderSource: order.orderSource || 'PHONE',
      status: 'PENDING',
      pickupDate: order.pickupDate || this.bakeDate(),
      items: order.items,
      notes: order.notes,
      totalPrice: totalPrice,
      shippingCost: 0,
      createdAt: new Date().toISOString()
    };

    this.http.post(`${environment.apiUrl}/orders`, finalOrder, { headers: this.headers }).subscribe({
      next: () => {
        this.allOrders.update(prev => [finalOrder, ...prev]);
        this.showManualOrderModal.set(false);
        this.modalService.showAlert('Manual order saved! 🥖', 'Success', 'success');
      },
      error: (err) => {
        console.error('Failed to save manual order:', err);
        this.modalService.showAlert('Failed to save order to cloud.', 'Error', 'error');
      }
    });
  }

  showHint() {
    const hint = this.helpService.getHint('orders');
    this.modalService.showAlert(hint.content, hint.title, 'info');
  }
}
