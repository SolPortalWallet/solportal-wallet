// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { SolomonPassView } from "@/components/vela/solomon-pass-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solomon Pass · Bronze Status · SolPortal";
const DESCRIPTION =
  "Bronze Status is enabled: earn it free with a mainnet reclaim or swap paying the normal fee. Earn and free-burn phone proof are still being checked. Gold and Diamond are coming soon. Utility only, no profit promised.";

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
      { property: "og:image", content: `${SITE}/solomon-pass.svg` },
      { property: "og:image:alt", content: "Solomon Pass Bronze Status with Solomon the SolPortal dragon" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: `${SITE}/solomon-pass.svg` },
    ],
    links: [{ rel: "canonical", href: `${SITE}/solomon-pass` }],
  }),
  component: SolomonPassView,
});
