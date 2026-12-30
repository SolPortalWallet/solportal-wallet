// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleStakeMarket } from "@/lib/vela/stake.server";

export const Route = createFileRoute("/api/stake")({
  server: {
    handlers: {
      GET: async ({ request }) => handleStakeMarket(request),
    },
  },
});
