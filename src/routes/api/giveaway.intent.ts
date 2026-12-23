// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleGiveawayIntent } from "@/lib/vela/giveaway-mainnet.server";

/** POST: create a seal intent (reserve + encrypted envelope). Flag-off 404. */
export const Route = createFileRoute("/api/giveaway/intent")({
  server: {
    handlers: {
      POST: async ({ request }) => handleGiveawayIntent(request),
    },
  },
});
