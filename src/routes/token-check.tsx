// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { TokenCheckView } from "@/components/vela/token-check-view";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Solana Token Scam Checker · Is this token safe? · SolPortal";
const DESCRIPTION =
  "Check any Solana token before you swap: liquidity, mint and freeze authority, top holders, pool age and sell pressure, in plain English. Data by CoinGecko API. Free, no wallet needed.";

export const Route = createFileRoute("/token-check")({
  validateSearch: (search: Record<string, unknown>): { address?: string } =>
    typeof search.address === "string" && search.address.trim() ? { address: search.address.trim().slice(0, 64) } : {},
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:url", content: `${SITE}/token-check` },
    ],
    links: [{ rel: "canonical", href: `${SITE}/token-check` }],
  }),
  component: TokenCheckPage,
});

function TokenCheckPage() {
  const { address } = Route.useSearch();
  return <TokenCheckView initialAddress={address} />;
}
