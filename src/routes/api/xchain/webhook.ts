// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleWebhook } from "@/lib/vela/xchain-handlers.server";

/** POST /api/xchain/webhook: Instaswap swap state changes, HMAC-verified (INSTASWAP_WEBHOOK_SECRET). See src/lib/vela/xchain-handlers.server.ts. */
export const Route = createFileRoute("/api/xchain/webhook")({
  server: {
    handlers: {
      POST: ({ request }) => handleWebhook(request),
    },
  },
});
