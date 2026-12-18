import { Component, ElementRef, EventEmitter, Input, OnChanges, Output, SimpleChanges, signal, viewChild } from '@angular/core';
import { CommonModule, PercentPipe, TitleCasePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CalculatedRecipe } from '../../logic/bakers-math';
import type { ProductNutritionDisplay } from '../storefront/storefront';
import { fullPhotoSrcSet, smallPhoto } from '../../logic/photo-variants';

@Component({
  selector: 'app-product-details-modal',
  standalone: true,
  imports: [CommonModule, PercentPipe, TitleCasePipe, DecimalPipe, FormsModule],
  template: `
    <div class="product-details-modal-overlay" (click)="close.emit()" role="dialog" aria-modal="true" aria-labelledby="product-details-title">
      <div class="product-details-modal card" (click)="$event.stopPropagation()">
        <button class="btn-close-modal" (click)="close.emit()" aria-label="Close details">×</button>

        <div class="details-body">
        <div class="details-gallery" (keydown.arrowleft)="showPhoto(activePhoto() - 1)" (keydown.arrowright)="showPhoto(activePhoto() + 1)">
          @if (photos().length > 0) {
            <div class="gallery-strip" #strip (scroll)="onStripScroll()" tabindex="0" [attr.aria-label]="product.name + ' photos'">
              @for (photo of photos(); track photo; let i = $index) {
                <div class="gallery-slide">
                  <img class="slide-backdrop" [src]="smallPhoto(photo)" alt="" aria-hidden="true" decoding="async"
                    [attr.loading]="i === 0 ? 'eager' : 'lazy'" (error)="useOriginal($event, photo)">
                  <img class="details-image" [src]="photo" [attr.srcset]="fullPhotoSrcSet(photo) || null"
                    sizes="(max-width: 768px) 92vw, 600px" width="960" height="720" decoding="async"
                    [attr.loading]="i === 0 ? 'eager' : 'lazy'" (error)="dropSrcset($event)"
                    [alt]="photos().length > 1 ? product.name + ', photo ' + (i + 1) + ' of ' + photos().length : product.name">
                </div>
              }
            </div>
            @if (photos().length > 1) {
              <button type="button" class="gallery-arrow prev" (click)="showPhoto(activePhoto() - 1)" [disabled]="activePhoto() === 0" aria-label="Previous photo">‹</button>
              <button type="button" class="gallery-arrow next" (click)="showPhoto(activePhoto() + 1)" [disabled]="activePhoto() === photos().length - 1" aria-label="Next photo">›</button>
              <span class="gallery-count" aria-live="polite">{{ activePhoto() + 1 }} / {{ photos().length }}</span>
            }
          } @else {
            <div class="details-image-placeholder" aria-hidden="true">🍞</div>
          }
        </div>
        @if (photos().length > 1) {
          <div class="gallery-thumbs" role="tablist" aria-label="Choose a photo">
            @for (photo of photos(); track photo; let i = $index) {
              <button type="button" class="gallery-thumb" role="tab" [class.active]="activePhoto() === i" [attr.aria-selected]="activePhoto() === i"
                (click)="showPhoto(i)" [attr.aria-label]="'Photo ' + (i + 1)">
                <img [src]="smallPhoto(photo)" alt="" width="64" height="48" loading="lazy" decoding="async" (error)="useOriginal($event, photo)">
              </button>
            }
          </div>
        }

        <h2 id="product-details-title">{{ product.name }}</h2>
        <p class="details-subtitle">{{product.category === 'SPECIAL' ? 'Limited Release' : (product.category | titlecase)}} @if (product.flavorProfile) { • {{product.flavorProfile | titlecase}} }</p>
        <p class="details-description">{{ product.description || 'Handcrafted with long fermentation and premium ingredients.' }}</p>

        @if (nutrition; as n) {
          <section class="details-section nutrition">
            <h3>Nutrition Facts</h3>
            @if (n.hasData) {
              @if (n.itemWeightGrams) {
                <p class="item-weight-note">Each {{ product.name }} weighs about <strong>{{ n.itemWeightGrams }}g</strong>.</p>
              }
              <p class="nutrition-label">{{n.label}}</p>
              <div class="nutrition-grid">
                <div><span>Calories</span><strong>{{n.calories | number:'1.0-0'}}</strong></div>
                <div><span>Protein</span><strong>{{n.protein | number:'1.0-1'}}g</strong></div>
                <div><span>Carbs</span><strong>{{n.carbs | number:'1.0-1'}}g</strong></div>
                <div><span>Fat</span><strong>{{n.fat | number:'1.0-1'}}g</strong></div>
              </div>

              <div class="grams-calculator">
                <button type="button" class="grams-calculator-toggle" (click)="showGramsCalculator.set(!showGramsCalculator())">
                  🍽️ Calculate for the amount you'll eat
                </button>
                @if (showGramsCalculator()) {
                  <div class="grams-calculator-body">
                    <label for="grams-eaten">Grams eaten</label>
                    <div class="grams-input-row">
                      <input
                        id="grams-eaten"
                        type="range"
                        min="1"
                        [max]="sliderMax()"
                        step="1"
                        [ngModel]="gramsEaten()"
                        (ngModelChange)="gramsEaten.set(+$event)"
                      >
                      <input
                        type="number"
                        min="0"
                        class="grams-number"
                        [ngModel]="gramsEaten()"
                        (ngModelChange)="gramsEaten.set(+$event)"
                        aria-label="Grams eaten (number)"
                      >
                      <span>g</span>
                    </div>
                    <p class="grams-hint">
                      @if (n.itemWeightGrams) {
                        A whole {{ product.name }} is about {{ n.itemWeightGrams }}g; a slice is usually 40–60g.
                      } @else {
                        A slice is usually 40–60g.
                      }
                    </p>
                    <div class="nutrition-grid grams-result">
                      <div><span>Calories</span><strong>{{n.perGram.calories * gramsEaten() | number:'1.0-0'}}</strong></div>
                      <div><span>Protein</span><strong>{{n.perGram.protein * gramsEaten() | number:'1.0-1'}}g</strong></div>
                      <div><span>Carbs</span><strong>{{n.perGram.carbs * gramsEaten() | number:'1.0-1'}}g</strong></div>
                      <div><span>Fat</span><strong>{{n.perGram.fat * gramsEaten() | number:'1.0-1'}}g</strong></div>
                    </div>
                  </div>
                }
              </div>
            } @else {
              <p class="nutrition-missing">Nutrition details are not available for this item yet.</p>
            }
          </section>
        }

        <section class="details-section">
          <h3>More Info</h3>
          <ul class="details-list">
            <li>Hydration: <strong>{{product.trueHydration | percent:'1.0-0'}}</strong></li>
            @if (product.itemWeightGrams) {
              <li>Weight: <strong>~{{product.itemWeightGrams}}g each</strong></li>
            }
            <li>Serving size: <strong>{{product.servingSizeGrams || 50}}g</strong></li>
            @if (product.prepTimeMinutes) {
              <li>Prep time: <strong>{{product.prepTimeMinutes}} min</strong></li>
            }
            @if (product.bakeTimeMinutes) {
              <li>Bake time: <strong>{{product.bakeTimeMinutes}} min</strong></li>
            }
          </ul>
        </section>

        @if (product.ingredients && product.ingredients.length > 0) {
          <section class="details-section">
            <h3>Ingredients</h3>
            <p class="ingredient-list">
              @for (ingredient of product.ingredients; track ingredient.name; let idx = $index) {
                {{ingredient.name}}@if (idx < product.ingredients.length - 1) {, }
              }
            </p>
          </section>
        }

        </div>

        <div class="details-actions">
          <button class="btn-outline" (click)="close.emit()">Close</button>
          <button class="btn-primary" (click)="addToBag.emit(product)">Add to Bag</button>
        </div>
      </div>
    </div>
  `,
  styleUrls: ['./product-details-modal.css']
})
export class ProductDetailsModalComponent implements OnChanges {
  @Input({ required: true }) product!: CalculatedRecipe;
  @Input() nutrition: ProductNutritionDisplay | null = null;
  @Output() close = new EventEmitter<void>();
  @Output() addToBag = new EventEmitter<CalculatedRecipe>();

  showGramsCalculator = signal(false);
  gramsEaten = signal(50);
  sliderMax = signal(500);

  /** Which photo of the gallery is showing. */
  activePhoto = signal<number>(0);
  private strip = viewChild<ElementRef<HTMLElement>>('strip');
  readonly smallPhoto = smallPhoto;
  readonly fullPhotoSrcSet = fullPhotoSrcSet;

  /** All of the product's photos, cover first. */
  photos(): string[] {
    const images = (this.product?.images ?? []).filter((url: string) => !!url);
    if (images.length > 0) return images;
    return this.product?.imageUrl ? [this.product.imageUrl] : [];
  }

  showPhoto(index: number): void {
    const strip = this.strip()?.nativeElement;
    const target = Math.max(0, Math.min(index, this.photos().length - 1));
    this.activePhoto.set(target);
    strip?.scrollTo({ left: target * strip.clientWidth, behavior: 'smooth' });
  }

  /** Swiping the strip updates the counter and thumbnails. */
  onStripScroll(): void {
    const strip = this.strip()?.nativeElement;
    if (!strip || strip.clientWidth === 0) return;
    this.activePhoto.set(Math.round(strip.scrollLeft / strip.clientWidth));
  }

  /** A srcset candidate failed (e.g. an older photo without siblings): use src. */
  dropSrcset(event: Event): void {
    const img = event.target as HTMLImageElement | null;
    if (img?.hasAttribute('srcset')) img.removeAttribute('srcset');
  }

  /** The small sibling is missing: fall back to the photo itself. */
  useOriginal(event: Event, photo: string): void {
    const img = event.target as HTMLImageElement | null;
    if (img && img.getAttribute('src') !== photo) img.src = photo;
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Default the grams input to a whole item (or a serving) only when a
    // different product is selected — not on every re-render.
    const productChange = changes['product'];
    const isNewProduct = !productChange || productChange.firstChange
      || productChange.previousValue?.id !== productChange.currentValue?.id;
    if (!isNewProduct) return;
    this.activePhoto.set(0);
    const strip = this.strip()?.nativeElement;
    if (strip) strip.scrollLeft = 0;

    const itemWeight = this.nutrition?.itemWeightGrams || this.product?.itemWeightGrams;
    const defaultGrams = itemWeight || this.nutrition?.servingSizeGrams || this.product?.servingSizeGrams || 50;
    this.gramsEaten.set(defaultGrams);
    this.sliderMax.set(Math.max(500, Math.ceil(defaultGrams * 1.5)));
  }
}
