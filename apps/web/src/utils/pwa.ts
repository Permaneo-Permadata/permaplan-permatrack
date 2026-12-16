/**
 * PWA helpers for PermaPlan · PermaTrack (Service Worker, theme-color, standalone & iOS detection).
 */

const THEME_COLOR_DARK = '#051235';
const THEME_COLOR_LIGHT = '#FFFFFF';

export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  const { protocol, hostname } = window.location;
  const isLocalhost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  const isHttps = protocol === 'https:';

  // Service Workers require HTTPS or localhost; skip silently in unsupported dev setups
  if (!isHttps && !isLocalhost) {
    return;
  }
  if (!import.meta.env.PROD && !isHttps && !isLocalhost) {
    return;
  }

  const register = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch(() => {
        // Silent fail so dev/restricted environments never break
      });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}

export function syncThemeColor(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') {
    return;
  }

  const color = theme === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT;
  const meta =
    document.getElementById('meta-theme-color') ??
    document.querySelector('meta[name="theme-color"]');

  if (meta) {
    meta.setAttribute('content', color);
  }
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  const nav = window.navigator as Navigator & { standalone?: boolean };
  const matchesDisplayMode =
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches);

  return Boolean(matchesDisplayMode || nav.standalone);
}

export function isIosSafari(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }

  const ua = navigator.userAgent || '';
  const isIosDevice =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (!isIosDevice) {
    return false;
  }

  const isWebkit = /webkit/i.test(ua);
  const isOtherIosBrowser = /crios|fxios|opios|edgios|duckduckgo/i.test(ua);

  return isWebkit && !isOtherIosBrowser;
}
