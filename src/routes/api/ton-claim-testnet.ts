// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonClaimTestnet } from "@/lib/vela/ton-claim-testnet.server";

/** POST /api/ton-claim-testnet: testnet-pinned GRAM claim engine proxy. See ton-claim-testnet.server.ts. */
export const Route = createFileRoute("/api/ton-claim-testnet")({
  server: {
    handlers: {
      POST: ({ request }) => handleTonClaimTestnet(request),
    },
  },
});
