// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "Report a problem": a report the USER copies and reviews. Nothing here sends, stores or
 * reads storage. Every field is an enum or a strict allowlist shape — raw error messages,
 * stacks, addresses, amounts, query strings and Telegram data have no way in, because the
 * recorder and the formatter never accept free text.
 *
 * There is no central API helper in this app (screens fetch their own routes), so the only
 * honest error hook is the existing uncaught-error reporter (crash-report.ts). Handled API
 * failures are therefore NOT captured; the report says "none captured" rather than guessing.
 */

export type SafeErrorCategory = "uncaught-error" | "unhandled-rejection";
export type SafeError = { category: SafeErrorCategory; service: "app"; route: string; at: string };

const CATEGORIES: ReadonlySet<string> = new Set(["uncaught-error", "unhandled-rejection"]);

/** Real routes only. Anything else (an address in a path, a typo, a future page) is "other". */
const ROUTES: ReadonlySet<string> = new Set([
  "/", "/burn", "/claim", "/jetton-check", "/partner", "/partner/link", "/survival-radar",
  "/token-check", "/ton-connect-demo", "/ton-nfts", "/ton-xray", "/wrapped", "/xray",
]);

export function safeRoute(pathname: unknown): string {
  if (typeof pathname !== "string") return "other";
  const path = pathname.split(/[?#]/)[0] ?? "";
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  return ROUTES.has(trimmed) ? trimmed : "other";
}

let lastError: SafeError | null = null;

/** In-memory only, one entry. Unknown categories are dropped, never echoed. */
export function recordSafeError(category: unknown, pathname: unknown, now = new Date()): void {
  if (typeof category !== "string" || !CATEGORIES.has(category)) return;
  lastError = { category: category as SafeErrorCategory, service: "app", route: safeRoute(pathname), at: now.toISOString() };
}

export function lastSafeError(): SafeError | null {
  return lastError;
}

/** Test seam only. */
export function clearSafeError(): void {
  lastError = null;
}

export function safeVersion(version: unknown): string {
  return typeof version === "string" && /^\d+\.\d+\.\d+( beta)?$/.test(version) ? version : "unknown";
}

/** Vite build identity shapes only: commit SHA (shortened), Vercel deployment, local build, dev. */
export function safeBuild(build: unknown): string {
  if (typeof build !== "string") return "unknown";
  if (/^[0-9a-f]{40}$/.test(build)) return build.slice(0, 12);
  if (build === "dev" || /^build-[a-z0-9]{1,16}$/.test(build) || /^dpl_[A-Za-z0-9]{1,32}$/.test(build)) return build;
  return "unknown";
}

/** Coarse enums from the user agent; the agent string itself never leaves this function. */
export function coarseDevice(userAgent: unknown): { device: string; browser: string } {
  const ua = typeof userAgent === "string" ? userAgent : "";
  const device = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Macintosh|Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "unknown";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|Chromium\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "unknown";
  return { device, browser };
}

export type ReportInput = {
  version: unknown;
  build: unknown;
  surface: unknown;
  userAgent: unknown;
  pathname: unknown;
  online: unknown;
  now?: Date;
  error?: SafeError | null;
};

export function formatProblemReport(input: ReportInput): string {
  const { device, browser } = coarseDevice(input.userAgent);
  const surface = input.surface === "telegram" ? "Telegram" : input.surface === "web" ? "Web" : "unknown";
  const error = input.error === undefined ? lastError : input.error;
  // Re-validate even our own record: a caller handing in a forged object gets enums, not text.
  const category = error?.category, service = error?.service, route = error?.route, at = error?.at;
  const safe =
    typeof category === "string" && CATEGORIES.has(category) && service === "app" && typeof at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at)
      ? `${category} · app · ${safeRoute(route)} · ${at}`
      : "none captured";
  return [
    "SolPortal problem report",
    `Version: ${safeVersion(input.version)} · build ${safeBuild(input.build)}`,
    `Time: ${(input.now ?? new Date()).toISOString()}`,
    `Surface: ${surface} · ${device} · ${browser}`,
    `Screen: More (${safeRoute(input.pathname)})`,
    `Online: ${input.online === true ? "yes" : input.online === false ? "no" : "unknown"}`,
    `Last uncaught app error (this page load): ${safe}`,
    "No keys, balances or addresses are in this report.",
  ].join("\n");
}
