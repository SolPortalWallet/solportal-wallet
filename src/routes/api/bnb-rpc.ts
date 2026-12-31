// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleBnbRpc } from "@/lib/vela/eth-rpc.server";

/** POST /api/bnb-rpc — narrow BNB Chain RPC proxy for native BNB + pinned BEP-20 sending. See eth-rpc.server.ts. */
export const Route = createFileRoute("/api/bnb-rpc")({
  server: {
    handlers: {
      POST: ({ request }) => handleBnbRpc(request),
    },
  },
});
