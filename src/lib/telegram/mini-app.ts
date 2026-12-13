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
 * Verified-launch gate (audit 2026-12-11 B-M1, tightened after the re-audit).
 * openedInTelegram() above is only a UI hint: anyone can put
 * tgWebAppPlatform= in a link hash, and it latches for the tab. That is fine
 * for which screens show (unlock, approvals and signer caps still apply,
 * amounts are shown), and changing the whole UI to async verified detection
 * would risk the working iOS flow blind. The one security-relevant surface a
 * spoofed hash used to unlock was TON Connect, so that host now mounts ONLY
 * on a launch whose signed initData the server verified, and the Connect
 * request it handles comes only from the start_param inside that signed
 * data (ton-connect.ts). The unsigned tgWebAppStartParam GET/hash copies are
 * never read for signing: a replayed genuine launch can at most replay its
 * own request, never be paired with a different one.
 *
 * Telegram delivers tgWebAppData in the launch hash for Mini App opens, and
 * a direct link's non-empty startapp in the signed start_param field as well
 * as the unsigned GET parameter (core.telegram.org/bots/webapps). The server
 * also cuts the accepted initData age to an hour for this route.
 * - "verified": server HMAC ok, fresh. Connect may mount, bound as above.
 * - "invalid": the input itself was refused — oversized here or at the
 *   server (413), bad JSON (400), bad/stale signature (401), any other 4xx
 *   except rate limiting. Attacker-controlled errors are never an outage:
 *   the re-audit found a crafted tgWebAppData whose JSON escaping pushed
 *   the body over the server cap, and 413 used to read as "unavailable" and
 *   mount Connect. Now it blocks, and the session latch is cleared.
 * - "absent": no signed data in this load (platform-only spoof, or a latched
 *   reload that lost the hash). Connect does not mount; reopening from
 *   Telegram carries a fresh hash. The wallet UI itself is unchanged.
 * - "unavailable": network error, timeout, 429, 5xx or a malformed success
 *   body. Connect does NOT mount either — a signing surface fails closed.
 *   The wallet stays fully usable; only Connect waits for a reopen once
 *   the auth route answers. Residuals, plainly: initData is still
 *   replayable inside its hour (bound to its own request, unlock and
 *   approval still required), and Telegram UI/mainnet mode remains a
 *   spoofable UI hint, not a security boundary.
 */
export type TelegramLaunch = "verified" | "invalid" | "absent" | "unavailable";
export type TelegramLaunchResult = {
  state: TelegramLaunch;
  user: { id: number; first_name: string | null; username: string | null } | null;
  /** Signed start_param, set only when state is "verified". */
  startParam: string | null;
};

/** Signed initData from a launch hash, or null. Pure. Size is judged by the gate. */
export function telegramInitDataFromHash(hash: string): string | null {
  try {
    return new URLSearchParams(hash.replace(/^#/, "")).get("tgWebAppData") || null;
  } catch {
    return null;
  }
}

/** Pure rule: may the Telegram-only signing surface (TON Connect) mount? Verified only. */
export function telegramSigningAllowed(state: TelegramLaunch): boolean {
  return state === "verified";
}

/** One verification round trip. Pure given fetch, so tests pin the split above. */
export async function verifyTelegramLaunch(
  initData: string | null,
  f: typeof fetch = fetch,
): Promise<TelegramLaunchResult> {
  if (!initData) return { state: "absent", user: null, startParam: null };
  // The server refuses over 4,096 too; judging it here means an oversized
  // crafted hash is invalid without a round trip it could turn into a 413.
  if (initData.length > 4096) return { state: "invalid", user: null, startParam: null };
  try {
    const res = await f("/api/telegram-auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ initData }),
      signal: AbortSignal.timeout(5_000),
    });
    // 4xx (except 429) is this input being refused, never an outage.
    if (res.status >= 400 && res.status < 500 && res.status !== 429)
      return { state: "invalid", user: null, startParam: null };
    if (!res.ok) return { state: "unavailable", user: null, startParam: null };
    const body = (await res.json().catch(() => null)) as {
      ok?: boolean; user?: TelegramLaunchResult["user"]; startParam?: unknown;
    } | null;
    if (!body?.ok || !body.user || typeof body.user.id !== "number" ||
        !(body.startParam === null || (typeof body.startParam === "string" && body.startParam.length <= 4096)))
      return { state: "unavailable", user: null, startParam: null };
    return { state: "verified", user: body.user, startParam: body.startParam };
  } catch {
    return { state: "unavailable", user: null, startParam: null };
  }
}

/** This load's signed initData for a server route that re-verifies it itself
 * (never trusted client-side): SDK copy when loaded, else the launch hash. */
export function telegramLaunchInitData(): string | null {
  if (typeof window === "undefined") return null;
  return telegramWebApp()?.initData || telegramInitDataFromHash(window.location.hash);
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
