// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import ClaimLinksPage from "@/components/vela/claim-links-page";
import { CLAIM_LINKS_OG_PATH } from "@/lib/vela/claim-design";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Send SOL by DM · SolPortal";
const DESCRIPTION =
  "Seal SOL in a link, DM it privately, they open it, make or connect a wallet, and claim. Anyone with the link can claim it, so private DM only. Beta cap 0.5 SOL.";
// Generic request card: the amount/handle/note live in the fragment, which
// unfurlers never see, so this copy must stay amount-free. The ?request=1
// marker only picks this title; spoofing it changes nothing else.
const REQUEST_TITLE = "Open request — pay by DM · SolPortal";
const REQUEST_DESCRIPTION =
  "Someone asked for SOL. Seal it in a claim link and DM it back — no address needed. Anyone can pay an open request. Beta cap 0.5 SOL.";

export const Route = createFileRoute("/claim-links")({
  // Keep each marker exactly as parsed (numbers stay numbers): converting to
  // strings makes the router re-serialise quoted and 307 every request link.
  validateSearch: (search: Record<string, unknown>): { v?: string | number; request?: string | number; ref?: string } => ({
    ...(search.v === "4" || search.v === 4 ? { v: search.v } : {}),
    ...(search.request === "1" || search.request === 1 ? { request: search.request } : {}),
    // Partner ref rides through untouched (captured app-wide from the URL).
    ...(typeof search.ref === "string" && search.ref ? { ref: search.ref } : {}),
  }),
  loaderDeps: ({ search }) => ({ request: search.request === "1" || search.request === 1 }),
  loader: ({ deps }) => deps.request,
  head: ({ loaderData }) => {
    const isRequest = Boolean(loaderData);
    const title = isRequest ? REQUEST_TITLE : TITLE;
    const description = isRequest ? REQUEST_DESCRIPTION : DESCRIPTION;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { name: "share-card", content: "route" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: `${SITE}/claim-links${isRequest ? "?v=4&request=1" : ""}` },
        { property: "og:image", content: `${SITE}${CLAIM_LINKS_OG_PATH}` },
        { property: "og:image:type", content: "image/png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: "Solomon the SolPortal mail carrier beside the words Send SOL by DM. Seal it in a private link; they claim it into their wallet." },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: `${SITE}${CLAIM_LINKS_OG_PATH}` },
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
