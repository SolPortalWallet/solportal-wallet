// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Client side of Mainnet Swap (beta): ask /api/swap-build for the unsigned transaction, check it,
 * simulate it through /api/rpc and work out everything the confirm screen shows. Signing happens
 * only in sendPreparedSwap, after the swipe: it REBUILDS the swap (fresh quote, fresh blockhash),
 * checks it against what the user confirmed, then signs and lands it straight away. A blockhash
 * from review time can be most of its ~60-90 s life old by the swipe, which is how swaps expired.
 */
import { checkMintDecimals, validCoinDecimals, validSolanaMint, type RawMintAccount } from "@/lib/vela/coin-data";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { Buffer } from "buffer";
import { TransactionInstruction, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import { resolveKeys, summarizeTx, type TxSummary } from "../../../extension/src/shared/summary.ts";
import { checkResimulation, checkSwapFeeTerms, swapWatchAccounts, swapWatchList, verifySwapTx } from "@/lib/vela/swap-verify";
import { LAMPORTS } from "@/lib/vela/mainnet-core";
import { pricesFetcher, type PriceFetcher } from "../../../extension/src/shared/token-value.ts";
import { mainnetConnection, signAndSendVersioned } from "@/lib/vela/mainnet";
import {
  checkRebuiltSwap,
  pickFeeMint,
  platformFeeRaw,
  swapCapCheck,
  SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS,
  TOKEN_ACCOUNT_RENT,
  USDC_MINT,
  USDT_MINT,
  WSOL_MINT,
  type SwapBuildResponse,
  type SwapFlow,
  type SwapCapResult,
} from "@/lib/vela/mainnet-swap";
import { findAssociatedTokenAddress, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { step3RentFallbackLamports } from "@/lib/vela/rent";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { PublicKey } from "@solana/web3.js";
import { assertPriorityWithinCap, readComputeBudget, SWAP_PRIORITY_GUARD_LAMPORTS } from "@/lib/vela/priority-fee";

export type SwapRequest = {
  flow?: SwapFlow;
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
  user: string;
  solPriceUsd: number | null;
  /** Audit M3: a tighter cap for this flow (stake uses the 0.5 SOL beta cap). Default: the swap cap. */
  capLamports?: number;
};

/** Audit M2: the input token's price from SolPortal's own feed and its decimals read on-chain. */
export type InputValuation = { inputUsdPrice: number | null; inputDecimals: number | null };

export async function valueSwapInput(inputMint: string, deps: { getPrices?: PriceFetcher; getMint?: (mint: string) => Promise<Uint8Array | null> } = {}): Promise<InputValuation | null> {
  if (inputMint === WSOL_MINT) return null;
  let inputUsdPrice: number | null = null;
  let inputDecimals: number | null = null;
  try {
    const prices = await (deps.getPrices ?? pricesFetcher(""))([inputMint]);
    const p = prices[inputMint];
    inputUsdPrice = typeof p === "number" && p > 0 ? p : null;
  } catch {
    inputUsdPrice = null;
  }
  try {
    const data = deps.getMint
      ? await deps.getMint(inputMint)
      : await mainnetConnection()
          .getAccountInfo(new PublicKey(inputMint), "confirmed")
          .then((a) => (a ? new Uint8Array(a.data) : null));
    // SPL Token and Token-2022 mints keep decimals at byte 44.
    inputDecimals = data && data.length >= 45 ? data[44]! : null;
  } catch {
    inputDecimals = null;
  }
  return { inputUsdPrice, inputDecimals };
}

export type SwapMintSide = { mint: string; symbol: string; decimals: number };

/** Canonical mints already pinned in mainnet-swap.ts: exact mint + exact decimals, no RPC read. */
const PINNED_SWAP_DECIMALS = new Map<string, number>([
  [WSOL_MINT, 9],
  [USDC_MINT, 6],
  [USDT_MINT, 6],
]);

const isRateLimited = (error: unknown): boolean => {
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown } | null;
  return e?.status === 429 || e?.statusCode === 429 || /\b429\b|rate.?limit|too many requests/i.test(String(e?.message ?? error));
};

/**
 * Both swap sides against their mint accounts, before any quote or amount math is trusted.
 * Pinned canonical mints (wSOL 9, USDC 6, USDT 6) need no read: exact mint with exactly the
 * pinned decimals passes, any other decimals block. Every other mint is read in one batched
 * RPC call through the existing mainnet connection, with ONE bounded retry on a transient
 * throw (never on 429 — provider rate limit is a hard stop); an unread, non-mint or
 * mismatched account throws, so the swap blocks instead of guessing.
 */
export async function verifySwapMintDecimals(
  sides: SwapMintSide[],
  deps: {
    getAccounts?: (mints: string[]) => Promise<Array<RawMintAccount | null>>;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<void> {
  const toRead: SwapMintSide[] = [];
  for (const side of sides) {
    if (!validSolanaMint(side.mint) || validCoinDecimals(side.decimals) === null)
      throw new Error(`${side.symbol}'s mint or decimals couldn't be proven. Nothing was swapped.`);
    const pinned = PINNED_SWAP_DECIMALS.get(side.mint);
    if (pinned !== undefined) {
      if (side.decimals !== pinned) throw new Error(`${side.symbol} is listed with the wrong decimals. Nothing was swapped.`);
      continue;
    }
    if (!toRead.some((item) => item.mint === side.mint)) toRead.push(side);
  }
  if (!toRead.length) return;
  const read = (): Promise<Array<RawMintAccount | null>> =>
    deps.getAccounts
      ? deps.getAccounts(toRead.map((side) => side.mint))
      : mainnetConnection()
          .getMultipleAccountsInfo(toRead.map((side) => new PublicKey(side.mint)), "confirmed")
          .then((infos) => infos.map((info) => (info ? { owner: info.owner.toBase58(), data: new Uint8Array(info.data), executable: info.executable } : null)));
  let accounts: Array<RawMintAccount | null>;
  try {
    accounts = await read();
  } catch (error) {
    if (isRateLimited(error)) throw new Error("Solana couldn't be reached to prove these coins' decimals. Nothing was swapped.");
    try {
      await (deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))))(400);
      accounts = await read();
    } catch {
      throw new Error("Solana couldn't be reached to prove these coins' decimals. Nothing was swapped.");
    }
  }
  if (accounts.length !== toRead.length) throw new Error("Solana returned an incomplete mint check. Nothing was swapped.");
  const byMint = new Map(toRead.map((side, i) => [side.mint, accounts[i]]));
  for (const side of sides) {
    if (PINNED_SWAP_DECIMALS.has(side.mint)) continue;
    const check = checkMintDecimals(side, byMint.get(side.mint));
    if (!check.ok) throw new Error(check.reason);
  }
}

export type PreparedSwap = {
  /** What was asked, so the swipe can rebuild the same swap. */
  request: SwapRequest;
  build: SwapBuildResponse;
  tx: VersionedTransaction;
  summary: TxSummary;
  cap: SwapCapResult;
  feeRaw: bigint;
  networkFeeLamports: number;
  /** True when the network fee is an estimate (the simulation failed, so its exact fee is unknown). */
  networkFeeEstimated: boolean;
  /** Rent paid once for the fee wallet's token account when this swap creates it. */
  setupRentLamports: number;
  /** Simulated SOL leaving the wallet, excluding the network fee (null when simulation failed). */
  simulatedOutflowLamports: number | null;
  /** Audit M2: independent valuation of the input (null for SOL input). */
  valuation?: InputValuation | null;
  preparedAt: number;
};

/** Priority fee in the exact message, read from its ComputeBudget instructions. */
export function swapComputeBudget(tx: VersionedTransaction) {
  const keys = tx.message.staticAccountKeys;
  return readComputeBudget(tx.message.compiledInstructions.map((ix) => ({ programId: keys[ix.programIdIndex]?.toBase58() ?? "", data: ix.data })));
}

/** Asks /api/swap-build and checks the transaction it returns (fee payer, signers, pair, priority cap). */
export async function fetchSwapBuild(args: SwapRequest): Promise<{ body: SwapBuildResponse; tx: VersionedTransaction; bytes: Uint8Array }> {
  const res = await fetch("/api/swap-build", {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ flow: args.flow ?? "swap", inputMint: args.inputMint, outputMint: args.outputMint, amount: args.amountRaw, slippageBps: args.slippageBps, userPublicKey: args.user }),
  });
  const body = (await res.json().catch(() => null)) as (SwapBuildResponse & { error?: string }) | null;
  if (!res.ok || !body?.transaction) throw new Error(body?.error ?? "Couldn't build the swap right now.");

  const bytes = Buffer.from(body.transaction, "base64");
  const tx = VersionedTransaction.deserialize(bytes);
  const user = new PublicKey(args.user);
  // Never trust the builder blindly: our wallet pays, nobody else signs, and it's the pair we asked for.
  if (!tx.message.staticAccountKeys[0]?.equals(user)) throw new Error("The swap came back with the wrong fee payer. Nothing was signed.");
  if (tx.message.header.numRequiredSignatures !== 1) throw new Error("The swap needs an extra signer. Nothing was signed.");
  if (body.quote.inputMint !== args.inputMint || body.quote.outputMint !== args.outputMint || body.quote.inAmount !== args.amountRaw) {
    throw new Error("The swap came back for a different pair or amount. Nothing was signed.");
  }
  assertPriorityWithinCap(swapComputeBudget(tx), SWAP_PRIORITY_GUARD_LAMPORTS);
  // H3: fee terms pinned to this build's config, then every instruction decoded and allowlisted.
  const feeErr = checkSwapFeeTerms(body, undefined, args.flow ?? "swap");
  if (feeErr) throw new Error(feeErr);
  const { keys } = await resolveKeys(mainnetConnection(), tx, "mainnet");
  const verdict = verifySwapTx(tx, body, args.user, keys, undefined, body.quote, args.flow ?? "swap");
  if (!verdict.ok) throw new Error(verdict.reason);
  return { body, tx, bytes };
}

async function liveAccountRent(dataSize: number, c: Pick<Connection, "getMinimumBalanceForRentExemption"> = mainnetConnection()): Promise<number> {
  try {
    const rent = await c.getMinimumBalanceForRentExemption(dataSize);
    return Number.isFinite(rent) && rent > 0 ? rent : step3RentFallbackLamports(dataSize);
  } catch {
    return step3RentFallbackLamports(dataSize);
  }
}

type AccountSizeConnection = Pick<Connection, "getLatestBlockhash" | "simulateTransaction">;

/**
 * Exact Token-2022 ATA size from the token program itself. GetAccountDataSize is instruction 21;
 * extension type 7 is ImmutableOwner, the extension every ATA receives. The program adds every
 * account extension the mint requires and returns the size as a little-endian u64. Simulation only:
 * nothing is signed or sent. Malformed or failed reads throw, so the caller never budgets a guess.
 */
export async function token2022AtaSize(c: AccountSizeConnection, user: string, mint: string): Promise<number> {
  const { blockhash } = await c.getLatestBlockhash("confirmed");
  const ix = new TransactionInstruction({
    programId: new PublicKey(TOKEN_2022_PROGRAM_ID),
    keys: [{ pubkey: new PublicKey(mint), isSigner: false, isWritable: false }],
    data: Buffer.from([21, 7, 0]),
  });
  const tx = new VersionedTransaction(
    new TransactionMessage({ payerKey: new PublicKey(user), recentBlockhash: blockhash, instructions: [ix] }).compileToV0Message(),
  );
  const sim = await c.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
  const returned = sim.value.returnData;
  if (sim.value.err || returned?.programId !== TOKEN_2022_PROGRAM_ID || returned.data[1] !== "base64") {
    throw new Error("Couldn't read this Token-2022 account size.");
  }
  const bytes = Buffer.from(returned.data[0], "base64");
  if (bytes.length !== 8) throw new Error("Couldn't read this Token-2022 account size.");
  const size = bytes.readBigUInt64LE(0);
  if (size < 170n || size > 10_000n) throw new Error("Couldn't read this Token-2022 account size.");
  return Number(size);
}

export async function prepareMainnetSwap(args: SwapRequest): Promise<PreparedSwap> {
  const { body, tx, bytes } = await fetchSwapBuild(args);
  const user = new PublicKey(args.user);

  const summary = await summarizeTx(mainnetConnection(), bytes, user, "mainnet");
  let networkFeeLamports = summary.simulation.ok ? Math.round(summary.simulation.feeSol * LAMPORTS) : 0;
  let networkFeeEstimated = false;
  if (!summary.simulation.ok) {
    // Still show what the fee would be: the cluster's fee for this exact message, else our upper bound.
    networkFeeEstimated = true;
    try {
      const r = await mainnetConnection().getFeeForMessage(tx.message, "confirmed");
      networkFeeLamports = typeof r.value === "number" && r.value > 0 ? r.value : SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS;
    } catch {
      networkFeeLamports = SWAP_NETWORK_FEE_ESTIMATE_LAMPORTS;
    }
  }
  const simulatedOutflowLamports = summary.simulation.ok ? Math.max(0, Math.round(-(summary.simulation.solDelta + summary.simulation.feeSol) * LAMPORTS)) : null;
  const feeRaw = platformFeeRaw(body.fee, body.feeBps, body.quote.inAmount, body.quote.outAmount);
  const valuation = await valueSwapInput(body.quote.inputMint);
  const cap = swapCapCheck({
    ...(valuation ?? {}),
    capLamports: args.capLamports,
    inputMint: body.quote.inputMint,
    outputMint: body.quote.outputMint,
    inAmount: body.quote.inAmount,
    outAmount: body.quote.outAmount,
    feeRaw,
    feeSide: body.fee?.side ?? null,
    swapUsdValue: body.quote.swapUsdValue,
    solPriceUsd: args.solPriceUsd,
    simulatedOutflowLamports,
  });
  return {
    request: args,
    build: body,
    tx,
    summary,
    cap,
    feeRaw,
    networkFeeLamports,
    networkFeeEstimated,
    setupRentLamports: body.createsFeeAccount ? await liveAccountRent(165) : 0,
    simulatedOutflowLamports,
    valuation,
    preparedAt: Date.now(),
  };
}

/** A rebuilt swap that no longer matches the review: the confirm sheet asks for a new review. */
export class SwapNeedsReviewError extends Error {
  readonly needsReview = true;
}

export type SendSwapDeps = {
  build?: (args: SwapRequest) => Promise<{ body: SwapBuildResponse; tx: VersionedTransaction }>;
  signAndSend?: typeof signAndSendVersioned;
  /** Checks the exact transaction about to be signed (default: allowlist + fee pin + re-simulation). */
  verify?: (tx: VersionedTransaction, body: SwapBuildResponse, p: PreparedSwap) => Promise<void>;
};

/** H3: decode/allowlist and re-simulate the exact bytes that will be signed. Throws to stop. */
export async function verifyBeforeSigning(tx: VersionedTransaction, body: SwapBuildResponse, p: PreparedSwap): Promise<void> {
  const connection = mainnetConnection();
  const { keys } = await resolveKeys(connection, tx, "mainnet");
  // Audit M6/#4: the Jupiter instruction must enforce the input and minimum the user REVIEWED (p.build), not the rebuild's.
  const shape = verifySwapTx(tx, body, p.request.user, keys, undefined, p.build.quote, p.request.flow ?? "swap");
  if (!shape.ok) throw new Error(shape.reason);
  // H4: watch the user's output account (even one this swap creates) and the fee account.
  const watch = swapWatchAccounts(body, p.request.user);
  const sim = await summarizeTx(connection, tx.serialize(), new PublicKey(p.request.user), "mainnet", { alsoWatch: swapWatchList(watch) });
  const resim = checkResimulation(sim, body, p.simulatedOutflowLamports, watch);
  if (!resim.ok) throw new SwapNeedsReviewError(resim.reason);
}

/**
 * After the swipe: rebuild the swap now (fresh quote + fresh blockhash), check it against what the
 * user confirmed (pair, amount, fee terms, fee account, minimum received within slippage, cap,
 * priority fee), then sign in memory and land it (send, rebroadcast every ~2 s, poll).
 */
export async function sendPreparedSwap(p: PreparedSwap, onSent?: (sig: string) => void, deps: SendSwapDeps = {}): Promise<string> {
  if (!p.summary.simulation.ok) throw new Error("The simulation failed, so this swap wasn't sent.");
  if (!p.cap.ok) throw new Error(p.cap.reason);
  const { body, tx } = await (deps.build ?? fetchSwapBuild)(p.request);
  const check = checkRebuiltSwap(p.build, body);
  if (!check.ok) throw new SwapNeedsReviewError(check.reason);
  // Cap on the rebuilt quote; SOL outflow from the reviewed simulation (same input amount, same accounts).
  const cap = swapCapCheck({
    ...(p.valuation ?? {}),
    capLamports: p.request.capLamports,
    inputMint: body.quote.inputMint,
    outputMint: body.quote.outputMint,
    inAmount: body.quote.inAmount,
    outAmount: body.quote.outAmount,
    feeRaw: platformFeeRaw(body.fee, body.feeBps, body.quote.inAmount, body.quote.outAmount),
    feeSide: body.fee?.side ?? null,
    swapUsdValue: body.quote.swapUsdValue,
    solPriceUsd: p.request.solPriceUsd,
    simulatedOutflowLamports: p.simulatedOutflowLamports,
  });
  if (!cap.ok) throw new SwapNeedsReviewError(cap.reason);
  await (deps.verify ?? verifyBeforeSigning)(tx, body, p);
  const signedBytes = Buffer.from(tx.message.serialize());
  return (deps.signAndSend ?? signAndSendVersioned)(
    tx,
    body.lastValidBlockHeight,
    (signing) => {
      // Last look at the exact bytes being signed: the very message that was verified and re-simulated.
      if (!Buffer.from(signing.message.serialize()).equals(signedBytes)) throw new Error("The swap changed after its final check. Nothing was signed.");
      assertPriorityWithinCap(swapComputeBudget(signing), SWAP_PRIORITY_GUARD_LAMPORTS);
    },
    onSent,
  );
}

export type SwapAccountState = {
  /** Rent for SolPortal's fee account if this pair's fee account doesn't exist yet. */
  feeAccountSetupLamports: number;
  /** Rent for the user's output token account if it doesn't exist yet. */
  outputAtaRentLamports: number;
  /** Rent Jupiter holds briefly for the wSOL wrap account (SOL on either side, no wSOL account yet). */
  wsolTempRentLamports: number;
};

/**
 * Which token accounts this swap would have to open, read before quoting (read-only RPC, no key).
 * Matches swap-build: fee account = fee wallet's classic-SPL ATA of the treasury mint; Jupiter uses
 * the user's ATA of the output mint and wraps / unwraps SOL through the user's wSOL ATA.
 */
export async function swapAccountState(
  user: string,
  inputMint: string,
  outputMint: string,
  flow: SwapFlow = "swap",
): Promise<SwapAccountState> {
  const c = mainnetConnection();
  // Fees off (mainnet-fees.ts): no fee account to open, so none is budgeted.
  const fee = flow !== "stake" && mainnetFeesEnabled() ? pickFeeMint(inputMint, outputMint) : null;
  const solSide = inputMint === WSOL_MINT || outputMint === WSOL_MINT;
  const outIsSol = outputMint === WSOL_MINT;
  let outProgram = TOKEN_PROGRAM_ID;
  if (!outIsSol) {
    const mintInfo = await c.getAccountInfo(new PublicKey(outputMint), "confirmed");
    if (mintInfo) outProgram = mintInfo.owner.toBase58();
  }
  const feeAta = fee
    ? findAssociatedTokenAddress(feeWalletAddress(), fee.mint, TOKEN_PROGRAM_ID)
    : null;
  const outAta = outIsSol ? null : findAssociatedTokenAddress(user, outputMint, outProgram);
  const wsolAta = solSide ? findAssociatedTokenAddress(user, WSOL_MINT, TOKEN_PROGRAM_ID) : null;
  const keys = [feeAta, outAta, wsolAta];
  const present = keys.filter((k): k is string => Boolean(k));
  const infos = present.length
    ? await c.getMultipleAccountsInfo(
        present.map((k) => new PublicKey(k)),
        "confirmed",
      )
    : [];
  const exists = (k: string | null) => (k ? Boolean(infos[present.indexOf(k)]) : true);
  const classicMissing = [feeAta, wsolAta].some((k) => k && !exists(k)) || (outProgram === TOKEN_PROGRAM_ID && !exists(outAta));
  const classicRent = classicMissing ? await liveAccountRent(165, c) : TOKEN_ACCOUNT_RENT;
  let outputRent = 0;
  if (!exists(outAta)) {
    if (outProgram === TOKEN_2022_PROGRAM_ID) {
      outputRent = await liveAccountRent(await token2022AtaSize(c, user, outputMint), c);
    } else if (outProgram === TOKEN_PROGRAM_ID) {
      outputRent = classicRent;
    } else {
      throw new Error("This output mint isn't owned by a token program SolPortal can budget.");
    }
  }
  return {
    feeAccountSetupLamports: exists(feeAta) ? 0 : classicRent,
    outputAtaRentLamports: outputRent,
    wsolTempRentLamports: exists(wsolAta) ? 0 : classicRent,
  };
}
