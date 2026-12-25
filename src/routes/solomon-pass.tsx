// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { SolomonPassView } from "@/components/vela/solomon-pass-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solomon Pass · NFT tiers with fee perks · SolPortal";
const DESCRIPTION =
  "Solomon Pass is coming soon: earn Tier 1 free with a mainnet reclaim or swap, Tier 2 Gold 0.25 SOL and Tier 3 Diamond 1 SOL for a 12-month season. Utility only, no profit promised.";

export const Route = createFileRoute("/solomon-pass")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/solomon-pass` },
      { property: "og:image", content: `${SITE}/solomon-pass.webp` },
      { property: "og:image:alt", content: "Solomon Pass NFT tiers with Solomon the SolPortal dragon" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: `${SITE}/solomon-pass.webp` },
    ],
    links: [{ rel: "canonical", href: `${SITE}/solomon-pass` }],
  }),
  component: SolomonPassView,
});
