import { Component, EventEmitter, Input, Output, signal, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { CalculatedRecipe, Review } from '../../logic/bakers-math';
import { ReviewService } from '../../services/review.service';

@Component({
  selector: 'app-review-modal',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './review-modal.html',
  styleUrls: ['./review-modal.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReviewModalComponent {
  @Input({ required: true }) product!: CalculatedRecipe;
  @Output() close = new EventEmitter<void>();

  private reviewService = inject(ReviewService);

  rating = signal<number>(5);
  comment = signal<string>('');
  saving = signal<boolean>(false);
  error = signal<string | null>(null);

  setRating(val: number) {
    this.rating.set(val);
  }

  submitReview(): void {
    if (!this.product.id || this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    this.reviewService.addReview({ recipeId: this.product.id, rating: this.rating(), comment: this.comment() }).subscribe({
      next: (_saved: Review) => {
        this.saving.set(false);
        this.close.emit();
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.error.set((err.error && err.error.error) || 'We couldn\'t save your review. Please try again.');
      }
    });
  }
}
