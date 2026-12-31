// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import ClaimLinksPage from "@/components/vela/claim-links-page";
import { CLAIM_LINKS_OG_PATH } from "@/lib/vela/claim-design";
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
const TITLE = "Send SOL by DM · SolPortal";
const DESCRIPTION =
  "Seal SOL in a link, DM it privately, they open it, make or connect a wallet, and claim. Anyone with the link can claim it, so private DM only. Beta cap 0.5 SOL.";
const REQUEST_TITLE = "Open request — pay by DM · SolPortal";
const REQUEST_DESCRIPTION =
  "Someone asked for SOL. Seal it in a claim link and DM it back — no address needed. Anyone can pay an open request. Beta cap 0.5 SOL.";

type Search = { v?: string | number; request?: string | number; card?: string; ref?: string };

function cardFromSearch(search: Search): ClaimRequestCard | null {
  if (!(search.request === "1" || search.request === 1) || !search.card) return null;
  return parseClaimRequestCard(new URLSearchParams({ v: "1", card: search.card }));
}

export const Route = createFileRoute("/claim-links")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(search.v === "4" || search.v === 4 || search.v === "5" || search.v === 5 ? { v: search.v } : {}),
    ...(search.request === "1" || search.request === 1 ? { request: search.request } : {}),
    ...(typeof search.card === "string" && search.card.length <= 64 ? { card: search.card } : {}),
    ...(typeof search.ref === "string" && search.ref ? { ref: search.ref } : {}),
  }),
  loaderDeps: ({ search }) => ({ request: search.request === "1" || search.request === 1, card: cardFromSearch(search) }),
  loader: ({ deps }) => deps,
  head: ({ loaderData }) => {
    const isRequest = Boolean(loaderData?.request);
    const card = isRequest ? loaderData?.card ?? null : null;
    const title = card ? claimRequestCardTitle(card) : isRequest ? REQUEST_TITLE : TITLE;
    const description = card ? claimRequestCardDescription(card) : isRequest ? REQUEST_DESCRIPTION : DESCRIPTION;
    const image = `${SITE}${card ? claimRequestOgPath(card) : CLAIM_LINKS_OG_PATH}`;
    const alt = card
      ? claimRequestCardAlt(card)
      : "Solomon the SolPortal mail carrier beside the words Send SOL by DM. Seal it in a private link; they claim it into their wallet.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { name: "share-card", content: "route" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: `${SITE}/claim-links${card ? `?v=5&request=1&card=${encodeURIComponent(encodeClaimRequestCard(card))}` : isRequest ? "?v=5&request=1" : ""}` },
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
  component: () => (
    <main className="safe-page-top mx-auto min-h-dvh max-w-md" style={{ background: "radial-gradient(circle at 50% 18%, #1a1409 0%, #000 72%)", color: "#f5ead2", minHeight: "100dvh" }} data-testid="claim-links-lifeboat">
      <ClaimLinksPage />
    </main>
  ),
});
