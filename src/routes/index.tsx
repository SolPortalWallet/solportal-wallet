// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { VelaApp } from "@/components/vela/app";
import {
  DEMO_OG_DESCRIPTION,
  DEMO_OG_TITLE,
  DEMO_OG_URL,
  demoShareMeta,
  isDemoShareSearch,
} from "@/lib/vela/demo-og";

const SITE = "https://app.solportalwallet.com";
const TITLE = "SolPortal Wallet · Non-Custodial Solana Wallet, Swaps & Wallet X-ray";
const DESCRIPTION =
  "A friendly, non-custodial Solana wallet. Swap with live Jupiter quotes, follow the market, burn dead coins for SOL, and X-ray any wallet. Free, no sign-up.";

const JSON_LD = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "SolPortal Wallet",
  url: `${SITE}/`,
  description: DESCRIPTION,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web, iOS, Android",
  browserRequirements: "Requires a modern browser with JavaScript",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  publisher: { "@type": "Organization", name: "SolPortal", url: "https://solportalwallet.com/" },
};

export const Route = createFileRoute("/")({
  // Pass every param through exactly as parsed: ref/install/other params
  // riding the root URL must never be stripped or re-serialised here
  // (claim-links lesson: converting values makes the router 307 the link).
  validateSearch: (search: Record<string, unknown>) => search,
  loaderDeps: ({ search }) => ({ demo: isDemoShareSearch(search) }),
  loader: ({ deps }) => deps.demo,
  head: ({ loaderData }) => {
    // The exact ?demo=1 share link gets the Demo card; every other root
    // visit keeps today's head, so the platform injector still serves the
    // generic app card. The demo head canonicalises to DEMO_OG_URL itself
    // (?demo=1&v=2) so canonical and og:url name the same object — pointing
    // canonical at the root collapsed the share toward the generic card X
    // had cached. Non-demo canonical stays the root, unchanged.
    const demo = Boolean(loaderData);
    return {
      meta: demo
        ? [
            { title: DEMO_OG_TITLE },
            { name: "description", content: DEMO_OG_DESCRIPTION },
            ...demoShareMeta(),
          ]
        : [{ title: TITLE }, { name: "description", content: DESCRIPTION }],
      links: [{ rel: "canonical", href: demo ? DEMO_OG_URL : `${SITE}/` }],
      scripts: [{ type: "application/ld+json", children: JSON.stringify(JSON_LD) }],
    };
  },
  component: Home,
});

function Home() {
  return <VelaApp />;
}
