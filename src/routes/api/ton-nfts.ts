// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTonGiftCheck } from "@/lib/vela/ton-gift-check.server";
import { handleTonNfts } from "@/lib/vela/ton-nfts.server";
export const Route = createFileRoute("/api/ton-nfts")({
  server: {
    handlers: {
      GET: ({ request }) =>
        new URL(request.url).searchParams.get("check") === "item" ? handleTonGiftCheck(request) : handleTonNfts(request),
    },
  },
});
