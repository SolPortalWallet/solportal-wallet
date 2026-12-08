// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleSwap } from "@/lib/vela/xchain-handlers.server";

/** POST /api/xchain/swap: Creates an Instaswap SOL -> GRAM order and returns its Solana deposit address. Nothing is signed or sent here. See src/lib/vela/xchain-handlers.server.ts. */
export const Route = createFileRoute("/api/xchain/swap")({
  server: {
    handlers: {
      POST: ({ request }) => handleSwap(request),
    },
  },
});
