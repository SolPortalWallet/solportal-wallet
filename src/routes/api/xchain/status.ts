// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleStatus } from "@/lib/vela/xchain-handlers.server";

/** GET /api/xchain/status: Status of an Instaswap SOL -> GRAM order. See src/lib/vela/xchain-handlers.server.ts. */
export const Route = createFileRoute("/api/xchain/status")({
  server: {
    handlers: {
      GET: ({ request }) => handleStatus(request),
    },
  },
});
