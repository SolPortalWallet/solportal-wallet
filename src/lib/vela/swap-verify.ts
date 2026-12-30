// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * H3: the client never signs a swap just because /api/swap-build returned it. Before signing it
 *  1. pins the SolPortal fee terms to this build's own config (fee bps, fee mint/side, fee account =
 *     ATA of the build-time fee wallet), so a compromised or misconfigured server can't redirect fees;
 *  2. decodes every instruction and allows only what a Jupiter v6 swap needs (compute budget, wrapping
 *     SOL into the user's own wSOL account, creating the user's / the pinned fee account, closing the
 *     user's accounts back to the user, and the Jupiter program itself);
 *  3. re-simulates the exact bytes it is about to sign and compares them to what the user reviewed.
 */
import { Buffer } from "buffer";
import type { MessageAccountKeys, VersionedTransaction } from "@solana/web3.js";
import { decodeTxRisks, instructionsOf, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, type TxRisk } from "../../../extension/src/shared/tx-risk.ts";
import type { TxSummary, WatchedAccount } from "../../../extension/src/shared/summary.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, findAssociatedTokenAddress } from "@/lib/vela/pda";
import { feeWalletAddress } from "@/lib/vela/fee-wallet";
import { mainnetFeesEnabled } from "@/lib/vela/mainnet-fees";
import { PLATFORM_FEE_BPS } from "@/lib/vela/jupiter";
import { MAINNET_MAX_SLIPPAGE_BPS, minOutAfterSlippage, pickFeeMint, platformFeeRaw, quoteMathError, TREASURY_MINTS, WSOL_MINT, type SwapBuildResponse, type SwapFlow } from "@/lib/vela/mainnet-swap";
import { STAKE_SLIPPAGE_BPS, stakeFeeRefusal, stakeQuoteError } from "@/lib/vela/mainnet-stake";

export const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

export const SWAP_REFUSED = "This swap didn't pass SolPortal's safety check, so nothing was signed.";

export type FeePin = { feesEnabled: boolean; feeBps: number; feeWallet: string };

/** The fee terms this build of the app will accept. Read from build-time config, never from the server. */
export function clientFeePin(): FeePin {
  const on = mainnetFeesEnabled();
  return { feesEnabled: on, feeBps: on ? PLATFORM_FEE_BPS : 0, feeWallet: feeWalletAddress() };
}

/** Null when the server's fee terms are exactly what this client expects, else the reason. */
export function checkSwapFeeTerms(body: SwapBuildResponse, pin: FeePin = clientFeePin(), flow: SwapFlow = "swap"): string | null {
  if (flow === "stake") {
    const terms = stakeQuoteError(body.quote);
    if (terms) return `${SWAP_REFUSED} ${terms}`;
    return stakeFeeRefusal(body) ? `${SWAP_REFUSED} Staking charges no SolPortal fee, but this build asked for one.` : null;
  }
  const expected = pin.feesEnabled ? pickFeeMint(body.quote.inputMint, body.quote.outputMint) : null;
  if (!expected) {
    if (body.feeBps !== 0 || body.fee || body.feeAccount || body.createsFeeAccount || (body.quote.platformFeeAmount && body.quote.platformFeeAmount !== "0")) {
      return `${SWAP_REFUSED} It asked for a SolPortal fee this app doesn't charge.`;
    }
    return null;
  }
  if (body.feeBps !== pin.feeBps) return `${SWAP_REFUSED} The fee (${body.feeBps} bps) isn't SolPortal's ${pin.feeBps} bps.`;
  if (!body.fee || body.fee.mint !== expected.mint || body.fee.side !== expected.side || !(TREASURY_MINTS as readonly string[]).includes(body.fee.mint)) {
    return `${SWAP_REFUSED} The fee token doesn't match.`;
  }
  const account = findAssociatedTokenAddress(pin.feeWallet, expected.mint, TOKEN_PROGRAM_ID);
  if (body.feeAccount !== account) return `${SWAP_REFUSED} The fee would go to an account that isn't SolPortal's fee wallet.`;
  return null;
}

export type SwapTxCheck = { ok: true } | { ok: false; reason: string };

/* ---------------- Jupiter v6 route instruction (audit M6) ---------------- */

/** What the user approved: pair, exact input, and the minimum received that was shown. */
export type ApprovedSwapTerms = Pick<SwapBuildResponse["quote"], "inputMint" | "outputMint" | "inAmount" | "outAmount" | "otherAmountThreshold" | "slippageBps">;

/**
 * Anchor discriminators (sha256("global:<name>")[0..8]) of the Jupiter v6 ExactIn V2 instructions.
 * V2 puts every scalar argument straight after the discriminator (route plan last), so they sit at
 * fixed offsets and are exactly what the program deserializes. swap-build asks Jupiter for V2.
 *  route_v2:                 in_amount u64, quoted_out_amount u64, slippage_bps u16, platform_fee_bps u16, positive_slippage_bps u16, route_plan
 *  shared_accounts_route_v2: id u8, then the same fields
 * Accounts: route_v2 [user_transfer_authority, user_source, user_destination, source_mint, destination_mint, …];
 * shared_accounts_route_v2 [program_authority, user_transfer_authority, source, program_source, program_destination,
 * destination, source_mint, destination_mint, …].
 * V1 (route / shared_accounts_route) is refused on purpose: its amounts come AFTER the variable-length
 * route plan, and Anchor ignores trailing bytes, so reading them from the end could be spoofed and
 * reading them from the front means decoding ~180 AMM variants. ExactOut and token-ledger variants are
 * never built by SolPortal (ExactIn only), so they are refused too.
 */
export const JUPITER_ROUTE_V2_DISCRIMINATOR = "bb64facc31c4af14";
export const JUPITER_SHARED_ROUTE_V2_DISCRIMINATOR = "d19853937cfed8e9";

export type JupiterRouteArgs = {
  kind: "route_v2" | "shared_accounts_route_v2";
  inAmount: bigint;
  quotedOutAmount: bigint;
  slippageBps: number;
  platformFeeBps: number;
  positiveSlippageBps: number;
  /** Index of user_transfer_authority / source_mint / destination_mint in the instruction's accounts. */
  authorityIndex: number;
  sourceMintIndex: number;
  destinationMintIndex: number;
  destinationIndex: number;
};

/** Decodes the Jupiter route instruction's fixed arguments; null for anything else (fail closed). */
export function decodeJupiterRoute(data: Uint8Array): JupiterRouteArgs | null {
  if (data.length < 8) return null;
  const b = Buffer.from(data);
  const disc = b.subarray(0, 8).toString("hex");
  let at: number;
  let kind: JupiterRouteArgs["kind"];
  let idx: [number, number, number, number];
  if (disc === JUPITER_ROUTE_V2_DISCRIMINATOR) {
    kind = "route_v2";
    at = 8;
    idx = [0, 3, 4, 2];
  } else if (disc === JUPITER_SHARED_ROUTE_V2_DISCRIMINATOR) {
    kind = "shared_accounts_route_v2";
    at = 9; // id: u8
    idx = [1, 6, 7, 5];
  } else {
    return null;
  }
  // scalars (22 bytes) + the route plan's u32 length at least
  if (b.length < at + 22 + 4) return null;
  return {
    kind,
    inAmount: b.readBigUInt64LE(at),
    quotedOutAmount: b.readBigUInt64LE(at + 8),
    slippageBps: b.readUInt16LE(at + 16),
    platformFeeBps: b.readUInt16LE(at + 18),
    positiveSlippageBps: b.readUInt16LE(at + 20),
    authorityIndex: idx[0],
    sourceMintIndex: idx[1],
    destinationMintIndex: idx[2],
    destinationIndex: idx[3],
  };
}

/** Rounding slack (raw units) between the encoded minimum and the minimum shown to the user. */
export const MIN_OUT_ROUNDING_UNITS = 1n;

/** Null when the Jupiter instruction enforces exactly what was approved, else why not. */
export function checkJupiterRoute(data: Uint8Array, accounts: readonly string[], approved: ApprovedSwapTerms, user: string, expectedFeeBps: number, exactSlippageBps?: number): string | null {
  const r = decodeJupiterRoute(data);
  if (!r) return "It uses a Jupiter instruction SolPortal can't read.";
  if (accounts[r.authorityIndex] !== user) return "The swap isn't signed by your wallet.";
  if (accounts[r.sourceMintIndex] !== approved.inputMint || accounts[r.destinationMintIndex] !== approved.outputMint) return "The swap is for a different pair than you approved.";
  const destinations = [findAssociatedTokenAddress(user, approved.outputMint, TOKEN_PROGRAM_ID), findAssociatedTokenAddress(user, approved.outputMint, TOKEN_2022_PROGRAM_ID)];
  if (!destinations.includes(accounts[r.destinationIndex] ?? "")) return "The swap would send the output to someone else.";
  if (!/^\d+$/.test(approved.inAmount) || r.inAmount !== BigInt(approved.inAmount)) return "The swap spends a different amount than you approved.";
  if (r.platformFeeBps !== expectedFeeBps) return `The swap's fee (${r.platformFeeBps} bps) isn't the ${expectedFeeBps} bps you were shown.`;
  if (r.positiveSlippageBps !== 0) return "The swap would take part of any better price.";
  if (r.slippageBps > MAINNET_MAX_SLIPPAGE_BPS) return "The swap allows more slippage than SolPortal does.";
  if (exactSlippageBps !== undefined && r.slippageBps !== exactSlippageBps) return `The swap's slippage (${r.slippageBps} bps) isn't the ${exactSlippageBps} bps you were shown.`;
  if (!/^\d+$/.test(approved.otherAmountThreshold)) return "There is no approved minimum received.";
  const encodedMin = minOutAfterSlippage(r.quotedOutAmount, r.slippageBps);
  if (encodedMin + MIN_OUT_ROUNDING_UNITS < BigInt(approved.otherAmountThreshold)) return "The swap would accept less than the minimum you approved.";
  return null;
}

const no = (why: string): SwapTxCheck => ({ ok: false, reason: `${SWAP_REFUSED} ${why}` });

/**
 * Decodes and allowlists every top-level instruction. `keys` must resolve the lookup tables
 * (accounts that can't be resolved read as "" and fail the checks: stricter, never looser).
 */
export function verifySwapTx(
  tx: VersionedTransaction,
  body: SwapBuildResponse,
  user: string,
  keys?: MessageAccountKeys,
  pin: FeePin = clientFeePin(),
  /** Audit M6: the terms the user reviewed (default: this build's own quote). At swipe time, the reviewed build. */
  approved: ApprovedSwapTerms = body.quote,
  flow: SwapFlow = "swap",
): SwapTxCheck {
  const fee = checkSwapFeeTerms(body, pin, flow);
  if (fee) return { ok: false, reason: fee };
  // Audit M7: the quote's minimum and fee must add up; never take the server's numbers on trust.
  const math = quoteMathError(body);
  if (math) return no(math);
  const expectedFeeBps = flow !== "stake" && pin.feesEnabled && pickFeeMint(body.quote.inputMint, body.quote.outputMint) ? pin.feeBps : 0;
  const approvedTerms = approved;
  if (tx.message.staticAccountKeys[0]?.toBase58() !== user) return no("Your wallet isn't the fee payer.");
  if (tx.message.header.numRequiredSignatures !== 1) return no("It needs another signer.");

  const risks: TxRisk[] = decodeTxRisks(tx, user, keys);
  const danger = risks.find((r) => r.level === "danger");
  if (danger) return no(danger.message);

  const userWsol = findAssociatedTokenAddress(user, WSOL_MINT, TOKEN_PROGRAM_ID);
  const feeAccount = body.feeAccount;
  let jupiter = 0;
  for (const [i, ix] of instructionsOf(tx, keys).entries()) {
    const at = `(instruction ${i + 1})`;
    const op = ix.data[0];
    switch (ix.programId) {
      case COMPUTE_BUDGET_PROGRAM_ID:
        // 2 = SetComputeUnitLimit, 3 = SetComputeUnitPrice; the price cap is checked separately.
        if (op !== 2 && op !== 3) return no(`Unexpected compute-budget instruction ${at}.`);
        break;
      case SYSTEM_PROGRAM_ID: {
        // Only Transfer (u32 type 2) from you into your own wSOL account, to wrap SOL for the swap.
        const type = ix.data.length >= 4 ? Buffer.from(ix.data).readUInt32LE(0) : -1;
        if (type !== 2 || ix.accounts[0] !== user || ix.accounts[1] !== userWsol) return no(`Unexpected System Program instruction ${at}.`);
        if (body.quote.inputMint !== WSOL_MINT) return no(`It wraps SOL, but you're not swapping SOL ${at}.`);
        const lamports = ix.data.length >= 12 ? Buffer.from(ix.data).readBigUInt64LE(4) : -1n;
        if (lamports < 0n || lamports > BigInt(body.quote.inAmount)) return no(`It wraps more SOL than you're swapping ${at}.`);
        break;
      }
      case ASSOCIATED_TOKEN_PROGRAM_ID: {
        // Create / CreateIdempotent: [payer, ata, owner, mint, system, token program]
        if (ix.data.length > 0 && op !== 0 && op !== 1) return no(`Unexpected token-account instruction ${at}.`);
        const [payer, ata, owner, mint, , tokenProgram] = ix.accounts;
        if (payer !== user) return no(`Someone else pays for a token account ${at}.`);
        if (tokenProgram !== TOKEN_PROGRAM_ID && tokenProgram !== TOKEN_2022_PROGRAM_ID) return no(`Unknown token program ${at}.`);
        if (owner === user) break;
        const isFeeAta = feeAccount !== null && ata === feeAccount && owner === pin.feeWallet && mint === body.fee?.mint && ata === findAssociatedTokenAddress(pin.feeWallet, mint, tokenProgram);
        if (!isFeeAta) return no(`It opens a token account for someone else ${at}.`);
        if (!body.createsFeeAccount) return no(`It opens the fee account without saying so ${at}.`);
        break;
      }
      case TOKEN_PROGRAM_ID:
      case TOKEN_2022_PROGRAM_ID:
        // SyncNative (17) after wrapping; CloseAccount (9) of your own account back to you.
        if (op === 17) break;
        if (op === 9 && ix.accounts[1] === user && ix.accounts[2] === user) break;
        return no(`Unexpected token instruction ${at}: swaps never move tokens outside Jupiter.`);
      case JUPITER_V6_PROGRAM_ID: {
        jupiter += 1;
        if (feeAccount && !ix.accounts.includes(feeAccount)) return no(`The swap doesn't pay the fee to SolPortal's fee account ${at}.`);
        // Audit M6: the amounts the program will actually enforce, bound to what the user approved.
        const bind = checkJupiterRoute(ix.data, ix.accounts, approvedTerms, user, expectedFeeBps, flow === "stake" ? STAKE_SLIPPAGE_BPS : undefined);
        if (bind) return no(`${bind} ${at}`);
        break;
      }
      default:
        return no(`It calls a program SolPortal doesn't allow in swaps (${ix.programId.slice(0, 4)}…${ix.programId.slice(-4)}) ${at}.`);
    }
  }
  if (jupiter !== 1) return no("It isn't a single Jupiter swap.");
  return { ok: true };
}

/** Lamports of slack between the reviewed and the re-simulated SOL outflow (rent/fee rounding). */
export const RESIM_TOLERANCE_LAMPORTS = 10_000;

/**
 * Audit H4: the accounts the final re-simulation must watch, whoever owns them and even if the
 * swap creates them: the user's output account (classic and Token-2022 ATA, since the output
 * mint's program isn't known here), the user's wSOL account when SOL comes out, and the fee account.
 */
export type SwapWatch = { user: string; output: string[]; wsol: string | null; fee: string | null };

export function swapWatchAccounts(body: SwapBuildResponse, user: string): SwapWatch {
  const out = body.quote.outputMint;
  const outIsSol = out === WSOL_MINT;
  return {
    user,
    output: outIsSol ? [] : [findAssociatedTokenAddress(user, out, TOKEN_PROGRAM_ID), findAssociatedTokenAddress(user, out, TOKEN_2022_PROGRAM_ID)],
    wsol: outIsSol ? findAssociatedTokenAddress(user, WSOL_MINT, TOKEN_PROGRAM_ID) : null,
    fee: body.feeAccount,
  };
}

export function swapWatchList(w: SwapWatch): string[] {
  return [...w.output, ...(w.wsol ? [w.wsol] : []), ...(w.fee ? [w.fee] : [])];
}

/** Raw token amount an account held for `owner` and `mint` (0 when it didn't exist / wasn't theirs). */
function heldBy(a: WatchedAccount, when: "before" | "after", owner: string, mint: string): bigint {
  const o = when === "before" ? a.ownerBefore : a.ownerAfter;
  const m = when === "before" ? a.mintBefore : a.mintAfter;
  const amt = when === "before" ? a.amountBefore : a.amountAfter;
  return o === owner && m === mint && amt !== null ? BigInt(amt) : 0n;
}

/** Output-side fee may differ from the quote as the real output moves: allowed above the quote (2%). */
export const FEE_OVER_QUOTE_PCT = 2n;

/**
 * Compares the re-simulation of the exact bytes being signed with the reviewed one: it must succeed,
 * raise no dangerous change, take no more SOL than reviewed, and spend no token other than the input
 * (or the user's own wSOL wrap account) and no more of it than the quoted input amount.
 * Audit H4: it must also put at least the quoted minimum (otherAmountThreshold) of the output
 * token into the user's own output account (or that much SOL into the wallet when SOL comes out),
 * and the fee account must receive roughly the quoted SolPortal fee: the fee account merely being
 * listed in the swap instruction proves nothing about where the output or fee really goes.
 */
export function checkResimulation(sim: TxSummary, body: SwapBuildResponse, reviewedOutflowLamports: number | null, watch?: SwapWatch): SwapTxCheck {
  if (!sim.simulation.ok) return no(`The final simulation failed: ${sim.simulation.error.slice(0, 120)}`);
  const danger = sim.risks.find((r) => r.level === "danger");
  if (danger) return no(danger.message);
  const outflow = Math.max(0, Math.round(-(sim.simulation.solDelta + sim.simulation.feeSol) * 1e9));
  if (reviewedOutflowLamports === null) return no("There is no reviewed simulation to compare with.");
  if (outflow > reviewedOutflowLamports + RESIM_TOLERANCE_LAMPORTS) return no("It now takes more SOL than you reviewed.");
  for (const c of sim.simulation.tokenChanges) {
    if (!c.delta.startsWith("-")) continue;
    if (c.mint === WSOL_MINT) continue; // your own wrap account; SOL outflow is checked above
    if (c.mint !== body.quote.inputMint) return no(`It also spends a token you didn't choose (${c.mint.slice(0, 4)}…${c.mint.slice(-4)}).`);
    if (-BigInt(c.delta) > BigInt(body.quote.inAmount)) return no("It spends more of your token than you reviewed.");
  }

  // H4: what the user actually receives, and what the fee account actually receives.
  const watched = sim.simulation.watched;
  if (!watch || !watched) return no("It couldn't check what you'd receive.");
  const find = (a: string) => watched.find((w) => w.account === a);
  const q = body.quote;
  if (!/^\d+$/.test(q.otherAmountThreshold)) return no("The quote has no minimum received.");
  const minOut = BigInt(q.otherAmountThreshold);

  // Rent the user paid to open SolPortal's fee account this time (refundable rent isn't output lost).
  let feeRentLamports = 0n;
  let feeGain = 0n;
  if (body.feeAccount) {
    if (watch.fee !== body.feeAccount) return no("It couldn't check the fee account.");
    const f = find(body.feeAccount);
    if (!f || !body.fee) return no("It couldn't check the fee account.");
    const feeOwner = f.ownerAfter ?? f.ownerBefore;
    if (!feeOwner) return no("The fee account isn't a token account.");
    feeGain = heldBy(f, "after", feeOwner, body.fee.mint) - heldBy(f, "before", feeOwner, body.fee.mint);
    if (!f.existedBefore && f.existsAfter) {
      feeRentLamports = BigInt(f.postLamports) - (body.fee.mint === WSOL_MINT ? heldBy(f, "after", feeOwner, WSOL_MINT) : 0n);
    }
  }

  if (q.outputMint === WSOL_MINT) {
    // SOL out: Jupiter unwraps into the wallet. Count the wallet and its wSOL account together (so a
    // pre-existing wSOL balance being closed back to you isn't counted as swap output), add back the
    // network fee and the fee-account rent you paid, and allow the usual rounding slack.
    if (!watch.wsol) return no("It couldn't check the SOL you'd receive.");
    const w = find(watch.wsol);
    if (!w) return no("It couldn't check the SOL you'd receive.");
    const wallet = BigInt(Math.round((sim.simulation.solDelta + sim.simulation.feeSol) * 1e9));
    const gain = wallet + BigInt(w.postLamports - w.preLamports) + feeRentLamports;
    if (gain + BigInt(RESIM_TOLERANCE_LAMPORTS) < minOut) return no("You'd receive less SOL than the quoted minimum.");
  } else {
    let gain = 0n;
    for (const a of watch.output) {
      const w = find(a);
      if (!w) return no("It couldn't check the token you'd receive.");
      gain += heldBy(w, "after", watch.user, q.outputMint) - heldBy(w, "before", watch.user, q.outputMint);
    }
    if (gain < minOut) return no("You'd receive less than the quoted minimum.");
  }

  if (body.feeAccount && body.fee) {
    const side = body.fee.side;
    // Audit M7: recomputed from the quote's amounts and the pinned bps, never the server's fee amount.
    const expected = platformFeeRaw(body.fee, body.feeBps, q.inAmount, q.outAmount);
    let lo: bigint;
    let hi: bigint;
    if (side === "input") {
      lo = expected - expected / 100n - 1n;
      hi = expected + expected / 100n + 1n;
    } else {
      // The output-side fee follows the real output, which may land anywhere above the slippage floor.
      lo = (expected * BigInt(10_000 - Math.min(10_000, Math.max(0, q.slippageBps)))) / 10_000n - 1n;
      hi = expected + (expected * FEE_OVER_QUOTE_PCT) / 100n + 1n;
    }
    if (feeGain < lo || feeGain > hi) return no("The SolPortal fee it would take doesn't match the quoted fee.");
  }
  return { ok: true };
}
