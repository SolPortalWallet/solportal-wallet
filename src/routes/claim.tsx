// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { ClaimView } from "@/components/vela/claim-view";
import { CLAIM_OG_PATH } from "@/lib/vela/claim-design";

const TITLE = "Claim · SolPortal";
const DESCRIPTION = "Open to claim SOL or USDC. Anyone with the link can claim it.";

export const Route = createFileRoute("/claim")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      // No Referer from this page, ever (the secret is in the fragment, which browsers never send, but belt and braces).
      { name: "referrer", content: "no-referrer" },
      // Keep this route's generic card instead of the app-wide preview.
      { name: "share-card", content: "route" },
      { property: "og:title", content: "You've got a SolPortal claim link" },
      { property: "og:description", content: DESCRIPTION },
      // One generic sealed-envelope card for every link: no amount, sender, handle or secret.
      { property: "og:image", content: `https://app.solportalwallet.com${CLAIM_OG_PATH}` },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "SolPortal claim link" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: `https://app.solportalwallet.com${CLAIM_OG_PATH}` },
    ],
  }),
  component: ClaimView,
});
