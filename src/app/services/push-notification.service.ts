import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { TenantService } from './tenant.service';

/** Where this device stands with phone notifications. */
export type PushState = 'unsupported' | 'needs-install' | 'blocked' | 'off' | 'on';

export interface PushTestResult {
  sent: number;
  removed: number;
  skipped?: string;
}

interface PublicKeyResponse {
  publicKey: string;
}

/**
 * The baker's phone notifications (Web Push). Registers /sw.js, asks the
 * browser for permission, and hands the subscription to the server
 * (server/utils/push.cjs), which pushes on every new order.
 */
@Injectable({ providedIn: 'root' })
export class PushNotificationService {
  private readonly http = inject(HttpClient);
  private readonly tenantService = inject(TenantService);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly url = `${environment.apiUrl}/orders/baker-notifications/push`;

  readonly state = signal<PushState>('off');
  readonly isBusy = signal<boolean>(false);

  private get headers(): HttpHeaders {
    const slug = this.tenantService.tenant()?.slug || 'thedailydough';
    return new HttpHeaders().set('x-tenant-slug', slug);
  }

  /** Works out the current state without prompting the user. */
  async refresh(): Promise<PushState> {
    const state = await this.detect();
    this.state.set(state);
    return state;
  }

  /** Asks permission (must run from a tap), subscribes, and saves this device. */
  async enable(): Promise<PushState> {
    if (!this.isBrowser || !this.isSupported()) return this.refresh();
    this.isBusy.set(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return this.refresh();
      const { publicKey } = await firstValueFrom(
        this.http.get<PublicKeyResponse>(`${this.url}/public-key`, { headers: this.headers })
      );
      const registration = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription = existing ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
      await firstValueFrom(this.http.post(`${this.url}/subscribe`, subscription.toJSON(), { headers: this.headers }));
      return this.refresh();
    } finally {
      this.isBusy.set(false);
    }
  }

  /** Stops notifications on this device only. */
  async disable(): Promise<PushState> {
    if (!this.isBrowser || !this.isSupported()) return this.refresh();
    this.isBusy.set(true);
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await firstValueFrom(this.http.delete(`${this.url}/subscribe`, {
          headers: this.headers,
          body: { endpoint: subscription.endpoint }
        }));
        await subscription.unsubscribe();
      }
      return this.refresh();
    } finally {
      this.isBusy.set(false);
    }
  }

  sendTest(): Promise<PushTestResult> {
    return firstValueFrom(this.http.post<PushTestResult>(`${this.url}/test`, {}, { headers: this.headers }));
  }

  private isSupported(): boolean {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  private isIos(): boolean {
    return /iPad|iPhone|iPod/.test(navigator.userAgent);
  }

  private isStandalone(): boolean {
    const nav = navigator as Navigator & { standalone?: boolean };
    return window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
  }

  private async detect(): Promise<PushState> {
    if (!this.isBrowser) return 'unsupported';
    // iPhone Safari only offers push to sites added to the Home Screen.
    if (this.isIos() && !this.isStandalone()) return 'needs-install';
    if (!this.isSupported()) return 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    return subscription && Notification.permission === 'granted' ? 'on' : 'off';
  }
}

/** VAPID public key (base64url) → the bytes PushManager.subscribe wants. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
