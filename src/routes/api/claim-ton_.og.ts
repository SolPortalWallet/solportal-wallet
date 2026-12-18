// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { renderTonClaimOg } from "@/lib/vela/ton-claim-og.server";

/**
 * GET /api/claim-ton/og → the one generic 1200×630 GRAM claim-link preview.
 * The request is never read: query, headers and referrer cannot personalise
 * the card, and the bearer secret stays in the fragment browsers do not send.
 */
export async function handleTonClaimOg(): Promise<Response> {
  return renderTonClaimOg();
}

export const Route = createFileRoute("/api/claim-ton_/og")({
  server: {
    handlers: {
      GET: () => handleTonClaimOg(),
    },
  },
});
