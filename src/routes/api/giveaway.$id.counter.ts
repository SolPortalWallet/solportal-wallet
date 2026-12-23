// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleGiveawayCounter } from "@/lib/vela/giveaway-mainnet.server";

/** GET: public snapshot only — no secret, salt, or winner identity pre-terminal. */
export const Route = createFileRoute("/api/giveaway/$id/counter")({
  server: {
    handlers: {
      GET: async ({ request, params }) => handleGiveawayCounter(request, params.id),
    },
  },
});
