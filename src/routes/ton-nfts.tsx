// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TonNftsView } from "@/components/vela/ton-nfts-view";
export const Route = createFileRoute("/ton-nfts")({
  head: () => ({ meta: [
    { title: "TON Collectibles · SolPortal" },
    { name: "description", content: "Read-only TON NFTs with collections and spam flags. No send, sell or signing." },
  ] }),
  component: TonNftsView,
});
