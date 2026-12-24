// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { getGiveawayOgCard, giveawayMainnetConfig, type GiveawayMainnetDeps } from "@/lib/vela/giveaway-mainnet.server";
import { renderGiveawayMainnetOg } from "@/lib/vela/giveaway-mainnet-og.server";

/**
 * GET /api/giveaway/og?v=4&id=<public drop id> → banner 1 share card
 * rendered from that envelope's public prize + sealed rules version
 * (server-side lookup; no prize/version param is ever trusted).
 * Missing/unknown id → neutral generic card. Flag-off 404.
 */
export async function handleGiveawayOg(
  hostname: string | null = null,
  id: string | null = null,
  deps: GiveawayMainnetDeps = {},
): Promise<Response> {
  if (!giveawayMainnetConfig(deps.env ?? process.env, hostname)) {
    return Response.json(
      { error: "not-found" },
      { status: 404, headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } },
    );
  }
  const card = id ? await getGiveawayOgCard(id, deps, hostname) : null;
  return renderGiveawayMainnetOg(card, { perDrop: Boolean(id) });
}

export const Route = createFileRoute("/api/giveaway_/og")({
  server: {
    handlers: {
      GET: ({ request }) => {
        let hostname: string | null = null;
        let id: string | null = null;
        try {
          const url = new URL(request.url);
          hostname = url.hostname;
          id = url.searchParams.get("id");
        } catch {
          hostname = null;
          id = null;
        }
        return handleGiveawayOg(hostname, id);
      },
    },
  },
});
