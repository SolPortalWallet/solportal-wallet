// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  incineratorBackRoute,
  isTelegramMode,
  isTonExplorerUrl,
  moreRouteAllowed,
  outboundLinkAllowed,
  sheetAllowed,
  telegramPrivateKeyWallet,
  telegramVisibility,
  tonWalletState,
  visibleTab,
  walletActivationNavigation,
  walletSwitcherNavigation,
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
  "survivalRadar",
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
  "collectibles",
  "watch",
  "support",
  "revenue",
  "rewards",
  "claim-links",
  "invite",
];

describe("telegram mode visibility", () => {
  it("outside Telegram: every tab and feature shows, no TON home or Assets entry, read-only TON tools secondary", () => {
    const v = telegramVisibility(false);
    assert.deepEqual([...v.tabs], ["home", "market", "swap", "explore", "more"]);
    assert.equal(v.tonHome, false);
    assert.equal(v.assetsEntry, false);
    assert.equal(v.tonHomeBanners, false);
    // Existing read-only TON routes show secondary in web More; contacts
    // stay Telegram-only (their route is refused on web).
    assert.equal(v.jettonCheck, true);
    assert.equal(v.tonContacts, false);
    assert.equal(v.tonClaimGram, false);
    assert.equal(v.tonNfts, true);
    assert.equal(v.tonXray, true);
    for (const k of FLAGS) assert.equal(v[k], true, k);
    // Every key is pinned here, so a new flag can't silently change the web app.
    assert.deepEqual(Object.keys(v).sort(), [...FLAGS, "tabs", "tonHome", "tonHomeBanners", "assetsEntry", "jettonCheck", "tonContacts", "tonClaimGram", "tonNfts", "tonXray"].sort());
  });

  it("outside Telegram every More page opens as before, Assets doesn't exist, and every link out is allowed", () => {
    for (const r of ALL_ROUTES) assert.equal(moreRouteAllowed(r, false), true, r);
    assert.equal(moreRouteAllowed("assets", false), false);
    assert.equal(moreRouteAllowed("solana-market", false), false);
    assert.equal(moreRouteAllowed("ton-contacts", false), false);
    assert.equal(moreRouteAllowed("tg-claim-gram", false), false);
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
    assert.equal(v.jettonCheck, true);
    assert.equal(v.tonContacts, true);
    assert.equal(v.tonClaimGram, true);
    assert.equal(v.tonNfts, true);
    assert.equal(v.tonXray, true);
    assert.ok(!v.tabs.includes("swap") && !v.tabs.includes("explore"));
  });

  it("inside Telegram the in-app Solana features are on: wallet, SOL → GRAM, swap, stake, cleanup, X-ray, Token Check, Survival Radar", () => {
    const v = telegramVisibility(true);
    for (const k of ["solanaWallet", "solToTon", "solanaSwap", "solanaStake", "solanaCleanup", "xray", "tokenCheck", "survivalRadar"] as const) {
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
    const allowed: MoreRoute[] = ["root", "assets", "solana-market", "mainnet", "incinerator", "stake", "security", "support", "ton-contacts", "tg-claim-gram"];
    for (const r of allowed) assert.equal(moreRouteAllowed(r, true), true, r);
    // Not a denylist: pages outside the allowlist stay shut even when nothing names them as hidden.
    for (const r of ALL_ROUTES.filter((route) => !allowed.includes(route))) assert.equal(moreRouteAllowed(r, true), false, r);
    for (const r of ["devnet", "activity", "buy", "sites", "pro", "collectibles", "watch", "revenue", "rewards", "claim-links", "invite"] as const) {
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

  it("private-key wallet in Telegram: activating it lands on TON Home, never the Solana screen; phrase and web stay put", () => {
    assert.equal(telegramPrivateKeyWallet(true, "secretKey"), true);
    assert.equal(telegramPrivateKeyWallet(true, "mnemonic"), false);
    assert.equal(telegramPrivateKeyWallet(false, "secretKey"), false);
    assert.deepEqual(walletActivationNavigation(true, "secretKey"), { tab: "home", more: "root" });
    assert.equal(walletActivationNavigation(true, "mnemonic"), null, "phrase wallet in Telegram unchanged");
    assert.equal(walletActivationNavigation(false, "secretKey"), null, "web unchanged");
    assert.equal(walletActivationNavigation(false, "mnemonic"), null);
  });

  it("private-key wiring: switch and save use the rule, TON unavailable comes first, phrase add is phrase-only", () => {
    const page = readFileSync(new URL("../../components/vela/mainnet-page.tsx", import.meta.url), "utf8");
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const switcher = readFileSync(new URL("../../components/vela/mainnet-wallet-switcher.tsx", import.meta.url), "utf8");
    // Switcher and both save paths (first wallet, added wallet) go through the one rule.
    assert.match(switcher, /walletSwitcherNavigation\(telegram, target\.kind, fromTonHome\)/);
    assert.equal(page.match(/landAfterActivation\(secret\.kind\)/g)?.length, 2);
    // Reached on purpose through Assets, TON unavailable is drawn before the Solana card,
    // with Solana labelled as the secondary section.
    assert.ok(page.indexOf('data-testid="ton-unavailable"') < page.indexOf("<BalanceCard"));
    assert.match(page, /<SectionLabel>Solana wallet<\/SectionLabel>/);
    // Phrase-only add reuses the TON first run's forcing (no private-key tab or import
    // mode inside it, a non-mnemonic secret is refused on save), and lands on TON Home.
    // Its clear private-key entry leaves for the regular flow, pinned below.
    assert.match(page, /const tonFirstRun = \(tonFirst && !adding\) \|\| phraseOnly;/);
    assert.match(page, /if \(tonFirstRun && secret\.kind !== "mnemonic"\) return;/);
    // TON Home: clear unavailable state with switch and phrase-wallet actions, no card,
    // address, balance or graph for a wallet with no phrase (the ready branch owns those).
    assert.match(home, /TON unavailable for this wallet/);
    assert.match(home, /data-testid="ton-no-phrase-switch"/);
    assert.match(home, /requestPhraseWallet\(\);/);
    assert.ok(home.indexOf('state === "no-phrase"') < home.indexOf("<BalanceCard"));
  });

  it("phrase-only add: clear Import private key entry leaves for the one existing flow; first run unchanged", () => {
    const page = readFileSync(new URL("../../components/vela/mainnet-page.tsx", import.meta.url), "utf8");
    // Adding a phrase wallet only, and only when the parent offers the hand-off: the
    // Telegram first run (mode "first", and tonFirst withholds the callback) and the
    // regular/web add never render a second entry.
    assert.match(page, /adding && phraseOnly && onImportPrivateKey \? \(/);
    assert.match(page, /onImportPrivateKey=\{\s*tonFirst\s*\? undefined/);
    assert.equal(page.match(/data-testid="phrase-only-import-private-key"/g)?.length, 1);
    assert.match(page, /A private-key wallet is Solana only\. It has no TON address\./);
    // Shown on the choice screen and under the phrase field itself, so a key pasted
    // into the phrase box is pointed at the button, not a tab this screen lacks.
    assert.match(page, /\{privateKeyEntry\}\s*\{cancelOut \?/);
    assert.match(page, /\{privateKeyEntry \? <div className="mt-3">\{privateKeyEntry\}<\/div> : null\}/);
    assert.match(page, /That looks like a private key\. Use Import private key below\./);
    // Anything typed is dropped before leaving, never carried into the other flow.
    assert.match(page, /onClick=\{\(\) => \{\s*reset\(\);\s*onImportPrivateKey\(\);\s*\}\}/);
    // The hand-off only swaps which Setup is open: the regular add at its existing
    // private-key start (same parse, confirm, encryption and save), with the TON
    // Home return flag untouched, so save/cancel still return there and a private-key
    // save elsewhere in Telegram still lands on TON unavailable.
    assert.match(page, /setAddingPhrase\(false\);\s*setAdding\("key"\);/);
    assert.equal(page.match(/parseImportAs\(secretInput, importMode\)/g)?.length, 1, "one import implementation");
    assert.equal(page.match(/if \(addReturnHome\) returnToTonHome\(\);/g)?.length, 3);
    assert.match(page, /else landAfterActivation\(secret\.kind\);/);
    // The forced-phrase flow itself is not relaxed: phrase mode and mnemonic-only save.
    assert.match(page, /const importMode: ImportMode = tonFirstRun \? "phrase" : pickedImportMode;/);
    assert.match(page, /if \(tonFirstRun && secret\.kind !== "mnemonic"\) return;/);
  });

  it("TON Home switcher: both directions stay on TON Home; elsewhere and the web are unchanged", () => {
    assert.deepEqual(walletSwitcherNavigation(true, "secretKey", true), { tab: "home", more: "root" }, "phrase to private key: TON unavailable on Home");
    assert.deepEqual(walletSwitcherNavigation(true, "mnemonic", true), { tab: "home", more: "root" }, "private key to phrase: TON on Home");
    assert.deepEqual(walletSwitcherNavigation(true, "secretKey", false), { tab: "home", more: "root" }, "#193 Solana-screen pick unchanged");
    assert.equal(walletSwitcherNavigation(true, "mnemonic", false), null, "phrase pick on the Solana screen stays put");
    assert.equal(walletSwitcherNavigation(false, "secretKey", true), null, "web unchanged");
    assert.equal(walletSwitcherNavigation(false, "mnemonic", false), null);
  });

  it("TON Home switcher wiring: name tap and Switch wallet open the sheet in place, close navigates nowhere, web card unchanged", () => {
    const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
    const switcher = readFileSync(new URL("../../components/vela/mainnet-wallet-switcher.tsx", import.meta.url), "utf8");
    const page = readFileSync(new URL("../../components/vela/mainnet-page.tsx", import.meta.url), "utf8");
    const web = readFileSync(new URL("../../components/vela/mainnet-home.tsx", import.meta.url), "utf8");
    // The dropdown tap and the private-key state's Switch wallet only open the sheet;
    // the Solana route is left to the deliberate add hand-offs.
    assert.match(home, /label: "Switch wallet", onClick: \(\) => setSwitching\(true\)/);
    assert.match(home, /data-testid="ton-no-phrase-switch" onClick=\{\(\) => setSwitching\(true\)\}/);
    assert.doesNotMatch(home, /label: "(Manage|Switch) wallets?", onClick: \(\) => setMore/);
    assert.match(home, /<TonHomeWalletSwitcherSheet/);
    assert.match(home, /onClose=\{\(\) => setSwitching\(false\)\}/);
    // One shared switcher and keyring call; the sheet is its menu, closing on any pick.
    assert.match(switcher, /void switchWallet\(id\)/);
    assert.match(switcher, /<WalletSwitcher variant="menu" fromTonHome/);
    assert.match(switcher, /onDone=\{onClose\}/);
    assert.match(page, /import \{ WalletSwitcher \} from "@\/components\/vela\/mainnet-wallet-switcher";/);
    // Add from the sheet opens the add flow itself and returns home on save or cancel.
    assert.match(home, /requestTonHomeAddWallet\(\);/);
    assert.match(page, /takeTonHomeAddWalletRequest\(\)/);
    assert.equal(page.match(/if \(addReturnHome\) returnToTonHome\(\);/g)?.length, 3);
    // Web regression: its balance card still opens the Mainnet Wallet page.
    assert.match(web, /label: "Open Mainnet Wallet", onClick: \(\) => setMore\("mainnet"\)/);
  });

  it("Survival Radar wiring: web Solana settings and Telegram Tools for Solana only, with its engraved art", () => {
    const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
    const assets = readFileSync(new URL("../../components/vela/telegram-assets.tsx", import.meta.url), "utf8");
    const ui = readFileSync(new URL("../../components/vela/more-ui.tsx", import.meta.url), "utf8");
    const art = readFileSync(new URL("../../../public/more-art/survival-radar.svg", import.meta.url), "utf8");
    // Beside Token Check on the web; withheld from Telegram's TON-first More root,
    // where the same row lives one level down in the secondary Solana tools.
    assert.match(more, /show\.survivalRadar && !telegram/);
    assert.equal(more.match(/window\.location\.assign\("\/survival-radar"\)/g)?.length, 1);
    assert.match(assets, /show\.survivalRadar/);
    assert.equal(assets.match(/window\.location\.assign\("\/survival-radar"\)/g)?.length, 1);
    assert.match(more, /art="survival-radar\.svg" icon=\{Radar\} title="Survival Radar" subtitle="See how many liquidity pools survive"/);
    assert.match(assets, /art="survival-radar\.svg" icon=\{Radar\} tone="gold" title="Survival Radar" subtitle="See how many liquidity pools survive"/);
    // Bare art names keep meaning .webp; an explicit extension is honoured.
    assert.match(ui, /art\.includes\("\."\) \? art : `\$\{art\}\.webp`/);
    assert.match(art, /^<svg[^>]*><image[^>]*href="data:image\/webp;base64,/);
  });

  it("Incinerator back: Tools for Solana in Telegram, the Mainnet Wallet on web", () => {
    // Phone bug 2026-12-13: back from Telegram cleanup landed on the full
    // Solana wallet screen. The tools list is its Telegram home, and that
    // list still offers the Solana wallet on purpose (private key too).
    assert.equal(incineratorBackRoute(true), "assets");
    assert.equal(incineratorBackRoute(false), "mainnet", "web unchanged");
    assert.equal(moreRouteAllowed(incineratorBackRoute(true), true), true);
    const more = readFileSync(new URL("../../components/vela/more-view.tsx", import.meta.url), "utf8");
    const page = more.slice(more.indexOf("function IncineratorPage()"), more.indexOf("function ActivityPage()"));
    assert.match(page, /onBack=\{\(\) => setMore\(incineratorBackRoute\(telegram\)\)\}/);
    assert.doesNotMatch(page, /setMore\("mainnet"\)/);
    // Sibling check: Solana Market already returns to the same list, and
    // Stake's shared shell defaults to More root, not the Solana wallet.
    const market = readFileSync(new URL("../../components/vela/telegram-market.tsx", import.meta.url), "utf8");
    assert.match(market, /<PageBar title="Solana Market" onBack=\{\(\) => setMore\("assets"\)\} \/>/);
  });

  it("isTelegramMode is false without a window (SSR / node)", () => {
    assert.equal(isTelegramMode(), false);
  });
});
