// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Mini App bootstrap. Runs only when the page was opened by Telegram (launch params in
 * the URL hash), so normal visitors never load Telegram's script. The SDK is self-hosted at
 * /telegram-web-app.js so the strict script-src 'self' CSP stays as is.
 */
type TgWebApp = {
  initData: string;
  ready(): void;
  expand(): void;
  colorScheme?: "light" | "dark";
  BackButton?: { show(): void; hide(): void; onClick(cb: () => void): void };
};

const FLAG = "solportal:tg";

export function openedInTelegram(): boolean {
  try {
    if (/tgWebAppData=|tgWebAppPlatform=/.test(window.location.hash)) {
      sessionStorage.setItem(FLAG, "1");
      return true;
    }
    return sessionStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}

export function telegramWebApp(): TgWebApp | null {
  return ((window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp) ?? null;
}

let started = false;

/** Load the SDK, tell Telegram we're ready, go full height, and verify the login server-side. */
export function startTelegramMiniApp(onVerified?: (user: { id: number; first_name: string | null; username: string | null }) => void): void {
  if (started || typeof window === "undefined" || !openedInTelegram()) return;
  started = true;
  const s = document.createElement("script");
  s.src = "/telegram-web-app.js";
  s.async = true;
  s.onload = async () => {
    const tg = telegramWebApp();
    if (!tg) return;
    tg.ready();
    tg.expand();
    if (!tg.initData) return;
    try {
      const res = await fetch("/api/telegram-auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ initData: tg.initData }),
      });
      const body = (await res.json()) as { ok?: boolean; user?: { id: number; first_name: string | null; username: string | null } };
      if (body.ok && body.user) onVerified?.(body.user);
    } catch {
      /* stay usable as a normal web wallet */
    }
  };
  document.head.appendChild(s);
}
