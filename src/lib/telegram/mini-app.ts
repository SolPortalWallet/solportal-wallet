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

/**
 * Verified-launch gate (audit 2026-12-11 B-M1). openedInTelegram() above is
 * only a UI hint: anyone can put tgWebAppPlatform= in a link hash, and it
 * latches for the tab. That is fine for which screens show (unlock, approvals
 * and signer caps still apply, amounts are shown), and changing the whole UI
 * to async verified detection would risk the working iOS flow blind. The one
 * security-relevant surface a spoofed hash used to unlock was TON Connect
 * (a web entry point to connect/signing sheets the design says should not
 * exist), so that host now mounts only on a launch whose signed initData the
 * server verified.
 *
 * Evidence for requiring it: Telegram delivers tgWebAppData in the launch
 * hash for Mini App opens, including the direct-link start_param inside the
 * signed data (core.telegram.org/bots/webapps; see ton-connect.ts, which
 * already relies on that on the phone), and the bot token is in the app
 * server env. What is NOT proven is that verification succeeds on every real
 * phone, so the failure split matters:
 * - "verified": server HMAC ok. Connect may mount.
 * - "invalid": server definitively refused the signature (401). A crafted
 *   link lands here. Connect never mounts and the session latch is cleared,
 *   so a reload is the plain web wallet again.
 * - "absent": no signed data in this load (platform-only spoof, or a latched
 *   reload that lost the hash). Connect does not mount; reopening from
 *   Telegram carries a fresh hash. The wallet UI itself is unchanged.
 * - "unavailable": network error, timeout, 429 or server not configured.
 *   Connect may mount, so an auth-route outage cannot brick the real Mini
 *   App. Residual, stated plainly: an attacker who can also make the victim's
 *   verification request fail gets the old behaviour; a plain crafted link
 *   cannot. initData is replayable for its 24h window (audit B-L8), so this
 *   proves "Telegram signed a launch for this bot", not a session.
 */
export type TelegramLaunch = "verified" | "invalid" | "absent" | "unavailable";
export type TelegramLaunchResult = { state: TelegramLaunch; user: { id: number; first_name: string | null; username: string | null } | null };

/** Signed initData from a launch hash, or null. Pure. */
export function telegramInitDataFromHash(hash: string): string | null {
  try {
    const data = new URLSearchParams(hash.replace(/^#/, "")).get("tgWebAppData");
    return data && data.length <= 4096 ? data : null;
  } catch {
    return null;
  }
}

/** Pure rule: may the Telegram-only signing surface (TON Connect) mount? */
export function telegramSigningAllowed(state: TelegramLaunch): boolean {
  return state === "verified" || state === "unavailable";
}

/** One verification round trip. Pure given fetch, so tests pin the split above. */
export async function verifyTelegramLaunch(
  initData: string | null,
  f: typeof fetch = fetch,
): Promise<TelegramLaunchResult> {
  if (!initData) return { state: "absent", user: null };
  try {
    const res = await f("/api/telegram-auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ initData }),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 401) return { state: "invalid", user: null };
    if (!res.ok) return { state: "unavailable", user: null };
    const body = (await res.json().catch(() => null)) as { ok?: boolean; user?: TelegramLaunchResult["user"] } | null;
    return body?.ok && body.user ? { state: "verified", user: body.user } : { state: "unavailable", user: null };
  } catch {
    return { state: "unavailable", user: null };
  }
}

let launchPromise: Promise<TelegramLaunchResult> | null = null;

/** This page load's verification, asked once and shared by bootstrap and the Connect gate. */
export function telegramLaunch(): Promise<TelegramLaunchResult> {
  launchPromise ??= verifyTelegramLaunch(
    typeof window === "undefined" ? null : telegramInitDataFromHash(window.location.hash),
  ).then((result) => {
    if (result.state === "invalid") {
      try { sessionStorage.removeItem(FLAG); } catch { /* private mode */ }
    }
    return result;
  });
  return launchPromise;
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
    // Same single verification the TON Connect gate reads (hash initData is
    // the SDK's initData); a failure stays usable as a normal web wallet.
    const result = await telegramLaunch().catch(() => null);
    if (result?.state === "verified" && result.user) onVerified?.(result.user);
  };
  document.head.appendChild(s);
}
