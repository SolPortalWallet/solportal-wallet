// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import ClaimLinksPage from "@/components/vela/claim-links-page";
import { CLAIM_OG_PATH } from "@/lib/vela/claim-design";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Claim Links · Send SOL or USDC in a DM · SolPortal";
const DESCRIPTION =
  "Seal SOL or USDC in a link and DM it privately. They claim it, even without a wallet yet. Beta, 0.5 SOL of value per link maximum. Anyone with the link can claim it.";

export const Route = createFileRoute("/claim-links")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "share-card", content: "route" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/claim-links` },
      { property: "og:image", content: `${SITE}${CLAIM_OG_PATH}` },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "SolPortal claim links" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: `${SITE}${CLAIM_OG_PATH}` },
    ],
    links: [{ rel: "canonical", href: `${SITE}/claim-links` }],
  }),
  component: () => (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md">
      <ClaimLinksPage />
    </main>
  ),
});
