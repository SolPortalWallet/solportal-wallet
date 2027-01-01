// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * chain=eth/bnb/btc deep links: ETH/BNB/BTC banner + matching tab
 * on the sender page. The chain value is public routing only —
 * allowlisted exact "eth"/"bnb"/"btc",
 * everything else dropped to the plain SOL card, never reflected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CLAIM_LINKS_OG_PATH,
  BNB_CLAIM_LINKS_OG_PATH,
  BTC_CLAIM_LINKS_OG_PATH,
  ETH_CLAIM_LINKS_OG_PATH,
  claimLinksChainFromSearch,
  claimLinksHead,
  claimLinksInitialChain,
} from "./claim-design.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const route = read("../../routes/claim-links.tsx");
const page = read("../../components/vela/claim-links-page.tsx");
const moreView = read("../../components/vela/more-view.tsx");
const claimEthRoute = read("../../routes/claim-eth.tsx");
const claimBnbRoute = read("../../routes/claim-bnb.tsx");
const claimBtcRoute = read("../../routes/claim-btc.tsx");

test("only exact chain=eth/bnb/btc are accepted; adversarial values are dropped", () => {
  assert.equal(claimLinksChainFromSearch({ chain: "eth" }), "eth");
  assert.equal(claimLinksChainFromSearch({ chain: "bnb" }), "bnb");
  assert.equal(claimLinksChainFromSearch({ chain: "btc" }), "btc");
  const bad: unknown[] = [
    "sol", "solana", "ethereum", "bsc", "bitcoin", "ETH", "Eth", "BNB", "Bnb", "BTC", "Btc", " eth", "eth ", " bnb", "bnb ", " btc", "btc ", "", "eth&v=4", "bnb&v=4", "btc&v=4",
    ["eth"], ["eth", "eth"], ["bnb"], ["btc"], { chain: "eth" }, { chain: "bnb" }, { chain: "btc" }, 1, 0, true, false, null, undefined,
    "x".repeat(10_000), "<script>alert(1)</script>", "eth%00", "ｅｔｈ",
  ];
  for (const chain of bad) {
    assert.equal(claimLinksChainFromSearch({ chain }), undefined, JSON.stringify(chain)?.slice(0, 60));
  }
  assert.equal(claimLinksChainFromSearch({}), undefined);
});

test("chain=eth head is the generic ETH banner with honest caps and fee", () => {
  const head = claimLinksHead({ request: false, hasCard: false, chain: "eth" });
  assert.deepEqual(head, {
    title: "Seal ETH in a link · SolPortal",
    description:
      "Seal ETH in a link, DM it privately, they claim it to their Ethereum address. Anyone with the link can claim it, so private DM only. Beta cap 0.04 ETH and 0.5 SOL of value, 0.5% fee on top.",
    imagePath: "/api/claim-eth/og?v=2",
    alt: "Black envelope with a gold ETH stamp and wax seal. Seal ETH in a private link; they claim it into their Ethereum wallet.",
    ogUrlSuffix: "?chain=eth&v=4",
  });
  assert.equal(ETH_CLAIM_LINKS_OG_PATH, "/api/claim-eth/og?v=2");
  // Same generic zero-input banner the receiver route already serves.
  assert.match(claimEthRoute, /https:\/\/app\.solportalwallet\.com\/api\/claim-eth\/og\?v=2/);
});

test("chain=bnb head is the generic BNB banner with honest caps and fee", () => {
  const head = claimLinksHead({ request: false, hasCard: false, chain: "bnb" });
  assert.deepEqual(head, {
    title: "Seal BNB in a link · SolPortal",
    description:
      "Seal BNB in a link, DM it privately, they claim it to their BNB Chain address. Anyone with the link can claim it, so private DM only. Beta cap 0.2 BNB and 0.5 SOL of value, 0.5% fee on top.",
    imagePath: "/api/claim-bnb/og?v=1",
    alt: "Black envelope with a gold BNB stamp and wax seal. Seal BNB in a private link; they claim it into their BNB Chain wallet.",
    ogUrlSuffix: "?chain=bnb&v=4",
  });
  assert.equal(BNB_CLAIM_LINKS_OG_PATH, "/api/claim-bnb/og?v=1");
  assert.match(claimBnbRoute, /https:\/\/app\.solportalwallet\.com\/api\/claim-bnb\/og\?v=1/);
  assert.match(claimBnbRoute, /noindex/);
});

test("chain=btc head is the generic BTC banner with honest caps, fee-free", () => {
  const head = claimLinksHead({ request: false, hasCard: false, chain: "btc" });
  assert.deepEqual(head, {
    title: "Seal BTC in a link · SolPortal",
    description:
      "Seal BTC in a link, DM it privately, they claim it to their Bitcoin address. Anyone with the link can claim it, so private DM only. Beta cap 0.002 BTC and 0.5 SOL of value, no SolPortal fee.",
    imagePath: "/api/claim-btc/og?v=1",
    alt: "Black envelope with a gold BTC stamp and wax seal. Seal BTC in a private link; they claim it into their Bitcoin wallet.",
    ogUrlSuffix: "?chain=btc&v=4",
  });
  assert.equal(BTC_CLAIM_LINKS_OG_PATH, "/api/claim-btc/og?v=1");
  assert.match(claimBtcRoute, /https:\/\/app\.solportalwallet\.com\/api\/claim-btc\/og\?v=1/);
  assert.match(claimBtcRoute, /noindex/);
});

test("plain visit stays the exact SOL card; unknown chain never reflects", () => {
  const plain = claimLinksHead({ request: false, hasCard: false, chain: undefined });
  assert.deepEqual(plain, {
    title: "Send SOL by DM · SolPortal",
    description:
      "Seal SOL in a link, DM it privately, they open it, make or connect a wallet, and claim. Anyone with the link can claim it, so private DM only. Beta cap 0.5 SOL.",
    imagePath: CLAIM_LINKS_OG_PATH,
    alt: "Solomon the SolPortal mail carrier beside the words Send SOL by DM. Seal it in a private link; they claim it into their wallet.",
    ogUrlSuffix: "",
  });
  assert.equal(CLAIM_LINKS_OG_PATH, "/api/claim-links/og?v=3");
  for (const chain of ["sol", "<script>alert(1)</script>", "x".repeat(500)]) {
    const head = claimLinksHead({ request: false, hasCard: false, chain: claimLinksChainFromSearch({ chain }) });
    assert.deepEqual(head, plain);
    assert.ok(!JSON.stringify(head).includes(chain), "raw chain value must not reach meta");
  }
});

test("request keeps precedence over chain=eth/bnb/btc", () => {
  // Parsed public request card: route builds its own head, chain ignored.
  assert.equal(claimLinksHead({ request: true, hasCard: true, chain: "eth" }), null);
  assert.equal(claimLinksHead({ request: true, hasCard: true, chain: "bnb" }), null);
  assert.equal(claimLinksHead({ request: true, hasCard: true, chain: "btc" }), null);
  assert.equal(claimLinksHead({ request: true, hasCard: true, chain: undefined }), null);
  // Bare open request also beats the ETH deep link.
  const bare = claimLinksHead({ request: true, hasCard: false, chain: "bnb" });
  assert.equal(bare?.title, "Open request — pay by DM · SolPortal");
  assert.equal(bare?.ogUrlSuffix, "?v=5&request=1");
  assert.equal(bare?.imagePath, CLAIM_LINKS_OG_PATH);
});

test("page opens Ethereum/BNB/BTC on chain=eth/bnb/btc, Solana otherwise, door token preserved", () => {
  assert.equal(claimLinksInitialChain("eth", null), "ethereum");
  assert.equal(claimLinksInitialChain("eth", "SOL"), "ethereum");
  assert.equal(claimLinksInitialChain("eth", "USDC"), "ethereum");
  assert.equal(claimLinksInitialChain(undefined, "ETH"), "ethereum");
  assert.equal(claimLinksInitialChain("bnb", null), "bnb");
  assert.equal(claimLinksInitialChain("bnb", "ETH"), "bnb");
  assert.equal(claimLinksInitialChain(undefined, "BNB"), "bnb");
  assert.equal(claimLinksInitialChain("btc", null), "btc");
  assert.equal(claimLinksInitialChain("btc", "ETH"), "btc");
  assert.equal(claimLinksInitialChain(undefined, "BTC"), "btc");
  assert.equal(claimLinksInitialChain(undefined, "SOL"), "solana");
  assert.equal(claimLinksInitialChain(undefined, "USDC"), "solana");
  assert.equal(claimLinksInitialChain(undefined, null), "solana");
  assert.equal(claimLinksInitialChain(undefined, undefined), "solana");
});

test("route and page wiring: allowlist in, initialChain down, canonical plain", () => {
  assert.match(route, /claimLinksChainFromSearch\(search\) \? \{ chain: claimLinksChainFromSearch\(search\) \} : \{\}/);
  assert.match(route, /chain: search\.chain,/);
  assert.match(route, /<ClaimLinksPage initialChain=\{search\.chain === "eth" \? "ethereum" : search\.chain === "bnb" \? "bnb" : search\.chain === "btc" \? "btc" : undefined\} \/>/);
  assert.match(route, /links: \[\{ rel: "canonical", href: `\$\{SITE\}\/claim-links` \}\]/);
  assert.ok(!route.includes("${search.chain}"), "chain value itself is never interpolated");
  assert.match(page, /export default function ClaimLinksPage\(\{ initialChain \}/);
  assert.match(page, /claimLinksInitialChain\(initialChain === "ethereum" \? "eth" : initialChain === "bnb" \? "bnb" : initialChain === "btc" \? "btc" : undefined, claimLinkToken\)/);
  // Request hashes override the deep link both ways.
  assert.match(page, /setEthRequestFrom\(ethDecoded\.request\);\s+setClaimChain\("ethereum"\)/);
  assert.match(page, /setBnbRequestFrom\(bnbDecoded\.request\);\s+setClaimChain\("bnb"\)/);
  assert.match(page, /setBtcRequestFrom\(btcDecoded\.request\);\s+setClaimChain\("btc"\)/);
  assert.match(page, /setRequestFrom\(decoded\.request\);\s+setClaimChain\("solana"\)/);
  // More-view mount unchanged: no prop, plain Solana default.
  assert.match(moreView, /<ClaimLinksPage \/>/);
});
