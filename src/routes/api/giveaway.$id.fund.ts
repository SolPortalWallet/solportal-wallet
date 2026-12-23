// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleGiveawayFund } from "@/lib/vela/giveaway-mainnet.server";

/** POST: verify sender funding transaction on-chain, then open entries. */
export const Route = createFileRoute("/api/giveaway/$id/fund")({
  server: {
    handlers: {
      POST: async ({ request, params }) => handleGiveawayFund(request, params.id),
    },
  },
});
