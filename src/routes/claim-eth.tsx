// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, lazy } from "react";
import { createFileRoute } from "@tanstack/react-router";

// Lazy: receiver pulls eth-send (keystore chunk); startup must not.
const EthClaimReceiverView = lazy(() =>
  import("@/components/vela/eth-claim-receiver-view").then((m) => ({ default: m.EthClaimReceiverView })));
function ClaimEthPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-4 pt-10 text-sm">Loading your ETH claim link…</main>}>
      <EthClaimReceiverView />
    </Suspense>
  );
}

const TITLE = "Claim ETH · SolPortal";
const DESCRIPTION = "Seal ETH in a link, DM it privately, they claim it to their Ethereum address. Anyone with the link can claim it, so private DM only. Beta cap 0.04 ETH and 0.5 SOL of value.";

export const Route = createFileRoute("/claim-eth")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
      { name: "share-card", content: "route" },
      { property: "og:title", content: "Send ETH by DM" },
      { property: "og:description", content: DESCRIPTION },
      // One generic card for every link: no amount, sender, address or secret.
      { property: "og:image", content: "https://app.solportalwallet.com/api/claim-eth/og?v=1" },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Solomon the SolPortal mail carrier beside a sealed envelope. Seal ETH in a private link; they claim it into their Ethereum wallet." },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: "https://app.solportalwallet.com/api/claim-eth/og?v=1" },
    ],
  }),
  component: ClaimEthPage,
});
