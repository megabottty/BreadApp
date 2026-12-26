import { Injectable, signal, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { logger } from '../utils/logger';

@Injectable({
  providedIn: 'root'
})
export class PwaService {
  private platformId = inject(PLATFORM_ID);

  showInstallPrompt = signal(false);
  deferredPrompt: any = null;
  isIos = signal(false);
  isInStandaloneMode = signal(false);

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.initPwa();
    }
  }

  private initPwa() {
    // Detect iOS
    const ua = window.navigator.userAgent;
    this.isIos.set(/iPad|iPhone|iPod/.test(ua) && !(window as any).MSStream);

    // Detect if already in standalone mode
    this.isInStandaloneMode.set(
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true
    );

    // Old installs had a caching service worker: unregister any worker that
    // isn't carrying the baker's phone-notification subscription. /sw.js now
    // caches nothing; PushNotificationService registers it when push is on.
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(registrations => {
        for (const registration of registrations) {
          registration.pushManager.getSubscription().then(subscription => {
            if (subscription) return;
            registration.unregister();
            logger.info('[PWA] Service Worker unregistered');
          }).catch(() => registration.unregister());
        }
      });
    }

    // Capture the beforeinstallprompt event (Chrome/Android)
    window.addEventListener('beforeinstallprompt', (e) => {
      logger.info('[PWA] beforeinstallprompt event fired');
      e.preventDefault();
      this.deferredPrompt = e;

      // Don't show immediately, maybe wait a few seconds or show based on logic
      setTimeout(() => {
        if (!this.isInStandaloneMode()) {
           this.showInstallPrompt.set(true);
        }
      }, 5000);
    });

    // For iOS, we can't capture an event, so we show it after some time
    // But only if they haven't seen it in this session
    const hasSeenPrompt = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('pwa_prompt_shown') : null;
    if (this.isIos() && !this.isInStandaloneMode() && !hasSeenPrompt) {
      setTimeout(() => {
        this.showInstallPrompt.set(true);
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('pwa_prompt_shown', 'true');
        }
      }, 3000); // Reduced to 3 seconds for better discoverability
    }
  }

  installApp() {
    if (this.deferredPrompt) {
      this.deferredPrompt.prompt();
      this.deferredPrompt.userChoice.then((choiceResult: any) => {
        if (choiceResult.outcome === 'accepted') {
          logger.info('[PWA] User accepted the install prompt');
        } else {
          logger.info('[PWA] User dismissed the install prompt');
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('pwa_prompt_shown', 'true');
          }
        }
        this.deferredPrompt = null;
        this.showInstallPrompt.set(false);
      });
    }
  }

  closePrompt() {
    this.showInstallPrompt.set(false);
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('pwa_prompt_shown', 'true');
    }
  }
}
