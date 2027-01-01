// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, lazy } from "react";
import { createFileRoute } from "@tanstack/react-router";

// Lazy: receiver pulls eth-send (keystore chunk); startup must not.
const BnbClaimReceiverView = lazy(() =>
  import("@/components/vela/bnb-claim-receiver-view").then((m) => ({ default: m.BnbClaimReceiverView })));
function ClaimBnbPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-4 pt-10 text-sm">Loading your BNB claim link…</main>}>
      <BnbClaimReceiverView />
    </Suspense>
  );
}

const TITLE = "Claim BNB · SolPortal";
const DESCRIPTION = "Seal BNB in a link, DM it privately, they claim it to their BNB Chain address. Anyone with the link can claim it, so private DM only. Beta cap 0.2 BNB and 0.5 SOL of value.";

export const Route = createFileRoute("/claim-bnb")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
      { name: "share-card", content: "route" },
      { property: "og:title", content: "Send BNB by DM" },
      { property: "og:description", content: DESCRIPTION },
      // One generic card for every link: no amount, sender, address or secret.
      { property: "og:image", content: "https://app.solportalwallet.com/api/claim-bnb/og?v=1" },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Black envelope with a gold BNB stamp and wax seal. Seal BNB in a private link; they claim it into their BNB Chain wallet." },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: "https://app.solportalwallet.com/api/claim-bnb/og?v=1" },
    ],
  }),
  component: ClaimBnbPage,
});
