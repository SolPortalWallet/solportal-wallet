// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { giveawayMainnetConfig } from "@/lib/vela/giveaway-mainnet.server";
import { renderGiveawayMainnetOg } from "@/lib/vela/giveaway-mainnet-og.server";

/**
 * GET /api/giveaway/og → one generic mainnet preview. The request is
 * never read for personalisation; flag-off 404.
 */
export async function handleGiveawayOg(hostname: string | null = null): Promise<Response> {
  if (!giveawayMainnetConfig(process.env, hostname)) {
    return Response.json(
      { error: "not-found" },
      { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } },
    );
  }
  return renderGiveawayMainnetOg();
}

export const Route = createFileRoute("/api/giveaway_/og")({
  server: {
    handlers: {
      GET: ({ request }) => {
        let hostname: string | null = null;
        try {
          hostname = new URL(request.url).hostname;
        } catch {
          hostname = null;
        }
        return handleGiveawayOg(hostname);
      },
    },
  },
});
