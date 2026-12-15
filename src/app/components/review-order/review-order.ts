import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, ParamMap, RouterLink } from '@angular/router';
import { Review } from '../../logic/bakers-math';
import { ReviewLinkItem, ReviewLinkOrder, ReviewService } from '../../services/review.service';

/** One item's form on the page. */
interface ItemDraft {
  rating: number;
  comment: string;
  saving: boolean;
  saved: boolean;
  error: string | null;
}

/**
 * The page a "how was it?" text or email links to: review each item in the
 * order, no account needed (the link's token stands in for one).
 */
@Component({
  selector: 'app-review-order',
  standalone: true,
  imports: [RouterLink],
  templateUrl: './review-order.html',
  styleUrls: ['./review-order.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReviewOrderComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private reviewService = inject(ReviewService);
  private destroyRef = inject(DestroyRef);

  readonly stars: readonly number[] = [1, 2, 3, 4, 5];
  order = signal<ReviewLinkOrder | null>(null);
  drafts = signal<Record<string, ItemDraft>>({});
  loading = signal<boolean>(true);
  loadError = signal<string | null>(null);

  private orderId = '';
  private token = '';

  ngOnInit(): void {
    this.orderId = this.route.snapshot.paramMap.get('orderId') || '';
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params: ParamMap) => {
      this.token = params.get('t') || '';
      this.load();
    });
  }

  draft(recipeId: string): ItemDraft {
    return this.drafts()[recipeId] ?? { rating: 5, comment: '', saving: false, saved: false, error: null };
  }

  setRating(recipeId: string, rating: number): void {
    this.patch(recipeId, { rating, saved: false });
  }

  setComment(recipeId: string, comment: string): void {
    this.patch(recipeId, { comment, saved: false });
  }

  submit(item: ReviewLinkItem): void {
    const current = this.draft(item.recipeId);
    if (current.saving || !current.comment.trim()) return;
    this.patch(item.recipeId, { saving: true, error: null });
    this.reviewService.submitReviewLink(this.orderId, this.token, { recipeId: item.recipeId, rating: current.rating, comment: current.comment }).subscribe({
      next: (_saved: Review) => this.patch(item.recipeId, { saving: false, saved: true }),
      error: (err: HttpErrorResponse) => this.patch(item.recipeId, {
        saving: false,
        error: (err.error && err.error.error) || 'We couldn\'t save that. Please try again.'
      })
    });
  }

  private load(): void {
    if (!this.orderId || !this.token) {
      this.loading.set(false);
      this.loadError.set('This review link is missing a piece. Please use the link from your message.');
      return;
    }
    this.reviewService.getReviewLink(this.orderId, this.token).subscribe({
      next: (order: ReviewLinkOrder) => {
        const drafts: Record<string, ItemDraft> = {};
        for (const item of order.items) {
          drafts[item.recipeId] = {
            rating: item.review?.rating ?? 5,
            comment: item.review?.comment ?? '',
            saving: false,
            saved: !!item.review,
            error: null
          };
        }
        this.drafts.set(drafts);
        this.order.set(order);
        this.loading.set(false);
      },
      error: (err: HttpErrorResponse) => {
        this.loading.set(false);
        this.loadError.set((err.error && err.error.error) || 'We couldn\'t load your order. Please try again later.');
      }
    });
  }

  private patch(recipeId: string, changes: Partial<ItemDraft>): void {
    this.drafts.update((all: Record<string, ItemDraft>) => ({ ...all, [recipeId]: { ...this.draft(recipeId), ...changes } }));
  }
}
