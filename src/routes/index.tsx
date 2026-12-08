// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { VelaApp } from "@/components/vela/app";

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
  head: () => ({
    meta: [{ title: TITLE }, { name: "description", content: DESCRIPTION }],
    links: [{ rel: "canonical", href: `${SITE}/` }],
    scripts: [{ type: "application/ld+json", children: JSON.stringify(JSON_LD) }],
  }),
  component: Home,
});

function Home() {
  return <VelaApp />;
}
