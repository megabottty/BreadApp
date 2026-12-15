import { Component, inject, signal, computed, effect, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ModalService } from '../../services/modal.service';
import { CartService, PackOption, SecondFlavor } from '../../services/cart.service';
import { RecipeService } from '../../services/recipe.service';
import { CalculatedRecipe } from '../../logic/bakers-math';
import { flavorLabels, twoFlavorPartners } from '../../logic/pack-options';
import { ToastService } from '../../services/toast.service';
import { SubscriptionGateService } from '../../services/subscription-gate.service';
import { isStarterProduct } from '../../logic/starter-product';

@Component({
  selector: 'app-product-customization-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './product-customization-modal.html',
  styleUrls: ['./product-customization-modal.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProductCustomizationModalComponent {
  modalService = inject(ModalService);
  cartService = inject(CartService);
  private readonly toastService = inject(ToastService);
  private readonly subscriptionGate = inject(SubscriptionGateService);
  private readonly recipeService = inject(RecipeService);

  notes = signal<string>('');
  /** One-time purchase (false) or weekly subscription (true). */
  isSubscription = signal<boolean>(false);

  /** A jar of starter is a one-time purchase: no weekly subscription. */
  readonly canSubscribe = computed<boolean>(() => {
    const product = this.modalService.activeModal()?.product;
    return !!product && !isStarterProduct(product);
  });
  quantity = signal<number>(1);
  packOptions = signal<PackOption[]>([]);
  selectedPackId = signal<string>('');
  /** Second flavor for a two-flavor pack; '' = same flavor for the whole pack. */
  secondFlavorId = signal<string>('');

  private readonly selectedPack = computed<PackOption | undefined>(() =>
    this.packOptions().find(option => option.id === this.selectedPackId())
  );

  /** Other flavors this pack can be split with (none for the 4 pack, or a subscription). */
  flavorPartners = computed<CalculatedRecipe[]>(() => {
    const product = this.modalService.activeModal()?.product;
    if (!product || this.isSubscription()) return [];
    return twoFlavorPartners(product, this.selectedPack(), this.recipeService.savedRecipes());
  });

  /** "4 Plain + 4 Poppy Seed" under the picker, once a second flavor is chosen. */
  splitSummary = computed<string>(() => {
    const product = this.modalService.activeModal()?.product;
    const pack = this.selectedPack();
    const second = this.flavorPartners().find(p => p.id === this.secondFlavorId());
    if (!product || !pack || !second) return '';
    const [labelA, labelB] = flavorLabels(product.name, second.name);
    return `${pack.size / 2} ${labelA} + ${pack.size / 2} ${labelB}`;
  });

  /** The chosen pack could be split, but weekly subscriptions are one flavor. */
  splitBlockedBySubscription = computed<boolean>(() => {
    const product = this.modalService.activeModal()?.product;
    if (!product || !this.isSubscription()) return false;
    return twoFlavorPartners(product, this.selectedPack(), this.recipeService.savedRecipes()).length > 0;
  });

  /** Short name for a partner in the picker ("Poppy Seed", not "Poppy Seed Bagels"). */
  partnerLabel(partner: CalculatedRecipe): string {
    const product = this.modalService.activeModal()?.product;
    return product ? flavorLabels(product.name, partner.name)[1] : partner.name;
  }

  /** Price shown in the header: the selected pack's price, or the base price when there are no packs. */
  displayPrice = computed(() => {
    const pack = this.packOptions().find(option => option.id === this.selectedPackId());
    if (pack) return pack.price;
    return this.modalService.activeModal()?.product?.price || 0;
  });

  // Fetch add-ons from product data
  getAddOns() {
    const product = this.modalService.activeModal()?.product;
    if (!product) return [];

    const productName = (product.name || '').toLowerCase();
    // Pull-apart breads (monkey, star) are never sliced or double baked.
    const isMonkeyBread = productName.includes('monkey') || productName.includes('star bread');
    // Match "roll"/"rolls" as a whole word only, so bread names like
    // "Rolled in Oats Sourdough Bread" (which contain "roll" as a substring
    // of "Rolled") don't get misidentified as cinnamon rolls.
    const isRollProduct = /\brolls?\b/.test(productName);
    // Frosting is only for cinnamon rolls; dinner rolls get no default add-ons.
    const isCinnamonRoll = isRollProduct && productName.includes('cinnamon');
    const isBreadProduct = product.category === 'BREAD' || productName.includes('bread') || productName.includes('loaf');

    let addons: any[] = [];

    // 1. If the database has add-ons for this recipe, use them
    if (product.available_addons && product.available_addons.length > 0) {
      addons = product.available_addons.map(addon => ({
        ...addon,
        selected: false
      }));
    }
    // 2. Otherwise use fallback logic based on category/name.
    // Check bread first since it's the more specific/reliable signal (category-backed);
    // this also prevents "Rolled in ... Bread" from matching the roll branch below.
    else if (!isStarterProduct(product)) {
      if (isBreadProduct && !isRollProduct) {
        addons = [
          { name: 'Sliced', price: 2.00, selected: false },
          { name: 'Double Baked (Extra Crusty)', price: 1.00, selected: false }
        ];
      } else if (isCinnamonRoll) {
        addons = [
          { name: 'Extra Frosting', price: 1.50, selected: false },
          { name: 'Warm it up', price: 0, selected: false }
        ];
      }
    }

    // 3. Special rule: Monkey Bread should never have slicing or double baked options
    if (isMonkeyBread) {
      addons = addons.filter(addon => {
        const addonName = (addon.name || '').toLowerCase();
        const isForbidden =
          addonName.includes('slice') ||
          addonName.includes('baked') ||
          addonName.includes('crunchy') ||
          addonName.includes('crusty');
        return !isForbidden;
      });
    }

    return addons;
  }

  addOns = signal<any[]>(this.getAddOns());

  // We use an effect to initialize add-ons when the modal opens
  constructor() {
    effect(() => {
      const modal = this.modalService.activeModal();
      if (modal?.type === 'customization' && modal.product) {
        // Reset state every time the modal is opened with a product
        this.addOns.set(this.getAddOns());
        const product = modal.product;
        const options = this.cartService.getPackOptions(product);
        this.packOptions.set(options);
        this.selectedPackId.set(options[0]?.id || '');
        this.secondFlavorId.set('');
        this.notes.set('');
        this.quantity.set(1);
        this.isSubscription.set(!!modal.subscription);
      }
    });
  }


  // This method is no longer called from the template to avoid NG0600
  updateAddOns() {
    // Keep for legacy/internal use if needed, but not in template
  }

  toggleAddOn(index: number) {
    this.addOns.update(prev => {
      const next = [...prev];
      next[index] = { ...next[index], selected: !next[index].selected };
      return next;
    });
  }

  close() {
    this.modalService.close();
  }

  addToCart() {
    const modal = this.modalService.activeModal();
    if (modal?.product) {
      const selectedOptions = this.addOns()
        .filter(a => a.selected)
        .map(a => ({ name: a.name, price: a.price }));

      const packOption = this.packOptions().find(option => option.id === this.selectedPackId()) || undefined;
      const quantity = this.quantity();
      const isSubscription = this.isSubscription() && this.canSubscribe();
      // Only a flavor still offered for the chosen pack (switching 8 -> 4 hides the picker).
      const partner = this.flavorPartners().find(p => p.id === this.secondFlavorId());
      const secondFlavor: SecondFlavor | undefined = partner?.id ? { recipeId: partner.id, name: partner.name } : undefined;

      // A subscription must belong to an account (see SubscriptionGateService).
      if (isSubscription && !this.subscriptionGate.canSubscribe()) {
        this.close();
        this.subscriptionGate.explain('/front');
        return;
      }

      this.cartService.addToCart(
        modal.product,
        quantity,
        this.notes(),
        selectedOptions,
        packOption,
        isSubscription,
        secondFlavor
      );
      this.close();
      // Stay on the storefront so they can keep browsing; the toast (and the
      // nav badge) confirm it landed, with a one-tap route to the bag.
      const productName = secondFlavor ? `${modal.product.name} + ${secondFlavor.name}` : modal.product.name;
      const what = quantity > 1 ? `${quantity} × ${productName}` : productName;
      const message = isSubscription ? `Added a weekly subscription for ${what} to your bag.` : `Added ${what} to your bag.`;
      this.toastService.success(message, 4000, { label: 'View bag', route: '/cart' });
    }
  }

  increment() {
    this.quantity.update(q => q + 1);
  }

  decrement() {
    this.quantity.update(q => Math.max(1, q - 1));
  }
}
