// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleAdmin } from "@/lib/vela/xchain-handlers.server";

/** GET /api/xchain/admin: Per-partner monthly totals. Bearer XCHAIN_ADMIN_TOKEN; 404 when unset. See src/lib/vela/xchain-handlers.server.ts. */
export const Route = createFileRoute("/api/xchain/admin")({
  server: {
    handlers: {
      GET: ({ request }) => handleAdmin(request),
    },
  },
});
