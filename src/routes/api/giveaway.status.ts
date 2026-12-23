// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleGiveawayStatus } from "@/lib/vela/giveaway-mainnet.server";

/** GET: mainnet giveaway feature status. Fail-closed disabled by default. */
export const Route = createFileRoute("/api/giveaway/status")({
  server: {
    handlers: {
      GET: async ({ request }) => handleGiveawayStatus(request),
    },
  },
});
