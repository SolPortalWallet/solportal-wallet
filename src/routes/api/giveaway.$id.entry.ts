// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleGiveawayEntry } from "@/lib/vela/giveaway-mainnet.server";

/** POST only: deliberate tap enters/claims; page loads and previews never do. */
export const Route = createFileRoute("/api/giveaway/$id/entry")({
  server: {
    handlers: {
      POST: async ({ request, params }) => handleGiveawayEntry(request, params.id),
    },
  },
});
