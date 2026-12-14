import { Component, ChangeDetectionStrategy, computed, effect, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TenantService } from '../../services/tenant.service';
import { RecipeService } from '../../services/recipe.service';
import { ModalService } from '../../services/modal.service';
import { CalculatedRecipe } from '../../logic/bakers-math';
import { findStarterProduct } from '../../logic/starter-product';

@Component({
  selector: 'app-starter-guide',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './starter-guide.html',
  styleUrls: ['./starter-guide.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StarterGuideComponent {
  protected readonly tenantService = inject(TenantService);
  private readonly recipeService = inject(RecipeService);
  private readonly modalService = inject(ModalService);

  readonly starterAge = 32;
  readonly starterName = 'Bernadette';
  readonly starterNickname = 'Bernie';

  /** The jar of Bernie for sale, once the menu has loaded. */
  readonly starterProduct = computed<CalculatedRecipe | null>(() => findStarterProduct(this.recipeService.savedRecipes()));

  constructor() {
    // Landing here directly (not via the menu) means recipes haven't loaded yet.
    effect(() => {
      if (this.tenantService.tenant() && this.recipeService.savedRecipes().length === 0) {
        this.recipeService.loadRecipes();
      }
    });
  }

  addStarterToBag(): void {
    const product = this.starterProduct();
    if (product) this.modalService.showCustomization(product);
  }
}
