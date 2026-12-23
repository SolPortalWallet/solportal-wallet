// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Shared Turnstile widget for Giveaway Links mainnet seal/entry/claim.
 * Action-bound tokens; the server verifies action + hostname. Renders
 * nothing when no site key is configured (feature disabled upstream).
 */
import { useEffect, useRef } from "react";

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove?: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function GiveawayTurnstile({
  siteKey,
  action,
  resetSignal,
  onToken,
}: {
  siteKey: string | null;
  action: string;
  resetSignal: number;
  onToken: (token: string | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<string | null>(null);
  const tokenRef = useRef(onToken);
  tokenRef.current = onToken;

  useEffect(() => {
    if (!siteKey || !hostRef.current) return;
    let cancelled = false;
    const render = () => {
      if (cancelled || !hostRef.current || !window.turnstile || widgetRef.current) return;
      widgetRef.current = window.turnstile.render(hostRef.current, {
        sitekey: siteKey,
        action,
        callback: (value) => tokenRef.current(value),
        "expired-callback": () => tokenRef.current(null),
        "error-callback": () => tokenRef.current(null),
      });
    };
    if (window.turnstile) {
      render();
    } else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = render;
      script.onerror = () => tokenRef.current(null);
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      if (widgetRef.current) window.turnstile?.remove?.(widgetRef.current);
      widgetRef.current = null;
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetSignal > 0 && widgetRef.current) {
      window.turnstile?.reset(widgetRef.current);
      tokenRef.current(null);
    }
  }, [resetSignal]);

  if (!siteKey) return null;
  return <div ref={hostRef} style={{ minHeight: 65, marginBottom: 14 }} aria-label="Anti-bot check" />;
}
