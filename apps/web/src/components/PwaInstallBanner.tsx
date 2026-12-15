import React, { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { isIosSafari, isStandalonePwa } from '../utils/pwa';

const DISMISS_STORAGE_KEY = 'permaplan_pwa_dismissed_v1';
const DISMISS_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MOBILE_BREAKPOINT_QUERY = '(max-width: 768px)';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

function readIsDismissed(): boolean {
  if (typeof window === 'undefined') {
    return true;
  }
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) {
      return false;
    }
    if (raw === '1' || raw === 'true') {
      return true;
    }
    const expiresAt = Number(raw);
    if (!Number.isNaN(expiresAt) && Date.now() < expiresAt) {
      return true;
    }
    window.localStorage.removeItem(DISMISS_STORAGE_KEY);
    return false;
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now() + DISMISS_TTL_MS));
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export const PwaInstallBanner: React.FC = () => {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(MOBILE_BREAKPOINT_QUERY).matches;
  });
  const [standalone, setStandalone] = useState<boolean>(() => isStandalonePwa());
  const [dismissed, setDismissed] = useState<boolean>(() => readIsDismissed());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installing, setInstalling] = useState<boolean>(false);
  const [iosSafari] = useState<boolean>(() => isIosSafari());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia(MOBILE_BREAKPOINT_QUERY);
    const handleMediaChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
    };
    setIsMobile(mediaQuery.matches);

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleMediaChange);
    } else {
      mediaQuery.addListener(handleMediaChange);
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      } else {
        mediaQuery.removeListener(handleMediaChange);
      }
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  if (!isMobile || standalone || dismissed) {
    return null;
  }

  const canPromptNative = deferredPrompt !== null;
  const showIosHint = !canPromptNative && iosSafari;

  if (!canPromptNative && !showIosHint) {
    return null;
  }

  const handleDismiss = () => {
    writeDismissed();
    setDismissed(true);
  };

  const handleInstall = async () => {
    if (!deferredPrompt || installing) {
      return;
    }
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === 'accepted') {
        setStandalone(true);
      } else {
        writeDismissed();
        setDismissed(true);
      }
    } catch {
      // Ignore user cancellation or browser prompt errors
    } finally {
      setInstalling(false);
    }
  };

  return (
    <aside
      className="pm-pwa-banner"
      role="region"
      aria-label="Instalar aplicativo PermaPlan"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '10px 12px',
        margin: '8px 12px',
        borderRadius: '12px',
        background: 'var(--surface, #FFFFFF)',
        color: 'var(--text, #051235)',
        border: '1px solid var(--border, #E2E7F1)',
        boxShadow: 'var(--shadow-md, 0 6px 18px rgba(5, 18, 53, 0.08))',
      }}
    >
      <img
        src="/brand/icon-192.png"
        alt="PermaPlan"
        width={36}
        height={36}
        style={{
          width: '36px',
          height: '36px',
          borderRadius: '9px',
          flexShrink: 0,
          objectFit: 'cover',
        }}
      />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: '13px',
            fontWeight: 700,
            lineHeight: 1.25,
            color: 'var(--text, #051235)',
          }}
        >
          PermaPlan App
        </div>
        {showIosHint ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '4px',
              marginTop: '2px',
              fontSize: '11.5px',
              lineHeight: 1.35,
              color: 'var(--muted, #526077)',
            }}
          >
            <Share size={12} style={{ flexShrink: 0, color: 'var(--pm-indigo-500, #6467C1)' }} />
            <span>Toque em Compartilhar -&gt; Adicionar à Tela de Início</span>
          </div>
        ) : (
          <div
            style={{
              marginTop: '2px',
              fontSize: '11.5px',
              lineHeight: 1.35,
              color: 'var(--muted, #526077)',
            }}
          >
            Acesso rápido em tela cheia no seu celular
          </div>
        )}
      </div>

      {canPromptNative && (
        <button
          type="button"
          onClick={handleInstall}
          disabled={installing}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            padding: '7px 11px',
            borderRadius: '9px',
            border: 'none',
            background: 'var(--pm-indigo-500, #6467C1)',
            color: '#FFFFFF',
            fontSize: '12px',
            fontWeight: 600,
            whiteSpace: 'nowrap',
            cursor: installing ? 'wait' : 'pointer',
            flexShrink: 0,
            opacity: installing ? 0.75 : 1,
          }}
        >
          <Download size={13} />
          <span>{installing ? 'Abrindo...' : 'Instalar App'}</span>
        </button>
      )}

      <button
        type="button"
        onClick={handleDismiss}
        aria-label="Dispensar aviso de instalação"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '28px',
          height: '28px',
          borderRadius: '8px',
          border: 'none',
          background: 'transparent',
          color: 'var(--muted, #526077)',
          cursor: 'pointer',
          flexShrink: 0,
          padding: 0,
        }}
      >
        <X size={15} />
      </button>
    </aside>
  );
};
