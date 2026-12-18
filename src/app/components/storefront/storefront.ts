import { Component, OnInit, signal, inject, computed, effect } from '@angular/core';
import { HelpService } from '../../services/help.service';
import { ModalService } from '../../services/modal.service';
import { CommonModule, CurrencyPipe, TitleCasePipe, DatePipe, PercentPipe, NgOptimizedImage } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { CalculatedRecipe, RecipeCategory, FlavorProfile, Review, calculateBakersMath } from '../../logic/bakers-math';
import { getStartingPrice } from '../../logic/pack-options';
import { CartService } from '../../services/cart.service';
import { AuthService } from '../../services/auth.service';
import { ReviewService } from '../../services/review.service';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ReviewModalComponent } from '../review-modal/review-modal';
import { SubscriptionModalComponent } from '../subscription-modal/subscription-modal';
import { ProductDetailsModalComponent } from '../product-details-modal/product-details-modal';
import { TenantService } from '../../services/tenant.service';
import { AppLoadService } from '../../services/app-load.service';
import { RecipeService } from '../../services/recipe.service';
import { SubscriptionGateService } from '../../services/subscription-gate.service';
import { logger } from '../../utils/logger';
import { isStarterProduct } from '../../logic/starter-product';

export interface ProductNutritionDisplay {
  hasData: boolean;
  label: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  perGram: { calories: number; protein: number; carbs: number; fat: number };
  servingSizeGrams: number;
  itemWeightGrams?: number;
}

import { Testimonial, TESTIMONIALS } from '../../data/testimonials';
import { cardPhotoSrcSet, isStoredPhoto } from '../../logic/photo-variants';
@Component({
  selector: 'app-storefront',
  standalone: true,
  imports: [CommonModule, CurrencyPipe, TitleCasePipe, DatePipe, PercentPipe, FormsModule, NgOptimizedImage, RouterLink, ReviewModalComponent, SubscriptionModalComponent, ProductDetailsModalComponent],
  templateUrl: './storefront.html',
  styleUrls: ['./storefront.css']
})
export class StorefrontComponent implements OnInit {
  private cartService = inject(CartService);
  protected authService = inject(AuthService);
  protected reviewService = inject(ReviewService);
  /** Three short real Google reviews under the menu (the rest are on About). */
  readonly featuredTestimonials: readonly Testimonial[] = TESTIMONIALS.slice(0, 3);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private http = inject(HttpClient);
  private helpService = inject(HelpService);
  private modalService = inject(ModalService);
  private readonly subscriptionGate = inject(SubscriptionGateService);
  private recipeService = inject(RecipeService);

  products = this.recipeService.savedRecipes;
  isLoading = this.recipeService.isLoading;
  private readonly allCategories: readonly RecipeCategory[] = ['BREAD', 'PASTRY', 'COOKIE', 'BAGEL', 'MUFFIN', 'SPECIAL', 'OTHER'];
  /**
   * Only the category tabs with something in them, so an empty tab (e.g.
   * Pastry or Muffin before those are on the menu) doesn't lead to a blank
   * page. A tab comes back on its own once a product is added to it.
   */
  categories = computed<RecipeCategory[]>(() => {
    const isBaker = this.authService.isBaker();
    const inUse = new Set<RecipeCategory>(
      this.products().filter((p) => isBaker || !p.isHidden).map((p) => p.category)
    );
    return this.allCategories.filter((cat) => inUse.has(cat));
  });
  selectedCategory = signal<RecipeCategory | 'ALL'>('ALL');
  selectedFlavor = signal<FlavorProfile | 'ALL'>('ALL');

  selectedProductForReview = signal<CalculatedRecipe | null>(null);
  selectedProductDetails = signal<CalculatedRecipe | null>(null);
  // Computed once per selected product (not once per change-detection pass),
  // so the details modal's grams input isn't reset on every re-render.
  selectedProductNutrition = computed(() => {
    const product = this.selectedProductDetails();
    return product ? this.getNutritionDisplay(product) : null;
  });
  showReviewsForProduct = signal<string | null>(null);
  showSubscriptionInfo = signal(false);
  searchTerm = signal('');

  replyingToReviewId = signal<string | null>(null);
  replyText = signal<string>('');

  editingReviewId = signal<string | null>(null);
  editReviewText = signal<string>('');
  editReviewRating = signal<number>(5);

  productToDelete = signal<CalculatedRecipe | null>(null);

  filteredProducts = computed(() => {
    const category = this.selectedCategory();
    const flavor = this.selectedFlavor();
    const search = this.searchTerm().toLowerCase();
    const isBaker = this.authService.isBaker();

    const visible = this.products().filter(p => {
      // If baker, show everything. If customer, only show if not hidden.
      if (!isBaker && p.isHidden) return false;

      const matchCategory = category === 'ALL' || p.category === category;
      const matchFlavor = flavor === 'ALL' || (p.flavorProfile && p.flavorProfile.toUpperCase() === flavor.toUpperCase());
      const matchSearch = p.name.toLowerCase().includes(search) ||
                          p.description?.toLowerCase().includes(search);
      return matchCategory && matchFlavor && matchSearch;
    });
    // Bernie's starter isn't bread to eat, so it sits at the end of the list
    // (last in the Bread tab). Stable: nothing else moves.
    return [...visible.filter(p => !isStarterProduct(p)), ...visible.filter(p => isStarterProduct(p))];
  });

  topRatedByCategory = computed(() => {
    const products = this.products();
    const categories: RecipeCategory[] = ['BREAD', 'PASTRY', 'COOKIE', 'BAGEL', 'MUFFIN', 'SPECIAL', 'OTHER'];
    const topRated: Record<string, string> = {};

    categories.forEach(cat => {
      const catProducts = products.filter(p => p.category === cat);
      if (catProducts.length > 0) {
        const top = catProducts.reduce((prev, current) => {
          const prevRating = this.reviewService.getAverageRating(prev.id || '')();
          const currRating = this.reviewService.getAverageRating(current.id || '')();

          if (prevRating > currRating) return prev;
          if (currRating > prevRating) return current;

          // If ratings are equal, pick the one with more reviews
          const prevCount = this.getReviews(prev.id || '').length;
          const currCount = this.getReviews(current.id || '').length;
          return prevCount >= currCount ? prev : current;
        });

        const topRating = this.reviewService.getAverageRating(top.id || '')();
        // For Experimental category, we show the badge if it has any rating
        // For others, maybe we only want 4+? The existing logic was > 0.
        if (top.id && topRating > 0) {
          topRated[cat] = top.id;
        }
      }
    });

    return topRated;
  });

  isTopRated(product: CalculatedRecipe): boolean {
    const topId = this.topRatedByCategory()[product.category];
    return topId === product.id;
  }

  setCategory(category: RecipeCategory | 'ALL') {
    this.selectedCategory.set(category);
    // Reset flavor if not bread
    if (category !== 'BREAD' && category !== 'ALL') {
      this.selectedFlavor.set('ALL');
    }
  }

  setFlavor(flavor: FlavorProfile | 'ALL') {
    this.selectedFlavor.set(flavor);
  }

  constructor() {
    // React to tenant changes to reload recipes
    effect(() => {
      const tenant = this.tenantService.tenant();
      if (tenant) {
        logger.info('[Storefront] Tenant identified, loading recipes:', tenant.slug);
        this.recipeService.loadRecipes();
      }
    });

    // Reviews are for things you've ordered: find out which, once signed in.
    effect(() => {
      if (this.tenantService.tenant() && this.authService.isAuthenticated() && !this.authService.isBaker()) {
        this.reviewService.loadEligible();
      } else {
        this.reviewService.clearEligible();
      }
    });
  }

  ngOnInit(): void {
    this.route.queryParamMap.subscribe(params => {
      this.searchTerm.set(params.get('q') || '');
    });
  }

  private tenantService = inject(TenantService);
  private appLoadService = inject(AppLoadService);

  private get headers() {
    const slug = this.tenantService.tenant()?.slug || 'thedailydough';
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  private getOptimizedRecipesForStorage(recipes: CalculatedRecipe[]) {
    return recipes.map(r => ({
      id: r.id,
      name: r.name,
      category: r.category,
      flavorProfile: r.flavorProfile,
      description: r.description,
      price: r.price,
      imageUrl: r.imageUrl,
      images: r.images,
      trueHydration: r.trueHydration,
      averageRating: r.averageRating,
      isHidden: r.isHidden,
      servingSizeGrams: r.servingSizeGrams,
      itemWeightGrams: r.itemWeightGrams,
      packOptions: r.packOptions,
      ingredients: r.ingredients?.map(ing => ({
        name: ing.name,
        weight: ing.weight,
        type: ing.type,
        nutrition: ing.nutrition
      }))
    }));
  }

  private normalizeRecipeImages(recipes: CalculatedRecipe[]): CalculatedRecipe[] {
    return recipes.map(recipe => {
      if (recipe.images && recipe.images.length > 0) {
        return recipe;
      }

      if (recipe.imageUrl) {
        return {
          ...recipe,
          images: [recipe.imageUrl]
        };
      }

      return recipe;
    });
  }


  isInlineImage(url?: string | null): boolean {
    if (!url) return false;
    return url.startsWith('data:') || url.startsWith('blob:');
  }

  isUnsplashImage(url?: string | null): boolean {
    return !!url && url.includes('unsplash.com');
  }

  getImageUrl(url?: string | null, width = 800, format: 'webp' | 'jpg' = 'webp'): string {
    if (!url) return '';
    if (!this.isUnsplashImage(url)) return url;

    const separator = url.includes('?') ? '&' : '?';
    const unsplashFormat = format === 'webp' ? 'webp' : 'jpg';
    return `${url}${separator}fm=${unsplashFormat}&w=${width}&q=75`;
  }

  getImageSrcSet(url?: string | null): string {
    if (!url) return '';
    // Photos in our storage have 16:10 card crops (see photo-variants.ts).
    // If one is missing, onCardImageError falls back to the full photo in src.
    if (isStoredPhoto(url)) return cardPhotoSrcSet(url);
    if (!this.isUnsplashImage(url)) return '';
    return [
      `${this.getImageUrl(url, 400)} 400w`,
      `${this.getImageUrl(url, 800)} 800w`,
      `${this.getImageUrl(url, 1200)} 1200w`
    ].join(', ');
  }

  /** Which photo each multi-photo card is showing, by product id. */
  private cardPhotos = signal<Record<string, number>>({});

  cardPhotoIndex(productId: string | undefined): number {
    return this.cardPhotos()[productId ?? ''] ?? 0;
  }

  /** Swiping a card's photos moves its dots. */
  onCardScroll(productId: string | undefined, scroller: HTMLElement): void {
    if (!productId || scroller.clientWidth === 0) return;
    const index = Math.round(scroller.scrollLeft / scroller.clientWidth);
    if (index !== this.cardPhotoIndex(productId)) {
      this.cardPhotos.update((current: Record<string, number>) => ({ ...current, [productId]: index }));
    }
  }

  /** Card arrows (shown on hover on desktop): one photo left or right. */
  scrollCardPhoto(scroller: HTMLElement, productId: string | undefined, delta: number): void {
    const index = this.cardPhotoIndex(productId) + delta;
    scroller.scrollTo({ left: index * scroller.clientWidth, behavior: 'smooth' });
  }

  /** A srcset candidate failed to load: drop srcset so the browser uses src. */
  onCardImageError(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img?.hasAttribute('srcset')) img.removeAttribute('srcset');
  }


  loadRecipes(): void {
    // Delegate recipe loading to RecipeService which manages the savedRecipes signal and caching.
    const slug = this.tenantService.tenant()?.slug;
    if (!slug) {
      console.warn('[Storefront] Skipping loadRecipes: No tenant slug identified yet.');
      this.appLoadService.setStorefrontReady(true);
      return;
    }
    this.recipeService.loadRecipes();
    this.appLoadService.setStorefrontReady(true);
  }

  deleteReview(reviewId: string): void {
    if (confirm('Are you sure you want to delete this review?')) {
      this.reviewService.deleteReview(reviewId);
    }
  }

  startReply(review: Review): void {
    this.replyingToReviewId.set(review.id);
    this.replyText.set(review.reply || '');
  }

  submitReply(reviewId: string): void {
    if (!this.replyText().trim()) return;
    this.reviewService.replyToReview(reviewId, this.replyText());
    this.cancelReply();
  }

  cancelReply(): void {
    this.replyingToReviewId.set(null);
    this.replyText.set('');
  }

  startEditReview(review: Review): void {
    this.editingReviewId.set(review.id);
    this.editReviewText.set(review.comment);
    this.editReviewRating.set(review.rating);
  }

  submitEditReview(reviewId: string): void {
    if (!this.editReviewText().trim()) return;
    this.reviewService.updateReview(reviewId, this.editReviewRating(), this.editReviewText());
    this.cancelEditReview();
  }

  cancelEditReview(): void {
    this.editingReviewId.set(null);
    this.editReviewText.set('');
    this.editReviewRating.set(5);
  }

  /** The jar of starter is a one-time purchase, so it has no Subscribe button. */
  isStarter(product: CalculatedRecipe): boolean {
    return isStarterProduct(product);
  }

  addToCart(product: CalculatedRecipe): void {
    this.modalService.showCustomization(product);
  }

  onProductCardClick(product: CalculatedRecipe, event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    // Ignore clicks on already interactive controls inside the card.
    if (target.closest('button, a, input, textarea, select, .rating-display, .reviews-list, .reply-editor')) {
      return;
    }

    this.openProductDetails(product);
  }

  openProductDetails(product: CalculatedRecipe): void {
    this.selectedProductDetails.set(product);
  }

  closeProductDetails(): void {
    this.selectedProductDetails.set(null);
  }

  /** From the details view: hand off to the bag dialog and close the
   * details behind it, so once the item is added the shopper is back on
   * the storefront rather than on a details card they'd already read. */
  addToBagFromDetails(product: CalculatedRecipe): void {
    this.closeProductDetails();
    this.addToCart(product);
  }

  /** "From $X" when the product has multiple pack sizes, otherwise its price. */
  priceLabel(product: CalculatedRecipe): { price: number; isFrom: boolean } {
    return getStartingPrice(product);
  }

  getNutritionDisplay(product: CalculatedRecipe): ProductNutritionDisplay {
    const hasIngredients = Array.isArray(product.ingredients) && product.ingredients.length > 0;
    // Recalculate from ingredients if the DB-provided recipe has no nutrition
    // totals attached (e.g. legacy cached data) — this also gives us the
    // per-gram basis needed for the "how many grams did you eat?" calculator.
    const fallback = (!product.totalNutrition || product.totalNutrition.calories === 0) && hasIngredients
      ? calculateBakersMath({
        ...product,
        ingredients: product.ingredients
      })
      : product;

    const servingSizeGrams = fallback.servingSizeGrams || product.servingSizeGrams || 50;
    const itemWeightGrams = fallback.itemWeightGrams || product.itemWeightGrams || undefined;
    // Prefer per-baked-gram (batch ÷ finished weight) so the grams-eaten
    // calculator reflects what's on the plate, not raw dough.
    const perGram = fallback.nutritionPerBakedGram || fallback.nutritionPerGram || { calories: 0, protein: 0, carbs: 0, fat: 0 };

    if (!perGram.calories) {
      return {
        hasData: false,
        label: 'Nutrition data unavailable',
        calories: 0,
        protein: 0,
        carbs: 0,
        fat: 0,
        perGram,
        servingSizeGrams,
        itemWeightGrams
      };
    }

    // Headline figures are for one whole item when we know its weight,
    // otherwise for a standard serving.
    const headlineGrams = itemWeightGrams || servingSizeGrams;
    return {
      hasData: true,
      label: itemWeightGrams ? `Per item (~${itemWeightGrams}g)` : `Per serving (${servingSizeGrams}g)`,
      calories: perGram.calories * headlineGrams,
      protein: perGram.protein * headlineGrams,
      carbs: perGram.carbs * headlineGrams,
      fat: perGram.fat * headlineGrams,
      perGram,
      servingSizeGrams,
      itemWeightGrams
    };
  }

  /** Same dialog as Add to Bag (pack, sliced/double-baked, notes, quantity)
   * with "Weekly subscription" pre-selected. Guests are told why an account
   * is needed and offered a way in that returns them here. */
  subscribe(product: CalculatedRecipe): void {
    if (!this.subscriptionGate.canSubscribe()) {
      this.subscriptionGate.explain('/front');
      return;
    }
    this.modalService.showCustomization(product, { subscription: true });
  }

  confirmDeleteProduct(product: CalculatedRecipe): void {
    this.productToDelete.set(product);
  }

  cancelDelete(): void {
    this.productToDelete.set(null);
  }

  executeDelete(): void {
    const product = this.productToDelete();
    if (!product || !product.id) return;

    this.recipeService.deleteRecipe(product.id).subscribe({
      next: () => {
        logger.info('Product delete processed for:', product.id);
        // RecipeService updates the products signal (savedRecipes) and persists cache.
        this.cancelDelete();
      },
      error: (err) => {
        console.error('Failed to delete product (unexpected):', err);
        // Ensure UI still reflects deletion as fallback
        const updated = this.products().filter(p => p.id !== product.id);
        this.products.set(updated);
        this.recipeService.persistToLocalCache(updated);
        this.cancelDelete();
      }
    });
  }

  deleteProduct(product: CalculatedRecipe): void {
    this.confirmDeleteProduct(product);
  }

  editProduct(product: CalculatedRecipe): void {
    if (!product) {
      logger.error('[Storefront] editProduct called with null product');
      return;
    }

    const recipeId = product.id || (product as any)._id;
    logger.debug('[Storefront] Attempting to edit product:', {
      name: product.name,
      id: product.id,
      _id: (product as any)._id
    });

    if (!recipeId) {
      logger.error('[Storefront] editProduct: product missing ID', product);
      // Try to find by name in the products signal if id is missing
      const found = this.products().find(p => p.name === product.name && p.id);
      if (found && found.id) {
        logger.debug('[Storefront] Found product ID from signal by name:', found.id);
        this.router.navigate(['/calculator', found.id]);
        return;
      }
      alert('Could not find an ID for this recipe to edit. Please try reloading the page.');
      return;
    }

    logger.info('[Storefront] Navigating to /calculator/' + recipeId);

    // Using a tiny timeout to ensure we're out of any current event loop / change detection cycle
    // and that stopPropagation has fully taken effect if it was a race condition.
    setTimeout(() => {
      this.router.navigate(['/calculator', recipeId])
        .then(success => {
          if (success) {
            logger.info('[Storefront] Navigation successful to /calculator/' + recipeId);
          } else {
            console.error('[Storefront] Navigation FAILED to /calculator/' + recipeId);
            // Fallback: direct window location if router fails for some reason
            // window.location.href = `/calculator/${recipeId}`;
          }
        })
        .catch(err => {
          logger.error('[Storefront] Error during navigation:', err);
        });
    }, 10);
  }

  openReviewModal(product: CalculatedRecipe) {
    this.selectedProductForReview.set(product);
    if (product.id) {
      this.reviewService.fetchReviewsForRecipe(product.id);
    }
  }

  toggleReviews(productId: string) {
    if (this.showReviewsForProduct() === productId) {
      this.showReviewsForProduct.set(null);
    } else {
      this.reviewService.fetchReviewsForRecipe(productId);
      this.showReviewsForProduct.set(productId);
    }
  }

  getReviews(productId: string): Review[] {
    return this.reviewService.getReviewsForRecipe(productId)();
  }

  showHint() {
    const hint = this.helpService.getHint('storefront');
    this.modalService.showAlert(hint.content, hint.title, 'info');
  }
}
