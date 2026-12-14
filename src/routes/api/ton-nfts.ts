// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonNftsPost } from "@/lib/vela/ton-nfts.server";
export const Route = createFileRoute("/api/ton-nfts")({
  server: {
    handlers: {
      POST: ({ request }) => handleTonNftsPost(request),
    },
  },
});
