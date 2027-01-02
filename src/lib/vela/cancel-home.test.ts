// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

// Joe, 2026-12-22: "Why doesn't it redirect to home if u cancel instead of
// that black screen" / "On all of them". Sheets and flow pages used to close
// to whatever scrolled screen was underneath (the shell scroll never reset),
// so Cancel could land on a mostly-black scrolled page. The rule now: every
// flow-level Cancel / Close / Back / backdrop dismiss lands on Home at the
// top, from every surface, in Practice and mainnet. Sub-step dismissals
// (token picker, chart details, Back inside a confirm) still return to their
// parent flow — they never stranded anyone on a blank screen. A cancel never
// signs, sends, credits or debits, and mid-signing closes stay fail-closed.

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => (memory.has(key) ? memory.get(key)! : null),
    setItem: (key: string, value: string) => memory.set(key, String(value)),
    removeItem: (key: string) => memory.delete(key),
    clear: () => memory.clear(),
    key: (index: number) => [...memory.keys()][index] ?? null,
    get length() {
      return memory.size;
    },
  },
  configurable: true,
});

const { useVela, cancelHomeState } = await import("./store.ts");
const { destinationForTarget } = await import("./xchain-targets.ts");

const PHRASE = "amber anchor apple arch armor atlas atom august basin beach birch blade".split(" ");

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

afterEach(() => {
  useVela.getState().resetWallet();
  useVela.setState({ toast: null, browser: null, sheet: null, xchainTarget: null, practiceXchainTarget: null, mainnetAction: null, swapPrefill: null });
  memory.clear();
});

describe("cancel returns Home", () => {
  it("the pure cancel state is Home, root, and every overlay intent cleared", () => {
    assert.deepEqual(cancelHomeState(7), {
      tab: "home",
      more: "root",
      sheet: null,
      browser: null,
      xchainTarget: null,
      xchainReturn: null,
      xchainDirection: null,
      practiceXchainTarget: null,
      practiceXchainReverse: false,
      mainnetAction: null,
      mainnetReceiveChain: null,
      mainnetReceiveCoin: null,
      mainnetEthSwap: null,
      claimLinkToken: null,
      mainnetSendMint: null,
      swapPrefill: null,
      homeResetSeq: 7,
    });
  });

  it("cancel from every tab and open intent lands Home and moves no money", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const ton = destinationForTarget("ton.ton");
    const surfaces = [
      () => useVela.setState({ tab: "swap", sheet: { kind: "send" } }),
      () => useVela.getState().openXchain(ton, "market", "ton_to_sol"),
      () => useVela.setState({ tab: "market", practiceXchainTarget: ton }),
      () => useVela.setState({ tab: "more", more: "claim-links", mainnetAction: "send" }),
      () => useVela.setState({ tab: "explore", browser: { dappId: "external", url: "https://example.com/", stage: "gate", bridge: false } }),
      () => useVela.setState({ tab: "more", more: "incinerator", swapPrefill: { input: "SOL", output: "USDC" } }),
    ];
    for (const open of surfaces) {
      open();
      const before = useVela.getState();
      const holdings = { ...before.holdings };
      const practice = { ...before.practiceChainHoldings };
      const activity = before.activity.length;
      const seq = before.homeResetSeq;
      useVela.getState().cancelToHome();
      const after = useVela.getState();
      assert.equal(after.tab, "home");
      assert.equal(after.more, "root");
      assert.equal(after.sheet, null);
      assert.equal(after.browser, null);
      assert.equal(after.xchainTarget, null);
      assert.equal(after.xchainReturn, null);
      assert.equal(after.xchainDirection, null);
      assert.equal(after.practiceXchainTarget, null);
      assert.equal(after.practiceXchainReverse, false);
      assert.equal(after.mainnetAction, null);
      assert.equal(after.swapPrefill, null);
      assert.equal(after.homeResetSeq, seq + 1, "each cancel re-asks the shell to scroll Home to the top");
      assert.deepEqual(after.holdings, holdings, "cancel credits and debits nothing");
      assert.deepEqual(after.practiceChainHoldings, practice, "Practice balances untouched");
      assert.equal(after.activity.length, activity, "cancel records no transaction");
      assert.equal(after.wallet?.address, before.wallet?.address);
    }
  });

  it("double cancel is the same Home landing, never a toggle back", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.setState({ tab: "more", more: "stake", sheet: { kind: "receive" } });
    useVela.getState().cancelToHome();
    useVela.getState().cancelToHome();
    const state = useVela.getState();
    assert.equal(state.tab, "home");
    assert.equal(state.more, "root");
    assert.equal(state.sheet, null);
  });

  it("rejecting a Practice sign sheet and closing the browser also land Home", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const holdings = { ...useVela.getState().holdings };
    useVela.setState({ tab: "swap" });
    useVela.getState().reject();
    assert.equal(useVela.getState().tab, "home");
    assert.equal(useVela.getState().toast, "Rejected");
    assert.deepEqual(useVela.getState().holdings, holdings);

    useVela.getState().openExternal("example.com");
    useVela.setState({ tab: "explore" });
    useVela.getState().closeBrowser();
    assert.equal(useVela.getState().tab, "home");
    assert.equal(useVela.getState().browser, null);
    assert.deepEqual(useVela.getState().holdings, holdings);
  });
});

describe("cancel wiring (source guards)", () => {
  it("the shell scrolls Home to the top on every cancel", () => {
    const app = source("../../components/vela/app.tsx");
    assert.match(app, /homeResetSeq/);
    assert.match(app, /scrollTo\(\{ top: 0/);
    // Practice cross-chain overlay: Cancel, Close and backdrop all go Home.
    assert.match(app, /label="Swap to other chains \(practice\)" surface="plain" onClose=\{cancelToHome\}/);
  });

  it("PageBar back defaults Home, and busy claim pages disable it", () => {
    assert.match(source("../../components/vela/more-ui.tsx"), /onBack \?\? cancelToHome/);
    assert.match(source("../../components/vela/claim-links-page.tsx"), /<PageBar title="Claim links"[^>]*backDisabled=\{busy !== null\}/);
    assert.match(source("../../components/vela/ton-claim-gram-page.tsx"), /backDisabled=\{busy\}/);
  });

  it("swap, stake and Incinerator confirms close Home; Market coin exit stays on Market", () => {
    const swap = source("../../components/vela/swap-view.tsx");
    assert.match(swap, /onClose=\{\(\) => \{ setPrepared\(null\); cancelToHome\(\); \}\}/);
    assert.match(swap, /label="Swap to other chains \(practice\)" surface="plain" onClose=\{closePracticeXchain\}/);
    assert.match(source("../../components/vela/mainnet-more.tsx"), /onClose=\{\(\) => \{ setPrepared\(null\); cancelToHome\(\); \}\}/);
    // Joe, 2027-01-02: coin exit returns to the same Market screen —
    // a sub-step dismissal, not a flow Cancel (market-exit-return.test.ts).
    assert.match(source("../../components/vela/market-view.tsx"), /onClose=\{\(\) => \{ setToast\(null\); setDoor\(null\); \}\}/);
    assert.doesNotMatch(source("../../components/vela/market-view.tsx"), /cancelToHome/);
    assert.match(
      source("../../components/vela/mainnet-incinerator.tsx"),
      /onClose=\{\(\) => \{\s*if \(run\.kind === "confirm" && run\.bronzeReservation\) \{\s*void releaseBronzeFreeReclaim\(address, run\.bronzeReservation\);\s*\}\s*setRun\(\{ kind: "idle" \}\);\s*cancelToHome\(\);\s*\}\}/,
    );
  });

  it("mainnet send and cross-chain closes are busy-guarded, then Home", () => {
    const page = source("../../components/vela/mainnet-page.tsx");
    assert.match(page, /const closeGram = useCallback\(\(\) => \{\s*if \(gramBusy\) return;/);
    assert.match(page, /const closeHomeSheet = useCallback\(\(\) => \{\s*if \(sendBusy\) return;/);
    assert.match(page, /onBusyChange=\{setGramBusy\}/);
    assert.match(page, /onBusyChange=\{setSendBusy\}/);
    // Creating an order or signing/sending reports busy; Cancel disables too.
    assert.match(source("../../components/vela/mainnet-sol-to-gram.tsx"), /onBusyChange\?\.\(stage\.kind === "creating" \|\| stage\.kind === "sending" \|\| reverseBusy\)/);
    assert.match(source("../../components/vela/mainnet-ton-to-sol.tsx"), /onBusyChange\?\.\(stage\.kind === "creating" \|\| stage\.kind === "sending"\)/);
  });

  it("Telegram trade and staking sheets cannot close mid-trade", () => {
    assert.match(source("../../components/vela/ton-trade-panel.tsx"), /onBusyChange\?\.\(busy !== null\)/);
    assert.match(source("../../components/vela/ton-gram-staking.tsx"), /onBusyChange\?\.\(busy !== null\)/);
    const market = source("../../components/vela/telegram-market.tsx");
    assert.match(market, /if \(tradeBusy\) return;/);
    assert.match(market, /setReadOnly\(null\); cancelToHome\(\);/);
  });

  it("TON Connect backdrop/Close cannot decline while Connecting", () => {
    const host = source("../../components/vela/ton-connect-host.tsx");
    // Decline button is disabled={busy}; the overlay backdrop/Close must be
    // guarded the same way, or a close during proof signing + session
    // persist + connect post sends a decline and still ends connected.
    assert.match(host, /<Overlay label=\{`Connect \$\{p\.manifest\.name\}`\} surface="plain" onClose=\{\(\) => \{ if \(!busy\) declineConnect\(\); \}\}>/);
    assert.doesNotMatch(host, /onClose=\{declineConnect\}/);
    assert.match(host, /function declineConnect\(\) \{\s*if \(busy\) return;/);
  });

  it("nested GRAM Send/Stake/Receive close also closes the local GRAM sheet", () => {
    const actions = source("../../components/vela/ton-gram-actions.tsx");
    // onClose is GramSheet's close (parent setReadOnly(null) + cancelToHome);
    // cancelToHome alone left the local sheet up for a second close.
    assert.match(actions, /onClose=\{\(\) => \{ setSending\(false\); onClose\(\); cancelToHome\(\); \}\}/);
    assert.match(actions, /label="Stake GRAM" surface="plain" onClose=\{\(\) => \{ if \(stakingBusy\) return; setStaking\(false\); onClose\(\); cancelToHome\(\); \}\}/);
    assert.match(actions, /label="Receive GRAM" surface="plain" onClose=\{\(\) => \{ setReceiving\(false\); onClose\(\); cancelToHome\(\); \}\}/);
    assert.doesNotMatch(actions, /set(?:Sending|Staking|Receiving)\(false\); cancelToHome\(\);/);
  });

  it("sheets close Home instead of to the scrolled page underneath", () => {
    const sheets = source("../../components/vela/sheets.tsx");
    for (const label of ["Receive", "Send", "Open link", "Connect", "Collectible"]) {
      assert.match(sheets, new RegExp(`<Overlay label="${label}" onClose=\\{cancelToHome\\}>`), label);
    }
    // Coin asset sheet exit likewise returns to its opening screen
    // (Joe, 2027-01-02); the flow sheets above still close Home.
    assert.match(source("../../components/vela/asset-sheet.tsx"), /onClose=\{\(\) => setSheet\(null\)\}/);
    assert.doesNotMatch(source("../../components/vela/asset-sheet.tsx"), /cancelToHome/);
    assert.match(source("../../components/vela/wallets-sheet.tsx"), /label="My wallets" onClose=\{cancelToHome\}/);
    assert.match(source("../../components/vela/backup.tsx"), /const close = \(\) => cancelToHome\(\);/);
  });
});
