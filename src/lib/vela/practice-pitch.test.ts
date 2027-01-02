// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PRACTICE_BUY_COPY,
  PRACTICE_CLAIM_HONESTY,
  PRACTICE_CLAIM_SOL,
  PRACTICE_ONBOARDING_CHIPS,
  PRACTICE_STRIP,
  PRACTICE_SWAP_SUBTITLE,
  isPracticeReturn,
  practiceBuyScreen,
  practiceChartAllowed,
  practiceClaimLink,
  practiceClaimNext,
  practiceCoinSheetBalances,
} from "./practice-pitch.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const practiceClaim = read("../../components/vela/practice-claim.tsx");
const more = read("../../components/vela/more-view.tsx");
const swap = read("../../components/vela/swap-view.tsx");
const market = read("../../components/vela/market-view.tsx");
const home = read("../../components/vela/home.tsx");
const app = read("../../components/vela/app.tsx");
const store = read("./store.ts");
const onboarding = read("../../components/vela/onboarding.tsx");
const walletsSheet = read("../../components/vela/wallets-sheet.tsx");
const pitch = read("./practice-pitch.ts");
const coinbaseBuy = read("../../components/vela/coinbase-buy.tsx");

describe("Practice claim is simulated only", () => {
  it("link carries no fragment or secret", () => {
    const link = practiceClaimLink("https://app.solportalwallet.com/");
    assert.equal(link, "https://app.solportalwallet.com/claim-links?practice=1");
    assert.ok(!link.includes("#"));
  });

  it("state machine: seal, then claim or take-back, terminal both ways", () => {
    assert.equal(practiceClaimNext("ready", "seal"), "sealed");
    assert.equal(practiceClaimNext("sealed", "claim"), "claimed");
    assert.equal(practiceClaimNext("sealed", "take-back"), "taken-back");
    assert.equal(practiceClaimNext("claimed", "take-back"), "claimed");
    assert.equal(practiceClaimNext("taken-back", "claim"), "taken-back");
    assert.equal(practiceClaimNext("ready", "claim"), "ready");
    assert.equal(practiceClaimNext("claimed", "again"), "ready");
  });

  it("honesty copy names bearer risk, cap, fee, private DM, no real money", () => {
    for (const words of ["anyone with the link", "0.5 SOL", "0.5% fee on top", "private DM", "no real money"])
      assert.ok(PRACTICE_CLAIM_HONESTY.includes(words), words);
  });

  it("practice claim component never touches a signer or server", () => {
    assert.doesNotMatch(practiceClaim, /fetch\(|keypair|claim-client|\/api\/|from "@\/lib\/vela\/mainnet/);
    assert.match(practiceClaim, /Copy PRACTICE link/);
    assert.match(practiceClaim, /CLAIM_LINKS_SOLOMON_DATA_URL/);
    // More routes Practice to the demo and mainnet to the real page.
    assert.match(more, /network === "sandbox"[\s\S]*PracticeClaimPage/);
    assert.match(more, /<ClaimLinksPage \/>/);
  });
});

describe("Practice charts", () => {
  it("chart allowed only for a web Practice wallet, never Telegram/watch", () => {
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: true, watching: false }), true);
    assert.equal(practiceChartAllowed({ telegram: true, network: "sandbox", hasPracticeWallet: true, watching: false }), false);
    assert.equal(practiceChartAllowed({ telegram: false, network: "mainnet", hasPracticeWallet: true, watching: false }), false);
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: false, watching: false }), false);
    assert.equal(practiceChartAllowed({ telegram: false, network: "sandbox", hasPracticeWallet: true, watching: true }), false);
  });

  it("swap and market wire the practice gate; mainnet paths stay", () => {
    assert.match(swap, /practiceChartAllowed/);
    assert.match(swap, /onMainnet \|\| practiceChartAllowed/);
    assert.match(swap, /provenCoinSheetBalances/);
    assert.match(market, /marketCreditedDoorAllowed/);
    assert.match(market, /practiceCoinSheetBalances/);
  });

  it("practice balances by exact mint, unknown mint is an honest 0", () => {
    const balances = practiceCoinSheetBalances({
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      solMint: "So11111111111111111111111111111111111111112",
      holdings: { SOL: 18.42, USDC: 2450 },
      symbolForMint: (mint) => (mint.startsWith("EPj") ? "USDC" : null),
    });
    assert.deepEqual(balances, { coin: 2450, sol: 18.42 });
    const unknown = practiceCoinSheetBalances({
      mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      solMint: "So11111111111111111111111111111111111111112",
      holdings: { SOL: 1 },
      symbolForMint: () => null,
    });
    assert.deepEqual(unknown, { coin: 0, sol: 1 });
  });
});

describe("Practice swap has no cap (Joe 2026-12-22); mainnet cap stays", () => {
  it("subtitle states practice funds and simulated fee, no limit", () => {
    assert.equal(PRACTICE_SWAP_SUBTITLE, "Practice swaps · practice funds · 0.85% fee simulated, not collected");
    assert.match(swap, /PRACTICE_SWAP_SUBTITLE/);
  });

  it("no practice cap symbols remain in the pitch rules or swap view", () => {
    assert.doesNotMatch(pitch, /PRACTICE_SWAP_CAP_SOL|PRACTICE_CLAIM_CAP_SOL|practiceSwapOverCap/);
    assert.doesNotMatch(swap, /practiceOverCap|practiceSwapOverCap|Over the practice limit/);
  });

  it("mainnet swap cap and balance bound stay wired (pill flip re-blocks)", () => {
    assert.match(swap, /const overCapIn = onMainnet && solInputOverCap\(inTok\.mint, rawIn\)/);
    assert.match(swap, /OVER_SWAP_CAP_MESSAGE/);
    assert.match(swap, /up to \$\{MAINNET_SWAP_CAP_SOL\} SOL per swap/);
    assert.match(swap, /const tooMuch = amountIn > balance/);
  });

  it("practice claim stays the fixed 0.1 SOL demo amount", () => {
    assert.equal(PRACTICE_CLAIM_SOL, 0.1);
  });
});

describe("Practice Buy (Option A)", () => {
  it("sandbox never reaches a partner or Coinbase session", () => {
    assert.equal(practiceBuyScreen("sandbox"), "practice");
    assert.equal(practiceBuyScreen("mainnet"), "mainnet");
    assert.doesNotMatch(more, /openMoonPay|openTransak|DevnetBuyPage|test card/i);
    const practiceBuy = more.slice(more.indexOf("function PracticeBuyPage"), more.indexOf("function BuyComingSoon"));
    assert.doesNotMatch(practiceBuy, /fetch\(|coinbase-session|CoinbaseBuyPage/);
    assert.match(more, /function MainnetBuyPage[\s\S]*useCoinbaseStaging/);
  });

  it("copy is honest: live only on mainnet, Practice opens nothing", () => {
    assert.equal(
      PRACTICE_BUY_COPY.body,
      "This is live only on mainnet. Nothing here in Practice opens a checkout, takes a card, or moves real money.",
    );
    assert.equal(
      PRACTICE_BUY_COPY.detail,
      "In Practice you already have practice funds — swap, check a coin, or seal a practice claim link instead. To buy SOL with a card, switch to your Mainnet Wallet.",
    );
    const practiceBuy = more.slice(more.indexOf("function PracticeBuyPage"), more.indexOf("function BuyComingSoon"));
    assert.match(practiceBuy, /Coinbase card buy is live only on mainnet/);
    // Drawer tile (2027-01-02): Coinbase named only on mainnet, Practice buy in Practice.
    assert.match(more, /title="Buy SOL" subtitle=\{onMainnet \? "with Coinbase" : "Practice buy"\}/);
    for (const src of [PRACTICE_BUY_COPY.body, PRACTICE_BUY_COPY.detail, practiceBuy]) {
      assert.doesNotMatch(src, /not live|staging is in review|filled in|prefill/i);
    }
  });

  it("mainnet Buy labels Coinbase and never promises a filled-in amount", () => {
    assert.match(coinbaseBuy, /Buy SOL with Coinbase/);
    assert.match(
      coinbaseBuy,
      /Pick an amount here, then continue to Coinbase checkout\. Coinbase shows the final amount and limits there\./,
    );
    assert.match(coinbaseBuy, /continue to Coinbase checkout, where Coinbase shows the final amount and limits/);
    assert.doesNotMatch(coinbaseBuy, /filled in|prefill/i);
    const fallback = more.slice(more.indexOf("function BuyComingSoon"), more.indexOf("function SitesPage"));
    assert.match(fallback, /Buy SOL with Coinbase/);
    assert.doesNotMatch(fallback, /not live|staging is in review|filled in|prefill/i);
  });
});

describe("Practice shell, reset and stale copy guards", () => {
  it("strip on every Practice screen; no backup nudge on Practice Home", () => {
    assert.match(PRACTICE_STRIP, /DEMO · PRACTICE/);
    assert.match(app, /practice-strip/);
    assert.match(app, /net\.network === "sandbox"/);
    assert.doesNotMatch(home, /BackupNudge/);
    assert.match(home, /PracticeClaimBanner/);
    assert.match(home, /<HomeBanners\s+practice\s+leadingSlide=/);
  });

  it("reset keeps the wallet, restores demo state, clears banner dismissals", () => {
    assert.match(store, /resetDemoForRecording/);
    assert.match(store, /freshSnapshot\(Date\.now\(\)\)/);
    assert.match(more, /Reset demo for recording/);
    assert.match(store, /PRACTICE_BANNER_DISMISS_KEYS/);
    const resetStart = store.indexOf("      resetDemoForRecording: () => {");
    const reset = store.slice(resetStart, store.indexOf("openDapp:", resetStart));
    assert.doesNotMatch(reset, /wallet: null|wallet\.phrase|backedUp:/);
    assert.match(reset, /practiceClaimPhase: "ready"/);
  });

  it("stale Practice rows and copy are gone from the pitch surfaces", () => {
    for (const src of [more, swap]) {
      assert.doesNotMatch(src, /Daily rewards|fees are off|Free trade/);
    }
    assert.doesNotMatch(more, /title="Revenue"|RevenuePage|RewardsPage/);
    assert.doesNotMatch(more, /Practice mode \(test SOL\)|Card, test mode/);
  });

  it("onboarding chips are current surfaces; practice return marker is exact", () => {
    assert.deepEqual([...PRACTICE_ONBOARDING_CHIPS], ["Claim Links", "Token Check + charts", "Incinerator", "Swap quote"]);
    assert.equal(isPracticeReturn("?from=practice"), true);
    assert.equal(isPracticeReturn("?from=mainnet"), false);
    assert.equal(isPracticeReturn(""), false);
  });
});

describe("Practice creation skips the phrase (Joe 2026-12-22)", () => {
  it("onboarding Start demo creates directly: no backup prompt, phrase, or verify step", () => {
    assert.match(onboarding, /finish\("seed", generatePhrase\(\), false\)/);
    assert.match(onboarding, /No recovery phrase needed/);
    assert.doesNotMatch(onboarding, /BackupPrompt|step === "safe"|step === "phrase"|step === "verify"/);
  });

  it("Add wallet Create creates directly: no phrase display or verify quiz", () => {
    assert.match(walletsSheet, /createWallet\("seed", generatePhrase\(\), name, false\)/);
    assert.match(walletsSheet, /Practice wallet created\. No phrase needed\./);
    assert.doesNotMatch(walletsSheet, /Verify phrase|Your recovery phrase|buildQuiz|step === "phrase"|step === "verify"/);
  });

  it("mainnet doors stay: real wallet setup and encrypted import note untouched", () => {
    assert.match(onboarding, /choose-mainnet/);
    assert.match(onboarding, /MainnetPage/);
    assert.match(walletsSheet, /RealKeyNote/);
    assert.match(walletsSheet, /Mainnet Wallet \(encrypted\)/);
    // Importing practice words is still the user's explicit choice, with its warning.
    assert.match(walletsSheet, /Do not paste a real recovery phrase/);
    assert.match(onboarding, /Import practice words/);
  });
});
