// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Builds an unsigned mainnet swap transaction for the Mainnet Wallet (beta):
 * Jupiter quote (with the platform fee when the pair has a treasury mint) -> /swap-instructions
 * -> one v0 transaction [compute budget, (create fee ATA idempotently), setup, swap, cleanup].
 *
 * Never signs and never sends. The client decodes, simulates through /api/rpc, shows the result
 * and signs in memory only after the user swipes. The Jupiter key and the Helius key stay here.
 */
import { Buffer } from "buffer";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@/lib/vela/spl-lite";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { buildQuoteUrl, JUPITER_API, PLATFORM_FEE_BPS } from "@/lib/vela/jupiter";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { jupHeaders } from "@/lib/vela/jupiter-api.server";
import { pickFeeMint, type SwapBuildRequestBody, type SwapBuildResponse } from "@/lib/vela/mainnet-swap";
import { heliusRpcUrl } from "@/lib/rpc-proxy.server";
import { SWAP_PRIORITY_LEVEL, SWAP_PRIORITY_MAX_LAMPORTS } from "@/lib/vela/priority-fee";
import { routeText } from "@/lib/vela/swap-quote";
import { stakeQuoteError, stakeRequestError } from "@/lib/vela/mainnet-stake";
import { requireUpstream } from "@/lib/upstream-budget.server";

/** Local dev without HELIUS_API_KEY falls back to the public RPC (reads only; nothing is sent from here). */
function rpcUrl(): string {
  return heliusRpcUrl() ?? "https://api.mainnet-beta.solana.com";
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  await requireUpstream(rpcUrl());
  const res = await fetch(rpcUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8_000),
  });
  const body = (await res.json().catch(() => null)) as { result?: T; error?: { message?: string } } | null;
  if (!res.ok || !body || body.error || body.result === undefined) throw new Error("RPC unavailable");
  return body.result;
}

type JupIx = { programId: string; accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>; data: string };
type JupSwapIxs = {
  computeBudgetInstructions?: JupIx[];
  setupInstructions?: JupIx[];
  swapInstruction?: JupIx;
  cleanupInstruction?: JupIx | null;
  otherInstructions?: JupIx[];
  addressLookupTableAddresses?: string[];
  error?: string;
};

function toIx(ix: JupIx): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(ix.data, "base64"),
  });
}

/** Default priority when Jupiter's own estimate is missing (its simulation fails before the fee ATA exists). */
const FALLBACK_MICRO_LAMPORTS = 20_000;
const COMPUTE_BUDGET = ComputeBudgetProgram.programId.toBase58();

/**
 * Upstream (Jupiter) error text is shown to the user only when it is a short plain sentence;
 * anything else (URLs, stack traces, JSON, long text) becomes the generic fallback (audit L6).
 */
export function upstreamErrorText(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const text = raw.trim();
  if (!text || text.length > 120 || /https?:|[{}<>\\[\]`]|\bat\s+\S+\s+\(|api[-_]?key/i.test(text)) return fallback;
  return /^[\w\s.,:;'"()%/+-]+$/.test(text) ? text : fallback;
}

export class SwapBuildError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

async function loadLookupTables(addresses: string[]): Promise<AddressLookupTableAccount[]> {
  if (!addresses.length) return [];
  const res = await rpc<{ value: Array<{ data: [string, string] } | null> }>("getMultipleAccounts", [addresses, { encoding: "base64" }]);
  return res.value.flatMap((acc, i) =>
    acc ? [new AddressLookupTableAccount({ key: new PublicKey(addresses[i]!), state: AddressLookupTableAccount.deserialize(Buffer.from(acc.data[0], "base64")) })] : [],
  );
}

export async function buildMainnetSwap(req: SwapBuildRequestBody): Promise<SwapBuildResponse> {
  const user = new PublicKey(req.userPublicKey);
  const staking = req.flow === "stake";
  if (staking) {
    const error = stakeRequestError(req);
    if (error) throw new SwapBuildError(error, 422);
  }
  // Stake never pays a SolPortal fee. Normal swaps follow the mainnet fee switch.
  const fee = !staking && mainnetFeesEnabled() ? pickFeeMint(req.inputMint, req.outputMint) : null;
  const feeBps = fee ? PLATFORM_FEE_BPS : 0;
  const feeOwner = new PublicKey(feeWalletAddress());
  const feeAccount = fee ? getAssociatedTokenAddressSync(new PublicKey(fee.mint), feeOwner, true, TOKEN_PROGRAM_ID) : null;

  // 1. quote (fee bps decided here so quote and swap agree)
  await requireUpstream(JUPITER_API, 2);
  const quoteRes = await fetch(
    // V2 route instructions: their amounts sit at fixed offsets, so the client can decode and bind them (audit M6).
    buildQuoteUrl({ inputMint: req.inputMint, outputMint: req.outputMint, amount: req.amount, slippageBps: req.slippageBps, platformFeeBps: feeBps, instructionVersion: "V2" }, JUPITER_API),
    { headers: jupHeaders({ accept: "application/json" }), signal: AbortSignal.timeout(8_000) },
  );
  const quote = (await quoteRes.json().catch(() => null)) as Record<string, unknown> | null;
  if (!quoteRes.ok || !quote || typeof quote.outAmount !== "string") {
    throw new SwapBuildError(upstreamErrorText(quote?.error, "No route for this swap right now."), quoteRes.status >= 400 && quoteRes.status < 500 ? 422 : 502);
  }

  const quotedFee = quote.platformFee as { amount?: unknown; feeBps?: unknown } | null | undefined;
  if (feeBps > 0 && (!quotedFee || typeof quotedFee.amount !== "string" || quotedFee.feeBps !== feeBps)) {
    throw new SwapBuildError("Jupiter didn't quote SolPortal's fee rate. Nothing was built.", 502);
  }

  if (staking) {
    const error = stakeQuoteError({
      inputMint: String(quote.inputMint),
      outputMint: String(quote.outputMint),
      inAmount: String(quote.inAmount),
      outAmount: String(quote.outAmount),
      slippageBps: Number(quote.slippageBps ?? req.slippageBps),
    });
    if (error) throw new SwapBuildError(error, 422);
  }

  // 2. does the fee wallet's token account exist? (else create it idempotently in this tx)
  let createsFeeAccount = false;
  if (feeAccount) {
    const info = await rpc<{ value: unknown | null }>("getAccountInfo", [feeAccount.toBase58(), { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
    createsFeeAccount = info.value === null;
  }

  // 3. instructions
  const ixRes = await fetch(`${JUPITER_API}/swap-instructions`, {
    method: "POST",
    headers: jupHeaders({ "content-type": "application/json", accept: "application/json" }),
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: user.toBase58(),
      ...(feeAccount ? { feeAccount: feeAccount.toBase58() } : {}),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      // Dynamic priority fee ("high"), capped; the client refuses anything above the cap before signing.
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { priorityLevel: SWAP_PRIORITY_LEVEL, maxLamports: SWAP_PRIORITY_MAX_LAMPORTS, global: false } },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const ixs = (await ixRes.json().catch(() => null)) as JupSwapIxs | null;
  if (!ixRes.ok || !ixs?.swapInstruction) throw new SwapBuildError(upstreamErrorText(ixs?.error, "Jupiter couldn't build this swap."), 502);

  const budget = (ixs.computeBudgetInstructions ?? []).map(toIx);
  // ComputeBudget SetComputeUnitPrice has discriminator 3.
  const hasPrice = budget.some((ix) => ix.programId.toBase58() === COMPUTE_BUDGET && ix.data[0] === 3);
  if (!hasPrice) budget.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: FALLBACK_MICRO_LAMPORTS }));
  const instructions: TransactionInstruction[] = [...budget];
  if (fee && feeAccount && createsFeeAccount) {
    instructions.push(createAssociatedTokenAccountIdempotentInstruction(user, feeAccount, feeOwner, new PublicKey(fee.mint), TOKEN_PROGRAM_ID));
  }
  instructions.push(...(ixs.otherInstructions ?? []).map(toIx), ...(ixs.setupInstructions ?? []).map(toIx), toIx(ixs.swapInstruction));
  if (ixs.cleanupInstruction) instructions.push(toIx(ixs.cleanupInstruction));

  const [tables, latest] = await Promise.all([
    loadLookupTables(ixs.addressLookupTableAddresses ?? []),
    rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]),
  ]);
  const message = new TransactionMessage({ payerKey: user, recentBlockhash: latest.value.blockhash, instructions }).compileToV0Message(tables);
  const tx = new VersionedTransaction(message);
  const bytes = tx.serialize();
  if (bytes.length > 1232) throw new SwapBuildError("This route is too large for one transaction. Try a smaller amount or another pair.", 422);

  const platformFee = quote.platformFee as { amount?: unknown } | null | undefined;
  return {
    transaction: Buffer.from(bytes).toString("base64"),
    lastValidBlockHeight: latest.value.lastValidBlockHeight,
    quote: {
      inputMint: String(quote.inputMint),
      outputMint: String(quote.outputMint),
      inAmount: String(quote.inAmount),
      outAmount: String(quote.outAmount),
      otherAmountThreshold: String(quote.otherAmountThreshold ?? quote.outAmount),
      priceImpactPct: String(quote.priceImpactPct ?? "0"),
      slippageBps: Number(quote.slippageBps ?? req.slippageBps),
      route: routeText(
        Array.isArray(quote.routePlan)
          ? (quote.routePlan as Array<{ percent?: number; swapInfo?: { label?: string } }>).map((h) => ({
              percent: Number(h.percent ?? 100),
              swapInfo: { label: String(h.swapInfo?.label ?? "Unknown"), feeAmount: "0", feeMint: "" },
            }))
          : [],
      ),
      swapUsdValue: Number.isFinite(Number(quote.swapUsdValue)) && Number(quote.swapUsdValue) > 0 ? Number(quote.swapUsdValue) : null,
      platformFeeAmount: platformFee && typeof platformFee.amount === "string" ? platformFee.amount : null,
    },
    feeBps,
    fee,
    feeAccount: feeAccount?.toBase58() ?? null,
    createsFeeAccount,
  };
}
