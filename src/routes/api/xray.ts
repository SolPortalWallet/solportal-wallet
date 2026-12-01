import { createFileRoute } from "@tanstack/react-router";
import { isSolanaAddress } from "@/lib/vela/address";
import { loadXray } from "@/lib/vela/xray.server";
import { summaryFromReport } from "@/lib/vela/xray-share";
import { signedShareParams } from "@/lib/vela/xray-share.server";

export const XRAY_RATE_LIMIT = 12;
export const XRAY_RATE_WINDOW_MS = 60_000;

// Fixed-window per-IP limiter, like /api/rpc and /api/client-error. Per serverless instance, best effort.
const hits = new Map<string, { n: number; t: number }>();

function overLimit(ip: string, now: number): boolean {
  if (hits.size > 10_000) {
    for (const [k, v] of hits) if (now - v.t >= XRAY_RATE_WINDOW_MS) hits.delete(k);
  }
  const hit = hits.get(ip);
  if (hit && now - hit.t < XRAY_RATE_WINDOW_MS) return ++hit.n > XRAY_RATE_LIMIT;
  hits.set(ip, { n: 1, t: now });
  return false;
}

function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown";
}

export const Route = createFileRoute("/api/xray")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
        if (!address) return Response.json({ error: "address is required" }, { status: 400 });
        if (!isSolanaAddress(address)) return Response.json({ error: "That isn't a valid Solana address." }, { status: 400 });
        if (overLimit(clientIp(request), Date.now())) {
          return Response.json({ error: "Too many scans. Wait a minute and try again." }, { status: 429 });
        }
        try {
          const report = await loadXray(address);
          // Signed summary for the share link's preview card. Null when no signing key is configured.
          const share = signedShareParams(summaryFromReport(report));
          return Response.json({ ...report, share }, { headers: { "cache-control": "public, max-age=60, s-maxage=300" } });
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message === "HELIUS_UNAVAILABLE") {
            return Response.json({ error: "Live wallet data is unavailable right now." }, { status: 503 });
          }
          return Response.json({ error: "Couldn't scan that wallet. Try again in a moment." }, { status: 502 });
        }
      },
    },
  },
});
