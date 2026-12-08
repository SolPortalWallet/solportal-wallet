// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleChainBalance } from "@/lib/vela/chain-balance.server";

/** GET /api/chain-balance?chain=eth|bsc|btc|ton&address=…: read-only native balance of the wallet's own address on another chain. See src/lib/vela/chain-balance.server.ts. */
export const Route = createFileRoute("/api/chain-balance")({
  server: {
    handlers: {
      GET: ({ request }) => handleChainBalance(request),
    },
  },
});
