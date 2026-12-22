// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const memory = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => (memory.has(key) ? memory.get(key)! : null),
  setItem: (key: string, value: string) => {
    memory.set(key, String(value));
  },
  removeItem: (key: string) => {
    memory.delete(key);
  },
  clear: () => memory.clear(),
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
};
Object.defineProperty(globalThis, "localStorage", {
  value: localStorageStub,
  configurable: true,
});

const { useVela } = await import("./store.ts");
const { STARTER_HOLDINGS } = await import("./tokens.ts");
const { addressFromPhrase } = await import("./crypto.ts");
type TxIntent = import("./provider.ts").TxIntent;

const PHRASE = "amber anchor apple arch armor atlas atom august basin beach birch blade".split(" ");

function swapIntent(overrides?: Partial<Extract<TxIntent, { kind: "swap" }>>): TxIntent {
  return {
    kind: "swap",
    origin: "https://solportal.wallet",
    site: "SolPortal Swap",
    verified: true,
    title: "Swap SOL for USDC",
    input: "SOL",
    output: "USDC",
    amountIn: 1,
    amountOut: 176.84,
    feeUsd: 1.52,
    networkFeeSol: 0.00005,
    effects: [
      { symbol: "SOL", delta: -1, usd: -178.42 },
      { symbol: "USDC", delta: 176.84, usd: 176.84 },
    ],
    authorities: [],
    warnings: [],
    ...overrides,
  };
}

afterEach(() => {
  useVela.getState().resetWallet();
  useVela.setState({ toast: null, lastSignature: null, browser: null, sheet: null });
  memory.clear();
});

describe("store create and approve", () => {
  it("creates a sandbox wallet from a phrase with a deterministic address", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const state = useVela.getState();
    assert.equal(state.wallet?.mode, "imported");
    assert.deepEqual(state.wallet?.phrase, PHRASE);
    assert.equal(state.wallet?.address, await addressFromPhrase(PHRASE.join(" ")));
    assert.equal(state.holdings.SOL, STARTER_HOLDINGS.SOL);
    assert.equal(state.tab, "home");
  });

  it("applies a swap only in local state and records activity", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const before = useVela.getState().holdings;
    useVela.getState().approve(swapIntent());
    const after = useVela.getState();
    assert.ok(Math.abs(after.holdings.SOL - (before.SOL - 1 - 0.00005)) < 1e-9);
    assert.ok(Math.abs(after.holdings.USDC - (before.USDC + 176.84)) < 1e-9);
    assert.equal(after.activity[0]?.kind, "swap");
    assert.match(after.activity[0]?.title ?? "", /Swapped SOL → USDC/);
    assert.equal(after.toast, "Signed in sandbox");
    assert.equal(typeof after.lastSignature, "string");
    assert.ok((after.lastSignature?.length ?? 0) > 10);
    assert.ok(after.revenue.swapFeesUsd > 0);
  });

  it("reject does not change holdings", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.getState().setSheet({ kind: "sign", intent: swapIntent() });
    const holdings = { ...useVela.getState().holdings };
    useVela.getState().reject();
    assert.deepEqual(useVela.getState().holdings, holdings);
    assert.equal(useVela.getState().sheet, null);
    assert.equal(useVela.getState().toast, "Rejected");
  });

  it("refuses to open a non-http URL in the in-app browser", () => {
    useVela.getState().openExternal("javascript:alert(1)");
    assert.equal(useVela.getState().browser, null);
    assert.match(useVela.getState().toast ?? "", /http/i);
  });

  it("applies a simulated liquid stake and unstake only in local state", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const before = useVela.getState().holdings.SOL ?? 0;
    const intent: TxIntent = {
      kind: "stake",
      origin: "https://solportal.wallet",
      site: "SolPortal Stake",
      verified: true,
      title: "Stake 1 SOL to JitoSOL",
      from: "SOL",
      to: "JitoSOL",
      amountIn: 1,
      amountOut: 0.78,
      revUsd: 0.1,
      action: "stake",
      target: "lst",
      networkFeeSol: 0.00005,
      effects: [],
      authorities: [],
      warnings: [],
    };
    useVela.getState().approve(intent);
    const mid = useVela.getState();
    assert.ok(Math.abs((mid.holdings.SOL ?? 0) - (before - 1 - 0.00005)) < 1e-9);
    assert.ok(Math.abs((mid.holdings.JitoSOL ?? 0) - (STARTER_HOLDINGS.JitoSOL + 0.78)) < 1e-9);
    assert.equal(mid.activity[0]?.kind, "stake");
    assert.match(mid.activity[0]?.detail ?? "", /Simulated/);
    useVela.getState().approve({
      ...intent,
      action: "unstake",
      title: "Unstake JitoSOL",
      from: "JitoSOL",
      to: "SOL",
      amountIn: 0.78,
      amountOut: 1,
    });
    const after = useVela.getState();
    assert.ok(Math.abs((after.holdings.JitoSOL ?? 0) - STARTER_HOLDINGS.JitoSOL) < 1e-9);
    assert.match(after.activity[0]?.title ?? "", /Unstaked/);
  });

  it("records a simulated native stake position with epoch status", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const before = useVela.getState().holdings.SOL ?? 0;
    useVela.getState().approve({
      kind: "stake",
      origin: "https://solportal.wallet",
      site: "SolPortal Stake",
      verified: true,
      title: "Stake 2 SOL natively",
      from: "SOL",
      to: "native",
      amountIn: 2,
      amountOut: 2,
      revUsd: 0,
      action: "stake",
      target: "native",
      vote: "Vote111111111111111111111111111111111111111",
      validatorName: "Test Validator",
      activationEpoch: 1095,
      networkFeeSol: 0.00005,
      effects: [],
      authorities: [],
      warnings: [],
    });
    const mid = useVela.getState();
    assert.ok(Math.abs((mid.holdings.SOL ?? 0) - (before - 2 - 0.00005)) < 1e-9);
    assert.equal(mid.nativeStakes.length, 1);
    assert.equal(mid.nativeStakes[0]?.name, "Test Validator");
    const id = mid.nativeStakes[0]?.id;
    useVela.getState().approve({
      kind: "stake",
      origin: "https://solportal.wallet",
      site: "SolPortal Stake",
      verified: true,
      title: "Unstake native",
      from: "native",
      to: "SOL",
      amountIn: 2,
      amountOut: 2,
      revUsd: 0,
      action: "unstake",
      target: "native",
      positionId: id,
      validatorName: "Test Validator",
      networkFeeSol: 0.00005,
      effects: [],
      authorities: [],
      warnings: [],
    });
    const after = useVela.getState();
    assert.equal(after.nativeStakes.length, 0);
    assert.ok(Math.abs((after.holdings.SOL ?? 0) - (before - 0.0001)) < 1e-9);
  });

  it("opens Swap with a token preselected as the input", () => {
    useVela.getState().openSwap("WIF");
    assert.equal(useVela.getState().tab, "swap");
    assert.equal(useVela.getState().swapPrefill?.input, "WIF");
    assert.equal(useVela.getState().swapPrefill?.output, "USDC");
    useVela.getState().openSwap("USDC");
    assert.equal(useVela.getState().swapPrefill?.output, "SOL");
  });

  it("applies a simulated incinerator run only in local state", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    assert.ok((useVela.getState().holdings.WIF ?? 0) > 0);
    const before = useVela.getState().holdings.SOL ?? 0;
    useVela.getState().approve({
      kind: "incinerate",
      origin: "https://solportal.wallet",
      site: "SolPortal Incinerator",
      verified: true,
      title: "Incinerate 2 tokens",
      items: [
        {
          mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
          symbol: "WIF",
          name: "dogwifhat",
          amount: 4.2,
          valueUsd: 0.5,
          image: null,
          action: "swap",
          rentSol: 0.00203928,
          swapSol: 0.01,
        },
        {
          mint: "8mQy1s2uSRri9uaibZRpw5F79QTpqevyou5tfBExtLqj",
          symbol: "DEAD",
          name: "Dead Coin",
          amount: 1_250_000,
          valueUsd: 0,
          image: null,
          action: "burn",
          rentSol: 0.00203928,
          swapSol: null,
        },
      ],
      rentSol: 0.00407856,
      swapSol: 0.01,
      feeSol: 0.000703928,
      feeBps: 500,
      netSol: 0.013374632,
      feeWallet: "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c",
      networkFeeSol: 0.00005,
      effects: [],
      authorities: [],
      warnings: [],
    });
    const after = useVela.getState();
    assert.equal(after.holdings.WIF, undefined);
    assert.equal(after.holdings.DEAD, undefined);
    assert.ok(Math.abs((after.holdings.SOL ?? 0) - (before + 0.013374632 - 0.00005)) < 1e-9);
    assert.ok(after.incineratedMints.includes("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"));
    assert.equal(after.activity[0]?.kind, "incinerate");
    assert.match(after.activity[0]?.detail ?? "", /Simulated/);
  });

  it("gates a typed unknown https URL before it can load in the in-app browser", () => {
    useVela.getState().openExternal("example.com");
    const browser = useVela.getState().browser;
    assert.equal(browser?.dappId, "external");
    assert.equal(browser?.url, "https://example.com/");
    assert.equal(browser?.stage, "gate", "unknown sites show the warning gate first (browser-gate.test.ts)");
  });
});

describe("cross-chain panel return", () => {
  it("banner, Assets and Solana-wallet opens each close back to their own screen", async () => {
    const { xchainReturnNavigation } = await import("./store.ts");
    const { destinationForTarget } = await import("./xchain-targets.ts");
    const ton = destinationForTarget("ton.ton");
    // Home primary action and banner both open exactly native TON, never a jetton.
    assert.deepEqual([ton.id, ton.chain, ton.native], ["ton.ton", "ton", true]);
    // Phone bug 2026-12-11: TON Home banner -> SOL → GRAM -> Cancel stranded the user on the
    // Solana wallet with no banners, because opening switches the screen underneath.
    useVela.getState().openXchain(ton, "ton-home");
    assert.equal(useVela.getState().more, "mainnet");
    assert.equal(useVela.getState().xchainReturn, "ton-home");
    assert.deepEqual(xchainReturnNavigation(useVela.getState().xchainReturn), { tab: "home", more: "root" });
    useVela.getState().clearXchainTarget();
    assert.equal(useVela.getState().xchainReturn, null);

    useVela.getState().openXchain(ton, "assets");
    assert.deepEqual(xchainReturnNavigation(useVela.getState().xchainReturn), { tab: "more", more: "assets" });

    // Market carousel SOL → GRAM closes back to the TON Market tab itself.
    useVela.getState().openXchain(ton, "market");
    assert.deepEqual(xchainReturnNavigation(useVela.getState().xchainReturn), { tab: "market", more: "root" });

    // Web and the Solana wallet's own row pass no origin: closing stays exactly where it was.
    useVela.getState().openXchain(ton);
    assert.equal(useVela.getState().xchainReturn, null);
    assert.equal(useVela.getState().xchainDirection, null, "older entries still open forward");
    assert.equal(xchainReturnNavigation(null), null);

    // GRAM coin screen Sell to SOL is the one entry naming a direction;
    // consuming the intent clears it so it can never steer a later open.
    useVela.getState().openXchain(ton, "market", "ton_to_sol");
    assert.equal(useVela.getState().xchainDirection, "ton_to_sol");
    useVela.getState().clearXchainTarget();
    assert.equal(useVela.getState().xchainDirection, null);
    useVela.getState().openXchain(ton, "market");
    assert.equal(useVela.getState().xchainDirection, null);
  });
});

describe("practice cross-chain credit", () => {
  const ethCredit = (id = "practice-store1") => ({
    id,
    amountSol: "1",
    target: { id: "eth.eth", chain: "eth" as const, symbol: "ETH", name: "Ether" },
    estimatedOut: 0.0198,
    estimatedOutUsd: 59.4,
    toPracticeAddress: true,
  });

  it("credits Practice Home, debits practice SOL, records activity, replay counts once", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    assert.equal(useVela.getState().applyPracticeXchain(ethCredit()), "credited");
    const after = useVela.getState();
    assert.equal(after.holdings.SOL, STARTER_HOLDINGS.SOL - 1);
    assert.ok(Math.abs((after.practiceChainHoldings["eth.eth"]?.amount ?? 0) - 0.0198) < 1e-12);
    assert.match(after.activity[0]?.title ?? "", /Swapped practice SOL/);
    assert.equal(useVela.getState().applyPracticeXchain(ethCredit()), "duplicate");
    assert.equal(useVela.getState().holdings.SOL, STARTER_HOLDINGS.SOL - 1, "replay does not debit again");
    assert.ok(Math.abs((useVela.getState().practiceChainHoldings["eth.eth"]?.amount ?? 0) - 0.0198) < 1e-12);
  });

  it("persists credits so they survive reload, and reset demo / restore clears them", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.getState().applyPracticeXchain(ethCredit());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const saved = JSON.parse(memory.get("vela-sandbox-v1") ?? "{}") as {
      state?: { practiceChainHoldings?: Record<string, { amount: number }>; practiceXchainAppliedIds?: string[] };
    };
    assert.ok((saved.state?.practiceChainHoldings?.["eth.eth"]?.amount ?? 0) > 0, "credit persisted");
    assert.deepEqual(saved.state?.practiceXchainAppliedIds, ["practice-store1"]);
    useVela.getState().resetDemoForRecording();
    assert.deepEqual(useVela.getState().practiceChainHoldings, {}, "reset demo clears credits");
    assert.deepEqual(useVela.getState().practiceXchainAppliedIds, []);
    assert.equal(useVela.getState().holdings.SOL, STARTER_HOLDINGS.SOL);
    useVela.getState().applyPracticeXchain(ethCredit("practice-store2"));
    assert.ok((useVela.getState().practiceChainHoldings["eth.eth"]?.amount ?? 0) > 0);
    useVela.getState().restoreSandbox();
    assert.deepEqual(useVela.getState().practiceChainHoldings, {}, "restore practice funds clears credits");
  });

  it("refuses with no Playground wallet and while watching; balances untouched", async () => {
    assert.equal(useVela.getState().applyPracticeXchain(ethCredit()), "refused");
    await useVela.getState().createWallet("imported", PHRASE);
    useVela.getState().addWatchAccount("11111111111111111111111111111111");
    const sol = useVela.getState().holdings.SOL;
    assert.equal(useVela.getState().applyPracticeXchain(ethCredit()), "refused");
    assert.equal(useVela.getState().holdings.SOL, sol);
    assert.deepEqual(useVela.getState().practiceChainHoldings, {});
  });

  it("credits stay with their Playground wallet across account switches", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    const firstId = useVela.getState().activeAccountId;
    useVela.getState().applyPracticeXchain(ethCredit());
    await useVela.getState().createWallet("imported", "blade birch beach basin august atlas armor apple anchor amber arch atom".split(" "));
    assert.deepEqual(useVela.getState().practiceChainHoldings, {}, "new wallet starts with no credits");
    assert.equal(useVela.getState().holdings.SOL, STARTER_HOLDINGS.SOL);
    useVela.getState().switchAccount(firstId!);
    assert.ok((useVela.getState().practiceChainHoldings["eth.eth"]?.amount ?? 0) > 0, "first wallet keeps its credit");
    assert.equal(useVela.getState().holdings.SOL, STARTER_HOLDINGS.SOL - 1);
  });
});

describe("Practice seed removal (PYUSD/JUP/JitoSOL, Joe 2026-12-22)", () => {
  it("fresh and reset Practice wallets start with PYUSD/JUP/JitoSOL at 0", async () => {
    await useVela.getState().createWallet("imported", PHRASE);
    for (const symbol of ["PYUSD", "JUP", "JitoSOL"]) assert.equal(useVela.getState().holdings[symbol], 0, symbol);
    useVela.setState({ holdings: { ...useVela.getState().holdings, PYUSD: 50, JUP: 60, JitoSOL: 1 } });
    useVela.getState().restoreSandbox();
    for (const symbol of ["PYUSD", "JUP", "JitoSOL"]) assert.equal(useVela.getState().holdings[symbol], 0, `reset ${symbol}`);
  });

  it("existing persisted Practice holdings are never silently deleted (seed vs bought is indistinguishable)", async () => {
    memory.set(
      "vela-sandbox-v1",
      JSON.stringify({
        state: { holdings: { SOL: 3, PYUSD: 320.44, JUP: 900, JitoSOL: 2.5 } },
        version: 0,
      }),
    );
    await useVela.persist.rehydrate();
    const holdings = useVela.getState().holdings;
    assert.equal(holdings.PYUSD, 320.44, "existing PYUSD kept until the user resets");
    assert.equal(holdings.JUP, 900, "existing (possibly bought) JUP kept");
    assert.equal(holdings.JitoSOL, 2.5, "existing (possibly staked) JitoSOL kept");
    assert.equal(holdings.SOL, 3);
  });
});
