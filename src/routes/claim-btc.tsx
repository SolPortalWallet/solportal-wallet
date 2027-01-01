// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, lazy } from "react";
import { createFileRoute } from "@tanstack/react-router";

// Lazy: receiver pulls btc-send (keystore chunk); startup must not.
const BtcClaimReceiverView = lazy(() =>
  import("@/components/vela/btc-claim-receiver-view").then((m) => ({ default: m.BtcClaimReceiverView })));
function ClaimBtcPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-4 pt-10 text-sm">Loading your BTC claim link…</main>}>
      <BtcClaimReceiverView />
    </Suspense>
  );
}

const TITLE = "Claim BTC · SolPortal";
const DESCRIPTION = "Seal BTC in a link, DM it privately, they claim it to their Bitcoin address. Anyone with the link can claim it, so private DM only. Beta cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee.";

export const Route = createFileRoute("/claim-btc")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
      { name: "share-card", content: "route" },
      { property: "og:title", content: "Send BTC by DM" },
      { property: "og:description", content: DESCRIPTION },
      // One generic card for every link: no amount, sender, address or secret.
      { property: "og:image", content: "https://app.solportalwallet.com/api/claim-btc/og?v=1" },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Black envelope with a gold BTC stamp and wax seal. Seal BTC in a private link; they claim it into their Bitcoin wallet." },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: "https://app.solportalwallet.com/api/claim-btc/og?v=1" },
    ],
  }),
  component: ClaimBtcPage,
});
