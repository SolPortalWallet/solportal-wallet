// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { SurvivalRadarView } from "@/components/vela/survival-radar-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solana Survival Radar · How many new pools are still active? · SolPortal";
const DESCRIPTION =
  "How many new Solana pools are still active? Sampled from CoinGecko on-chain data: alive, thin, or dead or dormant. Analytics, not financial advice.";
const OG_IMAGE = `${SITE}/api/survival-radar/og?v=1`;
const OG_ALT =
  "Solomon the SolPortal dragon in a helmet and vest beside a gold radar and the words Survival Radar. Which tokens are still alive? Free, no wallet needed. Signals, not a safety guarantee.";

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
      { property: "og:image:secure_url", content: OG_IMAGE },
      { property: "og:image:type", content: "image/jpeg" },
      { property: "og:image:alt", content: OG_ALT },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
      { name: "twitter:image:alt", content: OG_ALT },
    ],
    links: [{ rel: "canonical", href: `${SITE}/survival-radar` }],
  }),
  component: SurvivalRadarView,
});
