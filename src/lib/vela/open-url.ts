// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Allow only http(s) URLs before opening them in a real browser tab.
 * javascript:, data:, file:, and other schemes are rejected, and so are URLs with a username
 * or password: "https://jup.ag@evil.example" really goes to evil.example, and a typed or
 * upstream link should never carry credentials into the in-app browser, Safari or frame-check.
 * Plain http stays parseable here (a News link can still open in the user's own browser);
 * the wallet browser gate and bridge are HTTPS-only (browser-gate.ts, domain-risk.ts).
 */
export function safeHttpUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const candidate =
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname) return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function openSafeHttpUrl(input: string): boolean {
  const url = safeHttpUrl(input);
  if (!url || typeof window === "undefined" || typeof window.open !== "function") return false;
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}
