// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, rateLimitIp } from "@/lib/rate-store";
import { isSolanaAddress } from "@/lib/vela/address";
import { loadMainnetActivity } from "@/lib/vela/mainnet-activity.server";

const NO_STORE = { "cache-control": "no-store" };
export const MAINNET_ACTIVITY_WINDOW_MS = 60_000;
export const MAINNET_ACTIVITY_LIMIT_PER_IP = 20;

/** GET /api/mainnet-activity?address=... -> recent mainnet transactions of a public address (read-only). */
export async function handleMainnetActivity(request: Request): Promise<Response> {
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!address) return Response.json({ error: "address is required" }, { status: 400, headers: NO_STORE });
  if (!isSolanaAddress(address)) return Response.json({ error: "invalid Solana address" }, { status: 400, headers: NO_STORE });
  const ip = rateLimitIp(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local");
  const limited = await getRateStore().consume(Date.now(), [
    { key: `activity:${ip}`, limit: MAINNET_ACTIVITY_LIMIT_PER_IP, windowMs: MAINNET_ACTIVITY_WINDOW_MS, n: 1, algorithm: "sliding" },
  ]);
  if (!limited.ok) return Response.json({ error: "Too many requests. Wait a minute." }, { status: 429, headers: NO_STORE });
  try {
    return Response.json(await loadMainnetActivity(address), { headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "HELIUS_UNAVAILABLE") {
      return Response.json({ error: "Live activity is unavailable right now. Try again later." }, { status: 503, headers: NO_STORE });
    }
    return Response.json({ error: "Couldn't load activity from the network. Try again in a moment." }, { status: 502, headers: NO_STORE });
  }
}

export const Route = createFileRoute("/api/mainnet-activity")({
  server: {
    handlers: {
      GET: async ({ request }) => handleMainnetActivity(request),
    },
  },
});
