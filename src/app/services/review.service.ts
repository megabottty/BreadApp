import { Injectable, signal, computed, inject } from '@angular/core';
import { Review, Recipe } from '../logic/bakers-math';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, tap } from 'rxjs';
import { TenantService } from './tenant.service';
import { environment } from '../../environments/environment';
import { logger } from '../utils/logger';
import { RecipeService } from './recipe.service';

/** What the signed-in customer sends; the server adds who they are. */
export interface NewReview {
  recipeId: string;
  rating: number;
  comment: string;
}

/** One item on a review link's page (from the "how was it?" message). */
export interface ReviewLinkItem {
  recipeId: string;
  name: string;
  imageUrl: string | null;
  review: { rating: number; comment: string } | null;
}

export interface ReviewLinkOrder {
  orderId: string;
  firstName: string;
  items: ReviewLinkItem[];
}

@Injectable({
  providedIn: 'root'
})
export class ReviewService {
  private http = inject(HttpClient);
  private tenantService = inject(TenantService);
  private apiUrl = environment.apiUrl + '/orders';
  private allReviews = signal<Review[]>([]);
  /** Items the signed-in customer has ordered, so may review. */
  private eligible = signal<ReadonlySet<string>>(new Set<string>());

  private get headers() {
    const slug = this.tenantService.tenant()?.slug || 'thedailydough';
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  private recipeService = inject(RecipeService);

  constructor() {
    // Local caching removed per user request
    // this.loadReviewsFromLocalStorage();
  }

  private loadReviewsFromLocalStorage() {
    if (typeof localStorage === 'undefined') return;
    const saved = localStorage.getItem('bakery_reviews');
    if (saved) {
      try {
        this.allReviews.set(JSON.parse(saved));
      } catch (e) {
        console.error('Error loading reviews from localStorage', e);
      }
    }
  }

  fetchReviewsForRecipe(recipeId: string) {
    if (!recipeId) return;
    logger.info(`[ReviewService] Fetching reviews for recipe: ${recipeId}`);
    this.http.get<any[]>(`${this.apiUrl}/recipes/${recipeId}/reviews`, { headers: this.headers }).subscribe({
      next: (reviews) => {
        logger.debug(`[ReviewService] Received ${reviews.length} reviews for recipe: ${recipeId}`);
        this.allReviews.update(prev => {
          // Filter out existing reviews for this recipe to avoid duplicates
          const otherReviews = prev.filter(p => p.recipeId !== recipeId);
          // Ensure reviews have a date
          const validatedReviews = reviews.map(r => ({
            ...r,
            date: r.date || new Date().toISOString()
          }));
          return [...otherReviews, ...validatedReviews];
        });

        // Also update localStorage for persistence consistency
        // localStorage.setItem('bakery_reviews', JSON.stringify(this.allReviews()));
      },
      error: (err) => logger.error(`[ReviewService] Error fetching reviews for ${recipeId}`, err)
    });
  }

  getReviewsForRecipe(recipeId: string) {
    return computed(() => this.allReviews().filter(r => r.recipeId === recipeId));
  }

  getAverageRating(recipeId: string) {
    return computed(() => {
      const reviews = this.allReviews().filter(r => r.recipeId === recipeId);
      if (reviews.length === 0) return 0;
      const sum = reviews.reduce((acc, r) => acc + r.rating, 0);
      return sum / reviews.length;
    });
  }

  getUserReviewsCount(customerId: string) {
    return computed(() => this.allReviews().filter(r => r.customerId === customerId).length);
  }

  canReview(recipeId: string | undefined): boolean {
    return !!recipeId && this.eligible().has(recipeId);
  }

  /** Load which items the signed-in customer has ordered (and so can review). */
  loadEligible(): void {
    this.http.get<{ recipeIds: string[] }>(`${this.apiUrl}/reviews/eligible`, { headers: this.headers }).subscribe({
      next: ({ recipeIds }) => this.eligible.set(new Set<string>(recipeIds)),
      error: () => this.eligible.set(new Set<string>())
    });
  }

  clearEligible(): void {
    this.eligible.set(new Set<string>());
  }

  /** Save a review (one per item; a second replaces the first). Errors reach the caller. */
  addReview(review: NewReview): Observable<Review> {
    return this.http.post<Review>(`${this.apiUrl}/reviews`, review, { headers: this.headers }).pipe(
      tap((saved: Review) => this.upsertLocal(saved))
    );
  }

  getReviewLink(orderId: string, token: string): Observable<ReviewLinkOrder> {
    return this.http.get<ReviewLinkOrder>(`${this.apiUrl}/review-link/${encodeURIComponent(orderId)}`, { headers: this.headers, params: { t: token } });
  }

  submitReviewLink(orderId: string, token: string, review: NewReview): Observable<Review> {
    return this.http.post<Review>(`${this.apiUrl}/review-link/${encodeURIComponent(orderId)}`, review, { headers: this.headers, params: { t: token } }).pipe(
      tap((saved: Review) => this.upsertLocal(saved))
    );
  }

  private upsertLocal(saved: Review): void {
    this.allReviews.update(prev => [...prev.filter(r => r.id !== saved.id), saved]);
    this.updateRecipeAverage(saved.recipeId);
  }

  deleteReview(reviewId: string) {
    return this.http.delete(`${this.apiUrl}/reviews/${reviewId}`, { headers: this.headers }).subscribe({
      next: () => {
        const review = this.allReviews().find(r => r.id === reviewId);
        this.allReviews.update(prev => prev.filter(r => r.id !== reviewId));
        // localStorage.setItem('bakery_reviews', JSON.stringify(this.allReviews()));
        if (review) {
          this.updateRecipeAverage(review.recipeId);
        }
      },
      error: (err) => console.error('Failed to delete review', err)
    });
  }

  replyToReview(reviewId: string, reply: string) {
    return this.http.patch<any>(`${this.apiUrl}/reviews/${reviewId}/reply`, { reply }, { headers: this.headers }).subscribe({
      next: (updated) => {
        this.allReviews.update(prev => prev.map(r =>
          r.id === reviewId ? { ...r, reply: updated.reply } : r
        ));
        // localStorage.setItem('bakery_reviews', JSON.stringify(this.allReviews()));
      },
      error: (err) => console.error('Failed to reply to review', err)
    });
  }

  updateReview(reviewId: string, rating: number, comment: string) {
    return this.http.patch<any>(`${this.apiUrl}/reviews/${reviewId}`, { rating, comment }, { headers: this.headers }).subscribe({
      next: (updated) => {
        this.allReviews.update(prev => prev.map(r =>
          r.id === reviewId ? { ...r, rating: updated.rating, comment: updated.comment } : r
        ));
        // localStorage.setItem('bakery_reviews', JSON.stringify(this.allReviews()));
        const review = this.allReviews().find(r => r.id === reviewId);
        if (review) {
          this.updateRecipeAverage(review.recipeId);
        }
      },
      error: (err) => console.error('Failed to update review', err)
    });
  }

  private updateRecipeAverage(recipeId: string) {
    // Use RecipeService's savedRecipes signal as the source of truth and update via its API
    const recipes = this.recipeService.savedRecipes();
    const index = recipes.findIndex(r => r.id === recipeId);
    if (index !== -1) {
      const reviews = this.allReviews().filter(r => r.recipeId === recipeId);
      const sum = reviews.reduce((acc, r) => acc + r.rating, 0);
      const updated = { ...recipes[index], averageRating: reviews.length > 0 ? sum / reviews.length : 0, ratings: reviews } as Recipe;
      this.recipeService.updateLocal(updated as any);
      // persist via RecipeService
      this.recipeService.persistToLocalCache();
    }
  }
}
