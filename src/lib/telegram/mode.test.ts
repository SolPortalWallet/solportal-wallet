// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isTelegramMode,
  isTonExplorerUrl,
  moreRouteAllowed,
  outboundLinkAllowed,
  sheetAllowed,
  telegramVisibility,
  tonWalletState,
  visibleTab,
  type Visibility,
} from "./mode.ts";
import type { MoreRoute, Sheet } from "@/lib/vela/store";

const FLAGS = [
  "solanaHome",
  "homeBanners",
  "dappConnections",
  "externalWallets",
  "solanaWallet",
  "solanaSwap",
  "solToTon",
  "solanaCleanup",
  "externalIncinerator",
  "xray",
  "tokenCheck",
  "solanaStake",
  "buy",
  "invite",
  "solanaExtras",
  "practiceMode",
  "outboundLinks",
] as const satisfies ReadonlyArray<keyof Visibility>;

const ALL_ROUTES: MoreRoute[] = [
  "root",
  "devnet",
  "mainnet",
  "incinerator",
  "activity",
  "stake",
  "buy",
  "sites",
  "pro",
  "security",
  "blueprint",
  "collectibles",
  "watch",
  "support",
  "revenue",
  "rewards",
  "claim-links",
  "invite",
];

describe("telegram mode visibility", () => {
  it("outside Telegram the web app is unchanged: every tab and feature shows, no TON home, no Assets entry", () => {
    const v = telegramVisibility(false);
    assert.deepEqual([...v.tabs], ["home", "market", "swap", "explore", "more"]);
    assert.equal(v.tonHome, false);
    assert.equal(v.assetsEntry, false);
    assert.equal(v.tonHomeBanners, false);
    for (const k of FLAGS) assert.equal(v[k], true, k);
    // Every key is pinned here, so a new flag can't silently change the web app.
    assert.deepEqual(Object.keys(v).sort(), [...FLAGS, "tabs", "tonHome", "tonHomeBanners", "assetsEntry"].sort());
  });

  it("outside Telegram every More page opens as before, Assets doesn't exist, and every link out is allowed", () => {
    for (const r of ALL_ROUTES) assert.equal(moreRouteAllowed(r, false), true, r);
    assert.equal(moreRouteAllowed("assets", false), false);
    assert.equal(moreRouteAllowed("solana-market", false), false);
    for (const url of ["https://solscan.io/tx/abc", "https://jup.ag/swap/SOL-USDC", "https://etherscan.io/address/0x1", "https://x.com/intent/post"]) {
      assert.equal(outboundLinkAllowed(url, false), true, url);
    }
  });

  it("inside Telegram: TON-first Home, Home + Market + More tabs, and an Assets entry to the in-app Solana section", () => {
    const v = telegramVisibility(true);
    assert.deepEqual([...v.tabs], ["home", "market", "more"]);
    assert.equal(v.tonHome, true);
    assert.equal(v.solanaHome, false);
    assert.equal(v.assetsEntry, true);
    assert.ok(!v.tabs.includes("swap") && !v.tabs.includes("explore"));
  });

  it("inside Telegram the in-app Solana features are on: wallet, SOL → TON, swap, stake, cleanup, X-ray, Token Check", () => {
    const v = telegramVisibility(true);
    for (const k of ["solanaWallet", "solToTon", "solanaSwap", "solanaStake", "solanaCleanup", "xray", "tokenCheck"] as const) {
      assert.equal(v[k], true, k);
    }
  });

  it("inside Telegram dapps, outside wallets, promos, Buy, Invite, extras, practice and links out stay hidden", () => {
    const v = telegramVisibility(true);
    for (const k of ["homeBanners", "dappConnections", "externalWallets", "externalIncinerator", "buy", "invite", "solanaExtras", "practiceMode", "outboundLinks"] as const) {
      assert.equal(v[k], false, k);
    }
  });

  it("tabs: Explore falls back to Home in Telegram; Market is the TON-first screen; Swap opens from Assets, not a tab", () => {
    assert.equal(visibleTab("explore", true), "home");
    assert.equal(visibleTab("market", true), "market");
    assert.equal(visibleTab("swap", true), "swap");
    assert.equal(visibleTab("more", true), "more");
    assert.equal(visibleTab("home", true), "home");
    for (const t of ["home", "market", "swap", "explore", "more"] as const) assert.equal(visibleTab(t, false), t);
  });

  it("More pages in Telegram: only the allowlist opens, every other route is refused", () => {
    const allowed: MoreRoute[] = ["root", "assets", "solana-market", "mainnet", "incinerator", "stake", "security", "support"];
    for (const r of allowed) assert.equal(moreRouteAllowed(r, true), true, r);
    // Not a denylist: pages outside the allowlist stay shut even when nothing names them as hidden.
    for (const r of ALL_ROUTES.filter((route) => !allowed.includes(route))) assert.equal(moreRouteAllowed(r, true), false, r);
    for (const r of ["devnet", "activity", "buy", "sites", "pro", "blueprint", "collectibles", "watch", "revenue", "rewards", "claim-links", "invite"] as const) {
      assert.equal(moreRouteAllowed(r, true), false, r);
    }
  });

  it("sheets in Telegram: only Card style opens; outside Telegram every sheet is unchanged", () => {
    const sheets: Sheet[] = [
      null,
      { kind: "card-skin" },
      { kind: "send" },
      { kind: "receive" },
      { kind: "url" },
      { kind: "wallets" },
      { kind: "add-wallet" },
      { kind: "backup" },
      { kind: "nft", id: "nft-1" },
      { kind: "connect", dappId: "dapp-1", next: null },
      { kind: "asset", token: { symbol: "SOL", name: "Solana", mint: "mint-1", decimals: 9, priceUsd: null }, amount: 1 },
    ];
    for (const sheet of sheets) assert.equal(sheetAllowed(sheet, false), true, sheet?.kind ?? "null");
    assert.equal(sheetAllowed(null, true), true, "no sheet is always fine");
    assert.equal(sheetAllowed({ kind: "card-skin" }, true), true);
    for (const sheet of sheets.slice(2)) assert.equal(sheetAllowed(sheet, true), false, sheet?.kind);
  });

  it("TON wallet state: a phrase wallet is ready, a locked one stays locked, a private-key one has no phrase", () => {
    assert.equal(tonWalletState("ok"), "ready");
    assert.equal(tonWalletState("locked"), "locked");
    assert.equal(tonWalletState("no-phrase"), "no-phrase");
    assert.equal(tonWalletState(null), "loading");
    assert.equal(tonWalletState(undefined), "loading");
  });

  it("links out in Telegram: Solana explorers, jup.ag, other chains' explorers and X are blocked; TON explorers open", () => {
    for (const url of [
      "https://solscan.io/tx/abc",
      "https://explorer.solana.com/tx/abc",
      "https://jup.ag/swap/SOL-USDC",
      "https://etherscan.io/address/0x1",
      "https://mempool.space/address/bc1q",
      "https://x.com/intent/post",
      "not a url",
    ]) {
      assert.equal(outboundLinkAllowed(url, true), false, url);
    }
    assert.equal(outboundLinkAllowed("https://tonviewer.com/transaction/abc", true), true);
    assert.equal(outboundLinkAllowed("https://tonscan.org/tx/abc", true), true);
    assert.equal(isTonExplorerUrl("https://tonviewer.com.evil.example/x"), false);
  });

  it("isTelegramMode is false without a window (SSR / node)", () => {
    assert.equal(isTelegramMode(), false);
  });
});
