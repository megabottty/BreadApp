import { Routes } from '@angular/router';
import { authGuard, bakerGuard, guestGuard, storefrontAdminGuard } from './guards/auth.guard';

export const routes: Routes = [
  // The "under construction" page is retired; route kept for reference.
  // {
  //   path: 'under-construction',
  //   loadComponent: () => import('./components/under-construction/under-construction').then(m => m.UnderConstructionComponent)
  // },
  { path: '', redirectTo: 'front', pathMatch: 'full' },
  {
    path: 'login',
    loadComponent: () => import('./components/login/login').then(m => m.LoginComponent),
    canActivate: [guestGuard]
  },
  {
    path: 'register',
    loadComponent: () => import('./components/register/register').then(m => m.RegisterComponent),
    canActivate: [guestGuard]
  },
  {
    path: 'setup-wizard',
    loadComponent: () => import('./components/setup-wizard/setup-wizard').then(m => m.SetupWizardComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'about',
    loadComponent: () => import('./components/about/about').then(m => m.AboutComponent)
  },
  {
    path: 'starter-guide',
    loadComponent: () => import('./components/starter-guide/starter-guide').then(m => m.StarterGuideComponent)
  },
  {
    path: 'terms',
    loadComponent: () => import('./components/terms-of-service/terms-of-service').then(m => m.TermsOfServiceComponent)
  },
  {
    path: 'privacy',
    loadComponent: () => import('./components/privacy-policy/privacy-policy').then(m => m.PrivacyPolicyComponent)
  },
  {
    path: 'dashboard',
    loadComponent: () => import('./components/baker-dashboard/baker-dashboard').then(m => m.BakerDashboardComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'calculator',
    loadComponent: () => import('./components/recipe-calculator/recipe-calculator').then(m => m.RecipeCalculatorComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'calculator/:id',
    loadComponent: () => import('./components/recipe-calculator/recipe-calculator').then(m => m.RecipeCalculatorComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'manage-orders',
    loadComponent: () => import('./components/orders-manager/orders-manager').then(m => m.OrdersManagerComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'ledger',
    loadComponent: () => import('./components/bakery-ledger/bakery-ledger').then(m => m.BakeryLedgerComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'pos',
    loadComponent: () => import('./components/pos-terminal/pos-terminal').then(m => m.PosTerminalComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'prep-timeline',
    loadComponent: () => import('./components/prep-timeline/prep-timeline').then(m => m.PrepTimelineComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'ingredients',
    loadComponent: () => import('./components/ingredient-manager/ingredient-manager').then(m => m.IngredientManagerComponent),
    canActivate: [bakerGuard]
  },
  {
    path: 'front',
    loadComponent: () => import('./components/storefront/storefront').then(m => m.StorefrontComponent),
    canActivate: [storefrontAdminGuard],
    data: { preload: true }
  },
  {
    path: 'b/:slug',
    loadComponent: () => import('./components/storefront/storefront').then(m => m.StorefrontComponent),
    canActivate: [storefrontAdminGuard],
    data: { preload: true }
  },
  {
    path: 'cart',
    loadComponent: () => import('./components/cart/cart').then(m => m.CartComponent),
    canActivate: [storefrontAdminGuard],
    data: { preload: true }
  },
  {
    path: 'order-success/:orderId',
    loadComponent: () => import('./components/order-confirmation/order-confirmation').then(m => m.OrderConfirmationComponent),
    canActivate: [storefrontAdminGuard],
    data: { preload: true }
  },
  {
    path: 'review/:orderId',
    loadComponent: () => import('./components/review-order/review-order').then(m => m.ReviewOrderComponent)
  },
  {
    path: 'profile',
    loadComponent: () => import('./components/profile/profile').then(m => m.ProfileComponent),
    canActivate: [authGuard]
  },
  {
    path: 'subscriptions',
    loadComponent: () => import('./components/subscription-manager/subscription-manager').then(m => m.SubscriptionManagerComponent),
    canActivate: [authGuard]
  },
  {
    path: 'notifications',
    loadComponent: () => import('./components/notification-settings/notification-settings-page').then(m => m.NotificationSettingsPageComponent),
    canActivate: [authGuard]
  },
  {
    path: '**',
    redirectTo: 'front'
    // redirectTo: 'under-construction'
  }
];
