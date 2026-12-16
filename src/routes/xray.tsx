// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { XrayView } from "@/components/vela/xray-view";
import {
  SHARE_CARD_VERSION,
  SHARE_PARAM_KEYS,
  XRAY_PAGE_OG_PATH,
  pickShareParams,
  shareOgDescription,
  shareOgTitle,
  shareQuery,
  type XrayShareParams,
  type XrayShareSummary,
} from "@/lib/vela/xray-share";

const SITE = "https://app.solportalwallet.com";
const TITLE = "Free Solana Wallet Checker · Wallet X-ray · SolPortal";
const DESCRIPTION = "X-ray any Solana wallet. Spot risky delegates, spam tokens and wasted rent in seconds. Read-only. No wallet connect. Free.";
const OG_IMAGE = `${SITE}${XRAY_PAGE_OG_PATH}`;

type ShareMeta = { summary: XrayShareSummary; query: string } | null;

/** Verifies a share link's signature on the server (the key never reaches the client). */
const getShareMeta = createServerFn({ method: "GET" })
  .validator((input: XrayShareParams) => pickShareParams(input as Record<string, unknown>))
  .handler(async ({ data }): Promise<ShareMeta> => {
    if (!data.sig) return null;
    const { verifyShareParams } = await import("@/lib/vela/xray-share.server");
    const summary = verifyShareParams(data);
    return summary ? { summary, query: shareQuery(data) } : null;
  });

function meta(share: ShareMeta) {
  const title = share ? shareOgTitle(share.summary) : "X-ray any Solana wallet · SolPortal";
  const description = share ? shareOgDescription(share.summary) : DESCRIPTION;
  const image = share ? `${SITE}/api/xray/og?${share.query}&v=${SHARE_CARD_VERSION}` : OG_IMAGE;
  const url = share ? `${SITE}/xray?${share.query}&v=${SHARE_CARD_VERSION}` : `${SITE}/xray`;
  const alt = share
    ? `SolPortal Wallet X-ray report card: grade ${share.summary.grade}, ${share.summary.score} out of 100`
    : "SolPortal Wallet X-ray: X-ray any Solana wallet";
  return [
    { title: share ? `${share.summary.grade} (${share.summary.score}/100) · ${TITLE}` : TITLE },
    { name: "description", content: description },
    // Tells the platform head injector to keep this route's own share card instead of the app-wide one.
    { name: "share-card", content: "route" },
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: "SolPortal" },
    { property: "og:url", content: url },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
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
  ];
}

type XraySearch = Partial<Record<(typeof SHARE_PARAM_KEYS)[number], string | number>>;

/**
 * Keeps each share key exactly as the router parsed it (numeric params arrive as numbers). Converting them to
 * strings here would make the router re-serialise them JSON-quoted (sc=%2247%22) and 307 every share link.
 */
function validateXraySearch(search: Record<string, unknown>): XraySearch {
  const out: XraySearch = {};
  for (const key of SHARE_PARAM_KEYS) {
    const value = search[key];
    if ((typeof value === "string" && value) || (typeof value === "number" && Number.isFinite(value))) out[key] = value;
  }
  return out;
}

export const Route = createFileRoute("/xray")({
  validateSearch: validateXraySearch,
  loaderDeps: ({ search }) => pickShareParams(search),
  loader: ({ deps }) => (deps.sig && deps.address ? getShareMeta({ data: deps }) : Promise.resolve(null)),
  head: ({ loaderData }) => ({
    meta: meta(loaderData ?? null),
    // A bare canonical on a signed link tells unfurlers to scrape the unsigned page and lose the grade card.
    links: [{ rel: "canonical", href: loaderData ? `${SITE}/xray?${loaderData.query}&v=${SHARE_CARD_VERSION}` : `${SITE}/xray` }],
  }),
  component: XrayPage,
});

function XrayPage() {
  const { address } = Route.useSearch();
  return <XrayView initialAddress={typeof address === "string" ? address.trim() || undefined : undefined} />;
}
