import { Component, ChangeDetectionStrategy, computed, effect, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { RecipeService } from '../../services/recipe.service';
import { ModalService } from '../../services/modal.service';
import { TenantService } from '../../services/tenant.service';
import { CalculatedRecipe } from '../../logic/bakers-math';
import { findStarterProduct } from '../../logic/starter-product';

/** The baker's own photos, already in the recipe-images bucket. */
const PHOTO_BASE = 'https://vciwftypjimwpsgcwyan.supabase.co/storage/v1/object/public/recipe-images/c6469f56-4072-4325-814c-ebe740684dbe/';

interface AboutValue {
  icon: string;
  title: string;
  text: string;
}

interface AboutPhoto {
  /** Stored file name without extension; its -card-400/-card-800 variants exist. */
  file: string;
  alt: string;
}

/**
 * A real thing a real customer said, used with their permission, credited by
 * first name. Never invent these; the section stays hidden while empty.
 */
interface Testimonial {
  quote: string;
  name: string;
  /** Optional: what they had, e.g. "Country Loaf". */
  item?: string;
}

const TESTIMONIALS: readonly Testimonial[] = [];

interface AboutImage {
  src: string;
  srcset: string;
  alt: string;
}

@Component({
  selector: 'app-about',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './about.html',
  styleUrls: ['./about.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AboutComponent {
  readonly testimonials: readonly Testimonial[] = TESTIMONIALS;
  private readonly recipeService = inject(RecipeService);
  private readonly modalService = inject(ModalService);
  private readonly tenantService = inject(TenantService);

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

  cardSrc(photo: AboutPhoto): string {
    return `${PHOTO_BASE}${photo.file}-card-400.webp`;
  }

  cardSrcSet(photo: AboutPhoto): string {
    return `${PHOTO_BASE}${photo.file}-card-400.webp 400w, ${PHOTO_BASE}${photo.file}-card-800.webp 800w`;
  }

  readonly ownerName = 'Megan';
  readonly heroTitle = `Hi, I'm ${this.ownerName}`;
  readonly heroSubtitle = 'A home bakery in Salt Lake City';

  readonly bioTitle = 'How this started';
  readonly bioText = `I started baking in 2024 for the simplest reason: I love really good food, and I wanted to make food that was beautiful too, closer to art than to a chore. One loaf turned into a few, a few turned into neighbors asking when the next bake was, and now The Daily Dough runs right out of my own kitchen.`;

  readonly morningsText = `My favorite part of the week is the early morning. I wake up while the sky is still dark and the world hasn't stirred yet, turn the oven on, and start shaping. There's a calm in waiting for a slow rise, and a little bit of art in scoring each loaf by hand right before it goes in. By the time the sun is up, the house smells like bread.`;

  readonly starterText = `Every loaf here is raised by Bernadette, Bernie for short, my sourdough starter. She's 32 years old, older than this bakery by a few decades, and she gets fed and looked after every single day. She's what gives the bread its depth, its tang, and that open, custardy crumb. No commercial yeast, ever. Just flour, water, salt, time, and a very old friend in a jar. If you bake too, you can take a little of her home.`;

  readonly whyIDoIt = `Baking lets me give something back to the people around me. Meeting my patrons at pickup, hearing what you did with last week's loaf, watching a kid reach for the crust first: it fills my heart. I honestly think baking for the people you love should be its own love language, and I'm lucky that I get to speak it for a living.`;

  readonly values: readonly AboutValue[] = [
    { icon: '🏡', title: 'Made at home', text: 'Small batches from my own kitchen, never a factory line. If I wouldn\'t serve it at my table, it doesn\'t go in your bag.' },
    { icon: '⏳', title: 'Slow and patient', text: 'A 24-hour cold ferment and Bernie, my 32-year-old starter, do the work. Good bread can\'t be rushed, and I don\'t try.' },
    { icon: '🎨', title: 'Food as art', text: 'Every loaf is shaped and scored by hand. I want it to be as beautiful on your counter as it is delicious.' },
    { icon: '🤝', title: 'Community', text: 'Bread is meant to be shared. I love meeting the people who eat it, and this neighborhood is why I bake.' }
  ];

  readonly findMeText = `I bake from my home in Salt Lake City. Orders are picked up on Mondays and Tuesdays, and the exact address is in your order confirmation. Come say hi, ask me anything about sourdough, and tell me what you're baking too.`;

  /** Beside the bio: the baker under a red maple (cropped 4:5, metadata stripped). */
  readonly bioImage: AboutImage = {
    src: `${PHOTO_BASE}1797225275111-f4ff15958deb-400.webp`,
    srcset: `${PHOTO_BASE}1797225275111-f4ff15958deb-400.webp 400w, ${PHOTO_BASE}1797225275111-f4ff15958deb.webp 800w`,
    alt: `${this.ownerName} smiling under a red maple tree`
  };

  readonly photos: readonly AboutPhoto[] = [
    { file: '1790362629695-1c55b3dc5cba', alt: 'Wheat stalks scored by hand' },
    { file: '1790362635690-3fef9b505c10', alt: 'A pumpkin loaf for fall' },
    { file: '1790362629072-7d9887e69756', alt: 'A jack-o\'-lantern loaf for Halloween' },
    { file: '1797199454132-c4a995ac02bf', alt: 'Pull-apart dinner rolls' },
    { file: '1797200524697-5a956246d933', alt: 'Garden veggie focaccia' },
    { file: '1797200738262-45b026b0788f', alt: 'Jalapeño cheddar garlic, fresh from the oven' }
  ];
}
