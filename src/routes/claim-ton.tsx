// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TonClaimReceiverView } from "@/components/vela/ton-claim-receiver-view";
import { TON_CLAIM_OG_PATH } from "@/lib/vela/ton-claim-receiver";

const TITLE = "Claim GRAM · SolPortal";
const DESCRIPTION =
  "Seal testnet GRAM in a link, DM it privately, they claim it. Anyone with the link can claim it, so private DM only. Testnet — no real value. Beta cap 25 GRAM.";

export const Route = createFileRoute("/claim-ton")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      // No Referer from this page, ever (the secret is in the fragment, which browsers never send, but belt and braces).
      { name: "referrer", content: "no-referrer" },
      // Keep this route's generic card instead of the app-wide preview.
      { name: "share-card", content: "route" },
      { property: "og:title", content: "Seal GRAM in a link" },
      { property: "og:description", content: DESCRIPTION },
      // One generic sealed-envelope card for every link: no amount, sender, handle or secret.
      { property: "og:image", content: `https://app.solportalwallet.com${TON_CLAIM_OG_PATH}` },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Seal GRAM in a link. DM it to one person. Testnet — not real GRAM." },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "Seal GRAM in a link" },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: `https://app.solportalwallet.com${TON_CLAIM_OG_PATH}` },
    ],
  }),
  component: TonClaimReceiverView,
});
