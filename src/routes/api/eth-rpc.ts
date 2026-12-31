// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleEthRpc } from "@/lib/vela/eth-rpc.server";

/** POST /api/eth-rpc — narrow Ethereum RPC proxy for native ETH sending. See eth-rpc.server.ts. */
export const Route = createFileRoute("/api/eth-rpc")({
  server: {
    handlers: {
      POST: ({ request }) => handleEthRpc(request),
    },
  },
});
