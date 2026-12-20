// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonClaimMainnet } from "@/lib/vela/ton-claim-testnet.server";

/** POST /api/ton-claim-mainnet: mainnet-pinned GRAM claim engine proxy. See ton-claim-testnet.server.ts. */
export const Route = createFileRoute("/api/ton-claim-mainnet")({
  server: {
    handlers: {
      POST: ({ request }) => handleTonClaimMainnet(request),
    },
  },
});
