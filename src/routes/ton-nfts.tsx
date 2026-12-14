// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TonNftsView } from "@/components/vela/ton-nfts-view";
export const Route = createFileRoute("/ton-nfts")({
  head: () => ({ meta: [
    { title: "TON Collectibles · SolPortal" },
    { name: "description", content: "Read-only TON NFTs and a gift item check. No buy, sell, transfer, or signing." },
  ] }),
  component: TonNftsView,
});
