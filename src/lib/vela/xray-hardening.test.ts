// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { base58Decode, base58Encode } from "./crypto.ts";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, isOnCurve } from "./pda.ts";
import {
  MARINADE_PROGRAM_ID,
  MARINADE_STATE_ADDRESS,
  MARINADE_TICKET_DISCRIMINATOR,
  NOT_WALLET_MESSAGES,
  SYSTEM_PROGRAM_ID,
  SYSVAR_CLOCK_ADDRESS,
  XRAY_STAKE_PROGRAM_ID,
  classifyAddressAccount,
  isOnCurveAddress,
} from "./xray.ts";
import { summaryFromReport } from "./xray-share.ts";
import { XrayNotWalletError, buildXray, clearXrayCache, loadXray, type XrayDeps } from "./xray.server.ts";
import {
  XRAY_BUSY_RETRY_AFTER_S,
  XRAY_CACHE_CONTROL,
  XRAY_MAX_CONCURRENT,
  XRAY_PUBLIC_COLD_LIMIT,
  takeColdScan,
  XRAY_PARTIAL_CACHE_CONTROL,
  handleXrayMethodNotAllowed,
  handleXrayPreflight,
  handleXrayRequest,
  resetXrayLimits,
} from "./xray-api.server.ts";

/** Deterministic test addresses: on-curve (wallet-like) or off-curve (PDA-like) 32-byte keys. */
function address(seed: number, onCurve: boolean): string {
  for (let n = 0; ; n += 1) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) bytes[i] = (seed * 131 + n * 17 + i * 29 + ((seed * n) % 251)) & 0xff;
    bytes[0] = (seed + n) & 0xff;
    bytes[31] = (seed * 7 + n) & 0x7f;
    if (isOnCurve(bytes) === onCurve) return base58Encode(bytes);
  }
}

const WALLET = address(1, true);
const PDA = address(2, false);
const MINT_A = address(10, true);
const MINT_B = address(11, true);

function info(value: Record<string, unknown> | null) {
  return { jsonrpc: "2.0", result: { context: { slot: 1 }, value } };
}

function tokenList(rows: Array<{ pubkey: string; mint: string; amount: string; delegate?: string; delegated?: string }>) {
  return {
    result: {
      value: rows.map((row) => ({
        pubkey: row.pubkey,
        account: {
          lamports: 2_039_280,
          data: {
            parsed: {
              info: {
                mint: row.mint,
                state: "initialized",
                tokenAmount: { amount: row.amount, decimals: 6, uiAmount: Number(row.amount) / 1e6 },
                ...(row.delegate
                  ? { delegate: row.delegate, delegatedAmount: { amount: row.delegated ?? "0", decimals: 6, uiAmount: Number(row.delegated ?? "0") / 1e6 } }
                  : {}),
              },
            },
          },
        },
      })),
    },
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Handler = (params: unknown) => unknown | Promise<unknown>;

function mockDeps(handlers: Partial<Record<string, Handler>>, prices?: XrayDeps["prices"]): XrayDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    now: () => Date.now(),
    rpc: async (method, params) => {
      calls.push(method);
      const handler = handlers[method];
      if (!handler) throw new Error(`unexpected ${method}`);
      return handler(params);
    },
    prices: prices ?? (async () => []),
  };
}

/** A healthy System-owned wallet with one held token (MINT_A, has metadata) and one empty account. */
/** Clock sysvar at epoch 800 (base64), for the stake / ticket checks. */
function clockInfo() {
  const data = new Uint8Array(40);
  const view = new DataView(data.buffer);
  view.setBigInt64(8, 1_765_000_000n, true);
  view.setBigUint64(16, 800n, true);
  view.setBigInt64(32, 1_765_003_600n, true);
  return info({ lamports: 1, owner: "Sysvar1111111111111111111111111111111111111", executable: false, space: 40, data: [Buffer.from(data).toString("base64"), "base64"] });
}

function walletHandlers(overrides: Partial<Record<string, Handler>> = {}): Partial<Record<string, Handler>> {
  return {
    getAccountInfo: (params) =>
      (params as [string])[0] === SYSVAR_CLOCK_ADDRESS
        ? clockInfo()
        : info({ lamports: 5_000_000, owner: SYSTEM_PROGRAM_ID, executable: false, space: 0, data: ["", "base64"] }),
    getProgramAccounts: () => ({ result: [] }),
    getTokenAccountsByOwner: (params) => {
      const program = (params as [string, { programId: string }])[1].programId;
      return program === TOKEN_PROGRAM_ID
        ? tokenList([
            { pubkey: address(20, true), mint: MINT_A, amount: "5000000" },
            { pubkey: address(21, true), mint: MINT_B, amount: "0" },
          ])
        : tokenList([]);
    },
    getSignaturesForAddress: () => ({ result: [{ signature: "sig1", blockTime: 1_700_000_000 }] }),
    getTransactionsForAddress: () => ({
      result: {
        data: [
          {
            meta: { fee: 5000, preTokenBalances: [], postTokenBalances: [] },
            transaction: { message: { accountKeys: [{ pubkey: WALLET }] } },
          },
        ],
      },
    }),
    getAssetBatch: () => ({
      result: [
        { id: MINT_A, content: { metadata: { name: "Alpha", symbol: "ALP" } } },
        { id: MINT_B, content: { metadata: { name: "Beta", symbol: "BET" } } },
      ],
    }),
    ...overrides,
  };
}

beforeEach(() => {
  clearXrayCache();
  resetXrayLimits();
});
afterEach(() => {
  clearXrayCache();
  resetXrayLimits();
});

describe("classifyAddressAccount", () => {
  it("accepts System-owned on-curve accounts", () => {
    assert.deepEqual(classifyAddressAccount(info({ owner: SYSTEM_PROGRAM_ID, executable: false, space: 0 }), WALLET), { kind: "wallet", exists: true });
  });
  it("treats a missing on-curve account as an unused wallet", () => {
    assert.deepEqual(classifyAddressAccount(info(null), WALLET), { kind: "wallet", exists: false });
  });
  it("rejects programs", () => {
    const v = classifyAddressAccount(info({ owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, space: 36 }), WALLET);
    assert.equal(v.kind, "not-wallet");
    assert.equal(v.kind === "not-wallet" && v.type, "program");
    assert.match(v.kind === "not-wallet" ? v.message : "", /program, not a wallet/);
  });
  it("rejects SPL mints and token accounts by size", () => {
    const mint = classifyAddressAccount(info({ owner: TOKEN_PROGRAM_ID, executable: false, space: 82 }), WALLET);
    const account = classifyAddressAccount(info({ owner: TOKEN_PROGRAM_ID, executable: false, space: 165 }), WALLET);
    const multisig = classifyAddressAccount(info({ owner: TOKEN_PROGRAM_ID, executable: false, space: 355 }), WALLET);
    assert.equal(mint.kind === "not-wallet" && mint.type, "mint");
    assert.equal(account.kind === "not-wallet" && account.type, "token-account");
    assert.equal(multisig.kind === "not-wallet" && multisig.type, "token-program-account");
  });
  it("reads the Token-2022 account-type byte for extended layouts", () => {
    const mint = classifyAddressAccount(info({ owner: TOKEN_2022_PROGRAM_ID, executable: false, space: 234, data: ["AQ==", "base64"] }), WALLET);
    const account = classifyAddressAccount(info({ owner: TOKEN_2022_PROGRAM_ID, executable: false, space: 182, data: ["Ag==", "base64"] }), WALLET);
    assert.equal(mint.kind === "not-wallet" && mint.type, "mint");
    assert.equal(account.kind === "not-wallet" && account.type, "token-account");
  });
  it("rejects other program-owned data accounts", () => {
    const v = classifyAddressAccount(info({ owner: "Stake11111111111111111111111111111111111111", executable: false, space: 200 }), WALLET);
    assert.equal(v.kind === "not-wallet" && v.type, "program-owned");
  });
  it("rejects off-curve addresses (PDAs), existing or not", () => {
    assert.equal(isOnCurveAddress(PDA), false);
    const missing = classifyAddressAccount(info(null), PDA);
    const system = classifyAddressAccount(info({ owner: SYSTEM_PROGRAM_ID, executable: false, space: 0 }), PDA);
    assert.equal(missing.kind === "not-wallet" && missing.type, "pda");
    assert.equal(system.kind === "not-wallet" && system.type, "pda");
  });
});

describe("buildXray", () => {
  it("rejects a mint before any other call", async () => {
    const deps = mockDeps({ getAccountInfo: () => info({ owner: TOKEN_PROGRAM_ID, executable: false, space: 82 }) });
    await assert.rejects(loadXray(WALLET, deps), (error: unknown) => error instanceof XrayNotWalletError && error.type === "mint");
    assert.deepEqual(deps.calls, ["getAccountInfo"]);
  });

  it("grades a normal wallet with the newest txs in one batched call", async () => {
    const deps = mockDeps(walletHandlers());
    const outcome = await buildXray(WALLET, deps);
    assert.equal(outcome.kind, "report");
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.kind, "wallet");
    assert.equal(report?.partial, false);
    assert.equal(report?.score?.score, 99); // one empty account
    assert.equal(report?.stats.feeTxs, 1);
    assert.equal(report?.stats.paidTxs, 1);
    assert.ok(!deps.calls.includes("getTransaction"));
  });

  it("finds forgotten stake and Marinade tickets without changing the score", async () => {
    const stake = new Uint8Array(200);
    const sv = new DataView(stake.buffer);
    sv.setUint32(0, 2, true);
    stake.set(base58Decode(WALLET), 12);
    stake.set(base58Decode(WALLET), 44);
    sv.setBigUint64(164, 700n, true);
    sv.setBigUint64(172, 750n, true); // deactivated long ago: inactive, withdrawable
    const ticket = new Uint8Array(88);
    ticket.set(MARINADE_TICKET_DISCRIMINATOR, 0);
    ticket.set(base58Decode(MARINADE_STATE_ADDRESS), 8);
    ticket.set(base58Decode(WALLET), 40);
    const tv = new DataView(ticket.buffer);
    tv.setBigUint64(72, 2_000_000_000n, true);
    tv.setBigUint64(80, 790n, true);
    const deps = mockDeps(
      walletHandlers({
        getProgramAccounts: (params) => {
          const program = (params as [string])[0];
          if (program === XRAY_STAKE_PROGRAM_ID) {
            return { result: [{ pubkey: address(30, true), account: { owner: XRAY_STAKE_PROGRAM_ID, lamports: 3_002_282_880, data: [Buffer.from(stake).toString("base64"), "base64"] } }] };
          }
          if (program === MARINADE_PROGRAM_ID) {
            return { result: [{ pubkey: address(31, true), account: { owner: MARINADE_PROGRAM_ID, lamports: 1_503_360, data: [Buffer.from(ticket).toString("base64"), "base64"] } }] };
          }
          throw new Error("unexpected program");
        },
      }),
    );
    const outcome = await buildXray(WALLET, deps);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.partial, false);
    assert.equal(report?.score?.score, 99, "found money is not graded");
    assert.equal(report?.stakeAccounts?.length, 1, "staker + withdrawer queries deduped");
    assert.equal(report?.stakeAccounts?.[0]?.state, "inactive");
    assert.equal(report?.stakeAccounts?.[0]?.withdrawable, true);
    assert.equal(report?.withdrawableStakeSol, 3.00228288);
    assert.equal(report?.unstakeTickets?.[0]?.claimable, true);
    assert.equal(report?.claimableTicketSol, 2);
  });

  it("marks the scan partial when the stake check fails", async () => {
    const deps = mockDeps(walletHandlers({ getProgramAccounts: () => ({ error: { code: -32010, message: "busy" } }) }));
    const outcome = await buildXray(WALLET, deps);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.partial, true);
    assert.ok(report?.notes.some((n) => /stake accounts/.test(n)));
    assert.equal(report?.score?.score, 99);
    assert.deepEqual(report?.stakeAccounts, []);
  });

  it("returns 'no activity' with no grade or share card for a never-used address", async () => {
    const deps = mockDeps(
      walletHandlers({
        getAccountInfo: () => info(null),
        getTokenAccountsByOwner: () => tokenList([]),
        getSignaturesForAddress: () => ({ result: [] }),
        getTransactionsForAddress: () => ({ result: { data: [] } }),
      }),
    );
    const report = await loadXray(WALLET, deps);
    assert.equal(report.kind, "inactive");
    assert.equal(report.score, null);
    assert.equal(summaryFromReport(report), null);
  });

  it("returns a partial result (not an error) when metadata blows the time budget", async () => {
    const deps = mockDeps(
      walletHandlers({
        getAssetBatch: async () => {
          await sleep(5_000);
          return { result: [] };
        },
      }),
    );
    const started = Date.now();
    const outcome = await buildXray(WALLET, deps, { budgetMs: 500 });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1_000, `took ${elapsed}ms`);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.kind, "wallet");
    assert.equal(report?.partial, true);
    assert.ok(report?.notes.some((note) => /time/.test(note)));
    // Unchecked mints are never spam-by-default.
    assert.equal(report?.spam.length, 0);
    assert.equal(report?.empty.length, 1);
  });

  it("returns an ungraded incomplete result when token accounts never arrive", async () => {
    const deps = mockDeps(
      walletHandlers({
        getTokenAccountsByOwner: async () => {
          await sleep(5_000);
          return tokenList([]);
        },
      }),
    );
    const started = Date.now();
    const outcome = await buildXray(WALLET, deps, { budgetMs: 400 });
    assert.ok(Date.now() - started < 1_000);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.kind, "incomplete");
    assert.equal(report?.score, null);
    assert.equal(report?.partial, true);
  });

  it("falls back to per-signature getTransaction when the batch method is unavailable", async () => {
    const deps = mockDeps(
      walletHandlers({
        getTransactionsForAddress: () => ({ error: { code: -32601, message: "Method not found" } }),
        getTransaction: () => ({
          result: { meta: { fee: 5000, preTokenBalances: [], postTokenBalances: [] }, transaction: { message: { accountKeys: [WALLET] } } },
        }),
      }),
    );
    const outcome = await buildXray(WALLET, deps);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.stats.feeTxs, 1);
    assert.ok(deps.calls.includes("getTransaction"));
  });

  it("asks Jupiter only about held mints with no metadata, in chunks of at most 50", async () => {
    const mints = Array.from({ length: 120 }, (_, i) => address(100 + i, true));
    const chunks: number[] = [];
    const deps = mockDeps(
      walletHandlers({
        getTokenAccountsByOwner: (params) =>
          (params as [string, { programId: string }])[1].programId === TOKEN_PROGRAM_ID
            ? tokenList(mints.map((mint, i) => ({ pubkey: address(400 + i, true), mint, amount: "1" })))
            : tokenList([]),
        // The first 20 have metadata; the other 100 have none.
        getAssetBatch: () => ({ result: mints.slice(0, 20).map((id) => ({ id, content: { metadata: { name: "Fine", symbol: "OK" } } })) }),
      }),
      async (part) => {
        chunks.push(part.length);
        return part.slice(0, 10).map((mint) => ({ mint, priceUsd: 1, change24hPct: null }));
      },
    );
    const outcome = await buildXray(WALLET, deps);
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.deepEqual(chunks, [50, 50]);
    assert.equal(report?.spam.length, 80); // 100 unknown − 20 priced
  });

  it("does not flag tokens as spam when the price service fails", async () => {
    const mint = address(300, true);
    const deps = mockDeps(
      walletHandlers({
        getTokenAccountsByOwner: (params) =>
          (params as [string, { programId: string }])[1].programId === TOKEN_PROGRAM_ID
            ? tokenList([{ pubkey: address(301, true), mint, amount: "1" }])
            : tokenList([]),
        getAssetBatch: () => ({ result: [] }),
      }),
      async () => {
        throw new Error("http 429");
      },
    );
    const outcome = await buildXray(WALLET, deps, { budgetMs: 1_500 });
    const report = outcome.kind === "report" ? outcome.value : null;
    assert.equal(report?.spam.length, 0);
    assert.equal(report?.partial, true);
    assert.equal(report?.safetyUnchecked?.spam, true);
    assert.equal(report?.score?.grade, "A", "a failed price check is not an all-clear");
  });
});

describe("verdict honesty (D-N1)", () => {
  /** One held token with metadata, nothing empty: the only shape that can earn A+. */
  function cleanHandlers(overrides: Partial<Record<string, Handler>> = {}): Partial<Record<string, Handler>> {
    return walletHandlers({
      getTokenAccountsByOwner: (params) =>
        (params as [string, { programId: string }])[1].programId === TOKEN_PROGRAM_ID
          ? tokenList([{ pubkey: address(20, true), mint: MINT_A, amount: "5000000" }])
          : tokenList([]),
      ...overrides,
    });
  }
  function t22Handlers(mintAccounts: Handler, overrides: Partial<Record<string, Handler>> = {}): Partial<Record<string, Handler>> {
    return cleanHandlers({
      getTokenAccountsByOwner: (params) =>
        (params as [string, { programId: string }])[1].programId === TOKEN_2022_PROGRAM_ID
          ? tokenList([{ pubkey: address(22, true), mint: MINT_A, amount: "5000000" }])
          : tokenList([]),
      getMultipleAccounts: mintAccounts,
      ...overrides,
    });
  }
  const parsedMint = (extensions: unknown[] = []) => ({ data: { parsed: { info: { extensions } } } });
  async function reportOf(deps: XrayDeps, budgetMs?: number) {
    const outcome = await buildXray(WALLET, deps, budgetMs ? { budgetMs } : {});
    assert.equal(outcome.kind, "report");
    return outcome.kind === "report" ? outcome.value : (() => { throw new Error("not a report"); })();
  }

  it("a complete clean scan still earns A+ Spotless", async () => {
    const report = await reportOf(mockDeps(cleanHandlers()));
    assert.equal(report.score?.grade, "A+");
    assert.equal(report.score?.title, "Spotless");
    assert.deepEqual(report.safetyUnchecked, { spam: false, issuerControl: false });
    assert.equal(report.partial, false);
  });

  it("a permanent delegate with zero other counts caps the grade and rides the signed summary", async () => {
    const report = await reportOf(mockDeps(t22Handlers(() => ({
      result: { value: [parsedMint([{ extension: "permanentDelegate", state: { delegate: address(40, true) } }])] },
    }))));
    assert.equal(report.permanentDelegates?.length, 1);
    assert.equal(report.score?.score, 100);
    assert.equal(report.score?.grade, "A");
    assert.notEqual(report.score?.title, "Spotless");
    assert.equal(report.partial, false);
    const summary = summaryFromReport(report)!;
    assert.equal(summary.permanentDelegates, 1);
    assert.equal(summary.partial, false);
    assert.equal(summary.grade, "A");
    assert.equal(summary.generatedAt, report.generatedAt);
  });

  it("metadata RPC errors and thrown failures are explicit partial, never clean", async () => {
    for (const getAssetBatch of [() => ({ error: { code: -32010, message: "busy" } }), () => { throw new Error("network down"); }]) {
      const report = await reportOf(mockDeps(cleanHandlers({ getAssetBatch })));
      assert.equal(report.partial, true);
      assert.equal(report.safetyUnchecked?.spam, true);
      assert.equal(report.spam.length, 0, "unknown is not spam-by-default either");
      assert.equal(report.score?.grade, "A");
      assert.ok(report.notes.some((n) => /Couldn't read metadata/.test(n)), report.notes.join(" | "));
      assert.equal(summaryFromReport(report)?.partial, true);
    }
  });

  it("a metadata time cut blocks A+", async () => {
    const report = await reportOf(mockDeps(cleanHandlers({
      getAssetBatch: async () => { await sleep(5_000); return { result: [] }; },
    })), 500);
    assert.equal(report.safetyUnchecked?.spam, true);
    assert.equal(report.score?.grade, "A");
    assert.ok(report.notes.some((n) => /Ran out of time/.test(n)));
  });

  it("a budget already spent before metadata starts blocks A+ without the call", async () => {
    let fake = 1_000_000;
    const base = cleanHandlers();
    const deps = mockDeps(cleanHandlers({
      getTransactionsForAddress: (params) => { fake += 9_000; return base.getTransactionsForAddress!(params); },
    }));
    deps.now = () => fake;
    const report = await reportOf(deps);
    assert.ok(!deps.calls.includes("getAssetBatch"), deps.calls.join(","));
    assert.equal(report.safetyUnchecked?.spam, true);
    assert.equal(report.score?.grade, "A");
    assert.ok(report.notes.some((n) => /Ran out of time/.test(n)), report.notes.join(" | "));
  });

  it("the metadata mint cap blocks A+", async () => {
    const mints = Array.from({ length: 2_001 }, (_, i) => `mint-${i}`);
    const report = await reportOf(mockDeps(cleanHandlers({
      getTokenAccountsByOwner: (params) =>
        (params as [string, { programId: string }])[1].programId === TOKEN_PROGRAM_ID
          ? tokenList(mints.map((mint, i) => ({ pubkey: `acc-${i}`, mint, amount: "1" })))
          : tokenList([]),
      getAssetBatch: (params) => ({
        result: (params as { ids: string[] }).ids.map((id) => ({ id, content: { metadata: { name: "Fine", symbol: "OK" } } })),
      }),
    })));
    assert.equal(report.safetyUnchecked?.spam, true);
    assert.equal(report.score?.grade, "A");
    assert.ok(report.notes.some((n) => /Very large wallet: checked metadata for 2,000 of 2,001/.test(n)), report.notes.join(" | "));
  });

  it("an unread or short issuer-control answer blocks A+", async () => {
    for (const mintAccounts of [
      () => ({ error: { code: -32010, message: "busy" } }),
      () => ({ result: { value: [] } }),
      () => ({ result: { value: [null] } }),
    ]) {
      const report = await reportOf(mockDeps(t22Handlers(mintAccounts)));
      assert.equal(report.safetyUnchecked?.issuerControl, true);
      assert.equal(report.score?.grade, "A");
      assert.ok(report.notes.some((n) => /issuer delegate powers/.test(n)));
    }
  });

  it("the permanent-delegate mint cap blocks A+", async () => {
    const mints = Array.from({ length: 301 }, (_, i) => `t22-${i}`);
    const report = await reportOf(mockDeps(cleanHandlers({
      getTokenAccountsByOwner: (params) =>
        (params as [string, { programId: string }])[1].programId === TOKEN_2022_PROGRAM_ID
          ? tokenList(mints.map((mint, i) => ({ pubkey: `t22acc-${i}`, mint, amount: "1" })))
          : tokenList([]),
      getAssetBatch: (params) => ({
        result: (params as { ids: string[] }).ids.map((id) => ({ id, content: { metadata: { name: "Fine", symbol: "OK" } } })),
      }),
      getMultipleAccounts: (params) => ({ result: { value: (params as [string[]])[0].map(() => parsedMint()) } }),
    })));
    assert.equal(report.safetyUnchecked?.issuerControl, true);
    assert.equal(report.score?.grade, "A");
  });

  it("malformed successful token-account answers are ungraded, never an empty clean wallet", async () => {
    for (const legacy of [{ result: [] }, { result: { value: {} } }, { result: { value: [{ pubkey: "hidden", account: {} }] } }]) {
      const report = await reportOf(mockDeps(cleanHandlers({
        getTokenAccountsByOwner: (params) => (params as [string, { programId: string }])[1].programId === TOKEN_PROGRAM_ID ? legacy : tokenList([]),
      })));
      assert.equal(report.kind, "incomplete", JSON.stringify(legacy));
      assert.equal(report.score, null);
      assert.equal(report.partial, true);
    }
  });

  it("DAS non-array, malformed rows and priced coverage gaps are partly checked", async () => {
    const priced = async (part: string[]) => part.map((mint) => ({ mint, priceUsd: 1, change24hPct: null }));
    for (const getAssetBatch of [
      () => ({ result: {} }),
      () => ({ result: [{ id: MINT_A, content: "fine" }] }),
      () => ({ result: [{ id: MINT_A }] }),
      () => ({ result: [{ id: MINT_A, content: { metadata: { name: 1 } } }] }),
      () => ({ result: [] }), // omitted, but Jupiter prices it: still not fully checked
      () => ({ result: [null] }),
    ]) {
      const report = await reportOf(mockDeps(cleanHandlers({ getAssetBatch }), priced));
      assert.equal(report.safetyUnchecked?.spam, true, report.notes.join(" | "));
      assert.equal(report.partial, true);
      assert.equal(report.spam.length, 0);
      assert.equal(report.score?.grade, "A");
      assert.equal(report.score?.title, "Partly Checked");
    }
  });

  it("missing or malformed Token-2022 extensions are unchecked issuer control", async () => {
    for (const value of [
      [{ data: { parsed: { info: {} } } }],
      [parsedMint({} as never)],
      [parsedMint([{ extension: "permanentDelegate", state: {} }])],
      [parsedMint([{ extension: "permanentDelegate", state: { delegate: 0 } }])],
    ]) {
      const report = await reportOf(mockDeps(t22Handlers(() => ({ result: { value } }))));
      assert.equal(report.safetyUnchecked?.issuerControl, true, JSON.stringify(value));
      assert.equal(report.score?.grade, "A");
      assert.equal(report.score?.title, "Partly Checked");
    }
    const clean = await reportOf(mockDeps(t22Handlers(() => ({ result: { value: [parsedMint()] } }))));
    assert.equal(clean.score?.grade, "A+", "a valid empty extension list still earns Spotless");
  });

  it("a stake-only failure stays partial in the notes but is not a safety check", async () => {
    const report = await reportOf(mockDeps(cleanHandlers({
      getProgramAccounts: () => ({ error: { code: -32010, message: "busy" } }),
    })));
    assert.equal(report.partial, true);
    assert.deepEqual(report.safetyUnchecked, { spam: false, issuerControl: false });
    assert.equal(report.score?.grade, "A+");
    assert.equal(summaryFromReport(report)?.partial, false);
  });
});

function get(addr: string, ip = "1.1.1.1"): Request {
  return new Request(`https://example.test/api/xray?address=${addr}`, { headers: { "x-forwarded-for": ip } });
}

describe("handleXrayRequest", () => {
  it("serves graded scans with CDN cache headers and open CORS", async () => {
    const res = await handleXrayRequest(get(WALLET), mockDeps(walletHandlers()));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), XRAY_CACHE_CONTROL);
    assert.equal(res.headers.get("cache-control"), "public, s-maxage=300, stale-while-revalidate=600");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("access-control-allow-methods"), "GET, OPTIONS");
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.kind, "wallet");
    assert.ok(!JSON.stringify(body).includes("api-key"));
  });

  it("uses a short cache for partial results", async () => {
    const deps = mockDeps(walletHandlers({ getSignaturesForAddress: () => ({ error: { code: -1 } }) }));
    const res = await handleXrayRequest(get(WALLET), deps);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), XRAY_PARTIAL_CACHE_CONTROL);
  });

  it("answers preflight with CORS for GET/OPTIONS only", () => {
    const res = handleXrayPreflight();
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  });

  it("refuses other methods with 405 and an Allow header", async () => {
    const res = handleXrayMethodNotAllowed();
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, OPTIONS");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  });

  it("rejects invalid addresses with 400 JSON", async () => {
    const res = await handleXrayRequest(get("not-an-address"), mockDeps({}));
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(((await res.json()) as { code: string }).code, "invalid_address");
  });

  it("rejects programs, mints and token accounts with 422 JSON", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, space: 36 }, "program"],
      [{ owner: TOKEN_PROGRAM_ID, executable: false, space: 82 }, "mint"],
      [{ owner: TOKEN_PROGRAM_ID, executable: false, space: 165 }, "token-account"],
    ];
    for (const [value, type] of cases) {
      clearXrayCache();
      const res = await handleXrayRequest(get(WALLET), mockDeps({ getAccountInfo: () => info(value) }));
      assert.equal(res.status, 422);
      const body = (await res.json()) as { error: string; code: string; accountType: string };
      assert.equal(body.code, "not_a_wallet");
      assert.equal(body.accountType, type);
      assert.equal(body.error, NOT_WALLET_MESSAGES[type as keyof typeof NOT_WALLET_MESSAGES]);
    }
  });

  it("returns 429 busy with Retry-After past the per-instance concurrency cap", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const deps = mockDeps(
      walletHandlers({
        getAccountInfo: async () => {
          await gate;
          return info({ owner: SYSTEM_PROGRAM_ID, executable: false, space: 0 });
        },
      }),
    );
    const running = Array.from({ length: XRAY_MAX_CONCURRENT }, (_, i) => handleXrayRequest(get(address(500 + i, true), `10.0.0.${i}`), deps));
    await sleep(10);
    const busy = await handleXrayRequest(get(address(600, true), "10.0.1.1"), deps);
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get("retry-after"), String(XRAY_BUSY_RETRY_AFTER_S));
    assert.equal(busy.headers.get("access-control-allow-origin"), "*");
    const body = (await busy.json()) as { error: string; code: string };
    assert.equal(body.code, "busy");
    assert.equal(body.error, "Busy, try again in a few seconds.");
    // A scan already running for the same address joins it instead of being refused.
    const joined = handleXrayRequest(get(address(500, true), "10.0.2.2"), deps);
    release();
    const done = await Promise.all([...running, joined]);
    assert.ok(done.every((res) => res.status === 200));
    // Slots free up afterwards.
    const after = await handleXrayRequest(get(address(600, true), "10.0.1.1"), deps);
    assert.equal(after.status, 200);
  });

  it("a concurrent cold burst never admits more than the instance cap", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const deps = mockDeps(walletHandlers({ getAccountInfo: async () => { await gate; return info({ owner: SYSTEM_PROGRAM_ID, executable: false, space: 0 }); } }));
    // All launched in one tick, no settling sleep: the slot must be reserved before any await.
    const burst = Array.from({ length: XRAY_MAX_CONCURRENT + 4 }, (_, i) => handleXrayRequest(get(address(700 + i, true), `10.1.0.${i}`), deps));
    await sleep(20);
    release();
    const done = await Promise.all(burst);
    assert.equal(done.filter((r) => r.status === 200).length, XRAY_MAX_CONCURRENT);
    assert.equal(done.filter((r) => r.status === 429).length, 4);
    // Every slot released exactly once: a fresh scan runs, and the cap has not silently grown.
    assert.equal((await handleXrayRequest(get(address(800, true), "10.1.9.9"), deps)).status, 200);
  });

  it("keeps the per-IP limit with a 429 rate_limited and Retry-After", async () => {
    const deps = mockDeps(walletHandlers());
    let last: Response | null = null;
    for (let i = 0; i < 13; i += 1) last = await handleXrayRequest(get(WALLET, "9.9.9.9"), deps);
    assert.equal(last?.status, 429);
    assert.ok(Number(last?.headers.get("retry-after")) > 0);
    assert.equal(((await last!.json()) as { code: string }).code, "rate_limited");
  });
});

it("M2: anonymous cold scans share the public budget per minute (reserved first-party slots sit on top)", async () => {
  resetXrayLimits();
  const t = 50_000_000;
  for (let i = 0; i < XRAY_PUBLIC_COLD_LIMIT; i++) assert.equal(await takeColdScan(t + i), true);
  assert.equal(await takeColdScan(t + 1000), false);
  assert.equal(await takeColdScan(t + 60_000), true, "a new window refills it");
  resetXrayLimits();
});

