import { createFileRoute } from "@tanstack/react-router";
import { XrayView } from "@/components/vela/xray-view";

const SITE = "https://solportal-wallet.vercel.app";
const TITLE = "Wallet X-ray · SolPortal";
const DESCRIPTION = "X-ray any Solana wallet. Spot risky delegates, spam tokens and wasted rent in seconds. Read-only. No wallet connect. Free.";
const OG_IMAGE = `${SITE}/og/xray.png`;

export const Route = createFileRoute("/xray")({
  validateSearch: (search: Record<string, unknown>): { address?: string } =>
    typeof search.address === "string" && search.address.trim() ? { address: search.address.trim() } : {},
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      // Tells the platform head injector to keep this route's own share card instead of the app-wide one.
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:url", content: `${SITE}/xray` },
      { property: "og:title", content: "X-ray any Solana wallet · SolPortal" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:image", content: OG_IMAGE },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "SolPortal Wallet X-ray: X-ray any Solana wallet" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "X-ray any Solana wallet · SolPortal" },
      { name: "twitter:description", content: DESCRIPTION },
      { name: "twitter:image", content: OG_IMAGE },
    ],
    links: [{ rel: "canonical", href: `${SITE}/xray` }],
  }),
  component: XrayPage,
});

function XrayPage() {
  const { address } = Route.useSearch();
  return <XrayView initialAddress={address} />;
}
