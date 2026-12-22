// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TokenCheckView } from "@/components/vela/token-check-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solana Token Scam Checker · Is this token safe? · SolPortal";
const DESCRIPTION =
  "Check any Solana token before you swap: liquidity, mint and freeze authority, top holders and sell pressure, with CoinGecko data. Free, no wallet needed.";
const OG_IMAGE = `${SITE}/api/token-check/og?v=2`;
const OG_ALT =
  "Solomon the SolPortal dragon beside the words Check the token before you swap. Liquidity, mint and freeze, top holders, in plain English. Signals, not a safety guarantee.";

export const Route = createFileRoute("/token-check")({
  validateSearch: (search: Record<string, unknown>): { address?: string } =>
    typeof search.address === "string" && search.address.trim() ? { address: search.address.trim().slice(0, 64) } : {},
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      // Tells the platform head injector to keep this route's own share card instead of the app-wide one.
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/token-check` },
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
    links: [{ rel: "canonical", href: `${SITE}/token-check` }],
  }),
  component: TokenCheckPage,
});

function TokenCheckPage() {
  const { address } = Route.useSearch();
  return <TokenCheckView initialAddress={address} />;
}
