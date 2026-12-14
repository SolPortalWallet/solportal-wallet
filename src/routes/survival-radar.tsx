// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { SurvivalRadarView } from "@/components/vela/survival-radar-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solana Survival Radar · How many new pools are still active? · SolPortal";
const DESCRIPTION =
  "Solana pools launched today, 7 days ago and 30 days ago, sampled from CoinGecko on-chain data with no liquidity floor hiding the dead ones. Alive, thin, or dead or dormant, with full methodology. Analytics, not financial advice.";
const OG_IMAGE = `${SITE}/og.jpg`;

export const Route = createFileRoute("/survival-radar")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/survival-radar` },
      { property: "og:image", content: OG_IMAGE },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
    ],
    links: [{ rel: "canonical", href: `${SITE}/survival-radar` }],
  }),
  component: SurvivalRadarView,
});
