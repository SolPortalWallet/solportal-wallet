// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { isSolanaAddress } from "@/lib/vela/address";
import { loadTokenLinks } from "@/lib/vela/social.server";
import type { TokenLinks } from "@/lib/vela/social";

export const TOKEN_LINKS_WINDOW_MS = 60_000;
export const TOKEN_LINKS_LIMIT_PER_IP = 30;
export const TOKEN_LINKS_LIMIT_GLOBAL = 240;

/**
 * Audit hardening (2026-12-12): this was the one public proxy with no rate limit.
 * A valid mint is cheap to invent, so per-IP and shared minute ceilings are charged
 * atomically through the shared store before DexScreener can be called. Normal use
 * is one request when a token sheet opens, with a six-hour server cache behind it.
 */
export async function handleTokenLinks(
  request: Request,
  now = Date.now(),
  load: (mint: string) => Promise<TokenLinks> = loadTokenLinks,
): Promise<Response> {
  const mint = new URL(request.url).searchParams.get("mint")?.trim() ?? "";
  if (!isSolanaAddress(mint)) return Response.json({ error: "invalid mint" }, { status: 400 });
  const ip = clientIp(request);
  const limited = await getRateStore().consume(now, [
    { key: `token-links:${ip}`, limit: TOKEN_LINKS_LIMIT_PER_IP, windowMs: TOKEN_LINKS_WINDOW_MS, n: 1, algorithm: "sliding" },
    { key: "token-links:global", limit: TOKEN_LINKS_LIMIT_GLOBAL, windowMs: TOKEN_LINKS_WINDOW_MS, n: 1, algorithm: "sliding" },
  ]);
  if (!limited.ok) {
    return Response.json(
      { error: "Too many requests. Wait a minute." },
      { status: 429, headers: { "cache-control": "no-store", "retry-after": "60" } },
    );
  }
  return Response.json(await load(mint));
}

export const Route = createFileRoute("/api/token-links")({
  server: {
    handlers: {
      GET: async ({ request }) => handleTokenLinks(request),
    },
  },
});
