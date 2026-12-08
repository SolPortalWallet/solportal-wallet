// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { WrappedView } from "@/components/vela/wrapped-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solana Wallet Wrapped 2026 · Your year on Solana · SolPortal";
const DESCRIPTION =
  "Paste any Solana wallet and get your 2026 year in review: busiest month, top token, spam airdrops, SOL stuck in dust and your wallet grade. Read-only, free, no wallet connect.";
const OG_IMAGE = `${SITE}/og/wrapped.png`;

export const Route = createFileRoute("/wrapped")({
  validateSearch: (search: Record<string, unknown>): { address?: string } =>
    typeof search.address === "string" && search.address.trim() ? { address: search.address.trim().slice(0, 64) } : {},
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/wrapped` },
      { property: "og:image", content: OG_IMAGE },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "Solana Wallet Wrapped 2026 by SolPortal" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
    ],
    links: [{ rel: "canonical", href: `${SITE}/wrapped` }],
  }),
  component: WrappedPage,
});

function WrappedPage() {
  const { address } = Route.useSearch();
  return <WrappedView initialAddress={address} />;
}
