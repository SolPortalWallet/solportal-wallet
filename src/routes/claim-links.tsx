// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import ClaimLinksPage from "@/components/vela/claim-links-page";
import { claimLinksChainFromSearch, claimLinksHead } from "@/lib/vela/claim-design";
import {
  claimRequestCardAlt,
  claimRequestCardDescription,
  claimRequestCardTitle,
  claimRequestOgPath,
  encodeClaimRequestCard,
  parseClaimRequestCard,
  type ClaimRequestCard,
} from "@/lib/vela/claim-request-og";

const SITE = "https://app.solportalwallet.com";

type Search = { v?: string | number; request?: string | number; card?: string; ref?: string; chain?: "eth" | "bnb" | "btc" };

function cardFromSearch(search: Search): ClaimRequestCard | null {
  if (!(search.request === "1" || search.request === 1) || !search.card) return null;
  return parseClaimRequestCard(new URLSearchParams({ v: "1", card: search.card }));
}

function ClaimLinksRoutePage() {
  const search = Route.useSearch();
  return (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md" style={{ background: "radial-gradient(circle at 50% 18%, #1a1409 0%, #000 72%)", color: "#f5ead2", minHeight: "100dvh" }} data-testid="claim-links-lifeboat">
      <ClaimLinksPage initialChain={search.chain === "eth" ? "ethereum" : search.chain === "bnb" ? "bnb" : search.chain === "btc" ? "btc" : undefined} />
    </main>
  );
}

export const Route = createFileRoute("/claim-links")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(search.v === "4" || search.v === 4 || search.v === "5" || search.v === 5 ? { v: search.v } : {}),
    ...(search.request === "1" || search.request === 1 ? { request: search.request } : {}),
    ...(typeof search.card === "string" && search.card.length <= 64 ? { card: search.card } : {}),
    ...(typeof search.ref === "string" && search.ref ? { ref: search.ref } : {}),
    // Allowlist only: chain=eth/bnb/btc or nothing. Unknown values are
    // dropped, never reflected into meta; the page falls back to SOL.
    ...(claimLinksChainFromSearch(search) ? { chain: claimLinksChainFromSearch(search) } : {}),
  }),
  loaderDeps: ({ search }) => ({
    request: search.request === "1" || search.request === 1,
    card: cardFromSearch(search),
    chain: search.chain,
  }),
  loader: ({ deps }) => deps,
  head: ({ loaderData }) => {
    const isRequest = Boolean(loaderData?.request);
    const card = isRequest ? loaderData?.card ?? null : null;
    // Request card keeps precedence over chain; plain visit stays SOL.
    const head = claimLinksHead({ request: isRequest, hasCard: Boolean(card), chain: loaderData?.chain });
    const title = card ? claimRequestCardTitle(card) : head!.title;
    const description = card ? claimRequestCardDescription(card) : head!.description;
    const image = `${SITE}${card ? claimRequestOgPath(card) : head!.imagePath}`;
    const alt = card ? claimRequestCardAlt(card) : head!.alt;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { name: "share-card", content: "route" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: `${SITE}/claim-links${card ? `?v=5&request=1&card=${encodeURIComponent(encodeClaimRequestCard(card))}` : head!.ogUrlSuffix}` },
        { property: "og:image", content: image },
        { property: "og:image:type", content: "image/png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: alt },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
        { name: "twitter:image:alt", content: alt },
      ],
      links: [{ rel: "canonical", href: `${SITE}/claim-links` }],
    };
  },
  component: ClaimLinksRoutePage,
});
