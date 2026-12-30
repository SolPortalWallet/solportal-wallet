// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Fail-closed check between "the quote the user approved" and "the Instaswap order that was actually created"
 * (audit M8). Instaswap's walletless swap-lite takes no minimum-out parameter, so nothing upstream binds the
 * order to the quote on screen. This pure rule is what binds it on our side: it runs on the server right after
 * swap-lite answers, and again in the browser after /api/xchain/swap answers and BEFORE the SOL deposit is
 * prepared or signed. Any failure means no transaction is built; the unfunded order expires on its own.
 *
 * Fields it reads (swap-lite reply, trimmed by trimSwap, plus the server's echo):
 *   swap.id, swap.depositAddress, swap.depositAmount (depositAmountExact), swap.depositNetwork / depositToken,
 *   swap.estimatedOut, swap.depositMemo, swap.expiresAt, the echoed `to` and `recipientAddress`; and from
 *   quote-lite: estimatedOut, feeBreakdown (amountUsd per line), depositAmountUsd, estimatedOutUsd.
 *
 * The echoed `to` / `recipientAddress` are only as good as the server that sends them: since the
 * B-M2 fix the server proves both with an owner-token status read (verifyForwardStatus) before
 * answering, instead of echoing its own request. The floor below is still an order check, never
 * a delivery guarantee — Instaswap takes no min-out and holds the deposit.
 */
import { isSolanaAddress } from "./address.ts";
import { XCHAIN_TARGETS } from "./xchain-targets.ts";
import { DEPOSIT_DRIFT, decimalToScaled18, otherQuoteSolEquivalent, validateXchainRecipient, TON_TO_SOL_FROM_ID, TON_TO_SOL_TO_ID, XCHAIN_MAX_SOL, XCHAIN_MAX_TON_NANO, XCHAIN_EXPIRY_MARGIN_MS, XCHAIN_REVERSE_EXPIRY_MARGIN_MS, decimalToNano, sameRecipientAddress, solDecimal, toNum, validateTonAddress, type FeeItem, type XchainQuote, type XchainSwap, type XchainTonQuote, type XchainTonSwap, type OtherToSolFromId, type XchainOtherQuote, type XchainOtherSwap } from "./xchain.ts";

/**
 * Largest drop allowed between the output the user approved and the created order's estimatedOut, per SOL
 * deposited: 1%. Same figure as DEPOSIT_DRIFT (the deposit-amount rounding allowance), and wider than the
 * 0.5% Jupiter slippage the Solana swap uses, because the approved quote can be up to ~30 s old (the sheet
 * refreshes every 30 s) and a cross-chain route moves more in that time.
 */
export const XCHAIN_OUT_TOLERANCE = 0.01;

/**
 * Cap on the swap's service cost as a share of the deposit's USD value: Instaswap's fee + SolPortal's affiliate
 * fee + any sub-affiliate fee + the hidden route spread, network (gas) fees excluded. 5%: Instaswap publishes
 * 0.3–1% route fees, so anything near 5% means a mispriced route or a fee setting gone wrong. A forward quote that does not price it
 * (depositAmountUsd plus fee lines or estimatedOutUsd) is refused rather than waved through unchecked.
 */
export const XCHAIN_MAX_SERVICE_FEE = 0.05;

export type XchainGuardReason = "missing_fields" | "mismatch_target" | "mismatch_recipient" | "mismatch_deposit" | "mismatch_amount" | "worse_rate" | "fee_too_high" | "expiry_too_soon";

export type XchainGuardResult =
  | { ok: true; /** Order-check floor: the order is refused below this. Delivery is not guaranteed. */ minReceived: number; expectedOut: number; /** Service fee share, null when the quote doesn't price it. */ serviceFee: number | null }
  | { ok: false; reason: XchainGuardReason; error: string };

/** What the user saw and approved on the form. */
export type XchainApproved = {
  amountSol: string;
  to: string;
  recipientAddress: string;
  /** estimatedOut of the quote on screen when the user tapped Review. */
  estimatedOut: number;
  quote?: Pick<XchainQuote, "fees" | "depositAmountUsd" | "estimatedOutUsd"> & Partial<Pick<XchainQuote, "estimatedOut">> | null;
};

/** What came back for the created order. Loosely typed on purpose: every field is checked, nothing is trusted. */
export type XchainCreated = {
  swap: Partial<XchainSwap> | null | undefined;
  to?: unknown;
  recipientAddress?: unknown;
  /** The server's fresh re-quote. Its estimatedOut raises the floor when the approved quote went stale low. */
  quote?: Pick<XchainQuote, "fees" | "depositAmountUsd" | "estimatedOutUsd"> & Partial<Pick<XchainQuote, "estimatedOut">> | null;
};

const isNetworkFee = (f: FeeItem) => /^(network|gas)/i.test(f.type);

/**
 * Service fee share of the deposit (network fees excluded): the larger of the priced non-network fee lines and
 * the implied cost (deposit USD − output USD − network USD). Null when there's no deposit USD or nothing priced.
 */
export function serviceFeeFraction(q: Pick<XchainQuote, "fees" | "depositAmountUsd" | "estimatedOutUsd"> | null | undefined): number | null {
  const dep = q?.depositAmountUsd ?? null;
  if (!q || dep === null || !(dep > 0)) return null;
  const priced = q.fees.filter((f) => f.amountUsd !== null);
  const lines = priced.filter((f) => !isNetworkFee(f));
  const network = priced.filter(isNetworkFee).reduce((s, f) => s + (f.amountUsd ?? 0), 0);
  const fromLines = lines.length ? lines.reduce((s, f) => s + (f.amountUsd ?? 0), 0) / dep : null;
  const implied = q.estimatedOutUsd !== null && q.estimatedOutUsd >= 0 ? (dep - q.estimatedOutUsd - network) / dep : null;
  if (fromLines === null && implied === null) return null;
  return Math.max(fromLines ?? 0, implied ?? 0);
}

/** The floor for a deposit of `depositSol` when the user approved `approvedOut` for `approvedSol`. */
export function minReceivedFor(approvedOut: number, approvedSol: number, depositSol: number, tol = XCHAIN_OUT_TOLERANCE): number {
  return approvedOut * (depositSol / approvedSol) * (1 - tol);
}

const fail = (reason: XchainGuardReason, error: string): XchainGuardResult => ({ ok: false, reason, error: `${error} Nothing was sent.` });

/**
 * Pure rule. OK only when the created order matches what the user approved: same coin, same recipient, a SOL
 * deposit on Solana to a decoded 32-byte address for (about) the approved amount within the send cap, no memo,
 * a real expiry still carrying the full margin at `now` (so a review screen left open cannot sign against a
 * dying order — the panel re-runs this at signing), an estimatedOut no worse than XCHAIN_OUT_TOLERANCE below
 * the higher of the approved quote and the server's fresh re-quote (scaled to the exact deposit), and a priced
 * service fee under XCHAIN_MAX_SERVICE_FEE. A missing field fails closed.
 */
export function checkXchainOrder(approved: XchainApproved, created: XchainCreated, now = Date.now()): XchainGuardResult {
  const askedSol = Number(solDecimal(approved.amountSol));
  const approvedOut = toNum(approved.estimatedOut);
  if (!(askedSol > 0) || approvedOut === null || !(approvedOut > 0) || !approved.to || !approved.recipientAddress) {
    return fail("missing_fields", "The quote you approved is incomplete. Get a fresh quote.");
  }
  const s = created.swap;
  const createdOut = toNum(s?.estimatedOut);
  const deposit = solDecimal(s?.depositAmount);
  if (!s || typeof s.id !== "string" || !s.id || typeof s.depositAddress !== "string" || !deposit || createdOut === null || !(createdOut > 0) || typeof created.to !== "string" || typeof created.recipientAddress !== "string") {
    return fail("missing_fields", "The swap provider's order is missing details we need to check it.");
  }
  if (created.to.toLowerCase() !== approved.to.toLowerCase()) return fail("mismatch_target", "The order is for a different coin than you chose.");
  if (!sameRecipientAddress(created.recipientAddress.trim(), approved.recipientAddress.trim())) return fail("mismatch_recipient", "The order would deliver to a different address than yours.");
  if (!isSolanaAddress(s.depositAddress)) return fail("mismatch_deposit", "The swap provider returned an invalid Solana deposit address.");
  if (s.depositMemo !== null) return fail("mismatch_deposit", "This route needs a deposit memo SolPortal's beta send can't attach, so this swap is turned off.");
  if ((s.depositNetwork ?? "").toLowerCase() !== "sol" || (s.depositToken ?? "").toLowerCase() !== "sol") return fail("mismatch_deposit", "The swap provider asked for a deposit that isn't SOL on Solana.");
  const depositSol = Number(deposit);
  if (depositSol > XCHAIN_MAX_SOL + 1e-12 || Math.abs(depositSol - askedSol) > askedSol * DEPOSIT_DRIFT) {
    return fail("mismatch_amount", "The swap provider asked for a different deposit amount than you approved.");
  }
  const expiry = typeof s.expiresAt === "string" ? new Date(s.expiresAt).getTime() : NaN;
  if (!Number.isFinite(expiry) || expiry <= now + XCHAIN_EXPIRY_MARGIN_MS)
    return fail("expiry_too_soon", "The deposit address expires too soon. Get a fresh quote.");
  // A quote whose refresh failed can sit stale on screen: if the market rose, the server's fresh
  // re-quote is the honest baseline, so the floor comes from whichever quote is higher.
  const freshOut = toNum(created.quote?.estimatedOut);
  const baselineOut = freshOut !== null && freshOut > approvedOut ? freshOut : approvedOut;
  const minReceived = minReceivedFor(baselineOut, askedSol, depositSol);
  if (createdOut < minReceived) {
    return fail("worse_rate", `The order would pay about ${createdOut} instead of the ${baselineOut} quoted (more than ${XCHAIN_OUT_TOLERANCE * 100}% worse). Get a fresh quote.`);
  }
  const fees = [serviceFeeFraction(approved.quote), serviceFeeFraction(created.quote)].filter((f): f is number => f !== null);
  const serviceFee = fees.length ? Math.max(...fees) : null;
  if (serviceFee === null) return fail("missing_fields", "The quote doesn't price this route's fees, so SolPortal can't check them. Get a fresh quote.");
  if (serviceFee > XCHAIN_MAX_SERVICE_FEE) {
    return fail("fee_too_high", `Fees on this route are about ${(serviceFee * 100).toFixed(1)}% of your SOL, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit.`);
  }
  return { ok: true, minReceived, expectedOut: createdOut, serviceFee };
}

/* ---------------- reverse order (ton.ton -> sol.sol) ---------------- */

/** What the user approved on the reverse form. */
export type TonToSolApproved = {
  amountTon: string;
  /** The user's own Solana address the SOL is delivered to. */
  recipientAddress: string;
  /** estimatedOut (SOL) of the quote on screen when the user tapped Review. */
  estimatedOut: number;
  quote?: Pick<XchainTonQuote, "fees" | "depositAmountUsd" | "estimatedOutUsd"> | null;
};

/** What came back for the created reverse order. Loosely typed: every field is checked. */
export type TonToSolCreated = {
  swap: Partial<XchainTonSwap> | null | undefined;
  direction?: unknown;
  from?: unknown;
  to?: unknown;
  recipientAddress?: unknown;
  quote?: Pick<XchainTonQuote, "fees" | "depositAmountUsd" | "estimatedOutUsd"> | null;
};

/**
 * The reverse binding check, run on the server after swap-lite + the status verification and
 * again in the browser before the TON deposit is signed. Stricter than the forward check where
 * the verified reply allows it: the deposit is EXACTLY the approved nanotons (no drift), the
 * memo is null, the address is the friendly workchain-0 form, and the expiry still has the
 * full margin at `now` — so a review screen left open cannot sign against a dying order.
 * Output floor and service-fee cap are the forward figures (1% / 5%).
 */
export function checkTonToSolOrder(approved: TonToSolApproved, created: TonToSolCreated, now = Date.now()): XchainGuardResult {
  const askedNano = decimalToNano(approved.amountTon);
  const approvedOut = toNum(approved.estimatedOut);
  if (askedNano === null || askedNano <= 0n || approvedOut === null || !(approvedOut > 0) || !approved.recipientAddress) {
    return fail("missing_fields", "The quote you approved is incomplete. Get a fresh quote.");
  }
  const s = created.swap;
  const createdOut = toNum(s?.estimatedOut);
  if (!s || typeof s.id !== "string" || !s.id || typeof s.depositAddress !== "string" || createdOut === null || !(createdOut > 0) || typeof created.recipientAddress !== "string") {
    return fail("missing_fields", "The swap provider's order is missing details we need to check it.");
  }
  if ((created.direction ?? s.direction) !== "ton_to_sol" || (created.from ?? s.from) !== TON_TO_SOL_FROM_ID || (created.to ?? s.to) !== TON_TO_SOL_TO_ID)
    return fail("mismatch_target", "The order is for a different route than you chose.");
  if (created.recipientAddress.trim() !== approved.recipientAddress.trim())
    return fail("mismatch_recipient", "The order would deliver to a different address than yours.");
  const deposit = validateTonAddress(s.depositAddress);
  if (!deposit.ok || deposit.bounceable === null || deposit.address.length !== 48)
    return fail("mismatch_deposit", "The swap provider returned an invalid TON deposit address.");
  if (s.depositNetwork !== "ton" || s.depositToken !== "TON" || s.depositMemo !== null)
    return fail("mismatch_deposit", "The swap provider asked for a deposit that isn't plain native GRAM.");
  const depositNano = decimalToNano(s.depositAmount);
  if (depositNano === null || depositNano !== askedNano || depositNano > XCHAIN_MAX_TON_NANO)
    return fail("mismatch_amount", "The swap provider asked for a different deposit amount than you approved.");
  const expiry = typeof s.expiresAt === "string" ? new Date(s.expiresAt).getTime() : NaN;
  if (!Number.isFinite(expiry) || expiry <= now + XCHAIN_REVERSE_EXPIRY_MARGIN_MS)
    return fail("expiry_too_soon", "The deposit address expires too soon. Get a fresh quote.");
  const minReceived = approvedOut * (1 - XCHAIN_OUT_TOLERANCE);
  if (createdOut < minReceived) {
    return fail("worse_rate", `The order would pay about ${createdOut} SOL instead of the ${approvedOut} SOL you approved (more than ${XCHAIN_OUT_TOLERANCE * 100}% worse). Get a fresh quote.`);
  }
  const fees = [serviceFeeFraction(approved.quote), serviceFeeFraction(created.quote)].filter((f): f is number => f !== null);
  const serviceFee = fees.length ? Math.max(...fees) : null;
  if (serviceFee !== null && serviceFee > XCHAIN_MAX_SERVICE_FEE) {
    return fail("fee_too_high", `Fees on this route are about ${(serviceFee * 100).toFixed(1)}% of your GRAM, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE * 100}% limit.`);
  }
  return { ok: true, minReceived, expectedOut: createdOut, serviceFee };
}

/* ---------------- reverse external deposit (ETH/BNB/BTC -> SOL) ---------------- */
export type OtherToSolApproved={from:OtherToSolFromId;amount:string;recipientAddress:string;refundAddress:string;estimatedOut:number;quote?:Pick<XchainOtherQuote,"fees"|"depositAmountUsd"|"estimatedOutUsd"|"estimatedOut">|null};
export type OtherToSolCreated={swap:Partial<XchainOtherSwap>|null|undefined;direction?:unknown;from?:unknown;to?:unknown;recipientAddress?:unknown;refundAddress?:unknown;quote?:Pick<XchainOtherQuote,"fees"|"depositAmountUsd"|"estimatedOutUsd"|"estimatedOut">|null};
export function checkOtherToSolOrder(approved:OtherToSolApproved,created:OtherToSolCreated,now=Date.now()):XchainGuardResult{
 const asked=decimalToScaled18(approved.amount); const approvedOut=toNum(approved.estimatedOut);
 if(asked===null||asked<=0n||approvedOut===null||!(approvedOut>0)||approvedOut>XCHAIN_MAX_SOL+1e-9||!approved.recipientAddress||!approved.refundAddress) return fail("missing_fields","The quote you approved is incomplete or over the beta limit. Get a fresh quote.");
 const s=created.swap; const createdOut=toNum(s?.estimatedOut);
 if(!s||typeof s.id!=="string"||!s.id||typeof s.depositAddress!=="string"||createdOut===null||!(createdOut>0)||createdOut>XCHAIN_MAX_SOL+1e-9||typeof created.recipientAddress!=="string") return fail("missing_fields","The swap provider's order is missing details we need to check it.");
 if((created.direction??s.direction)!=="other_to_sol"||(created.from??s.from)!==approved.from||(created.to??s.to)!==TON_TO_SOL_TO_ID) return fail("mismatch_target","The order is for a different route than you chose.");
 if(created.recipientAddress.trim()!==approved.recipientAddress.trim()) return fail("mismatch_recipient","The order would deliver to a different address than yours.");
 if(created.refundAddress!==undefined&&(typeof created.refundAddress!=="string"||!sameRecipientAddress(created.refundAddress.trim(),approved.refundAddress))) return fail("mismatch_recipient","Swap provider's refund address isn't yours.");
 const target=XCHAIN_TARGETS[approved.from];
 const dep=validateXchainRecipient(target.chain,s.depositAddress);
 if(!dep.ok||sameRecipientAddress(dep.address,approved.refundAddress)) return fail("mismatch_deposit",`The swap provider returned an invalid ${target.symbol} deposit address.`);
 const [net]=approved.from.split(".");
 if(s.depositNetwork!==net||s.depositToken!==target.symbol||s.depositMemo!==null) return fail("mismatch_deposit",`The swap provider asked for a deposit that isn't plain native ${target.symbol}.`);
 if(decimalToScaled18(s.depositAmount)!==asked) return fail("mismatch_amount","The swap provider asked for a different deposit amount than you approved.");
 const expiry=typeof s.expiresAt==="string"?new Date(s.expiresAt).getTime():NaN;
 if(!Number.isFinite(expiry)||expiry<=now+XCHAIN_EXPIRY_MARGIN_MS) return fail("expiry_too_soon","The deposit address expires too soon. Get a fresh quote.");
 const minReceived=approvedOut*(1-XCHAIN_OUT_TOLERANCE);
 if(createdOut<minReceived) return fail("worse_rate",`The order would pay about ${createdOut} SOL instead of the ${approvedOut} SOL you approved. Get a fresh quote.`);
 const quotes=[approved.quote,created.quote].filter(Boolean) as Array<Pick<XchainOtherQuote,"fees"|"depositAmountUsd"|"estimatedOutUsd"|"estimatedOut">>;
 if(!quotes.length) return fail("missing_fields","The quote doesn't price this route, so SolPortal can't check the beta limit. Get a fresh quote.");
 for(const q of quotes){const equiv=otherQuoteSolEquivalent(q); if(equiv===null) return fail("missing_fields","The quote doesn't price this route, so SolPortal can't check the beta limit. Get a fresh quote."); if(equiv>XCHAIN_MAX_SOL+1e-9) return fail("mismatch_amount","This swap is over SolPortal's 1 SOL-equivalent beta limit.");}
 const fees=quotes.map(q=>serviceFeeFraction(q)).filter((f):f is number=>f!==null);
 const serviceFee=fees.length?Math.max(...fees):null;
 if(serviceFee===null) return fail("missing_fields","The quote doesn't price this route's fees, so SolPortal can't check them. Get a fresh quote.");
 if(serviceFee>XCHAIN_MAX_SERVICE_FEE) return fail("fee_too_high",`Fees on this route are about ${(serviceFee*100).toFixed(1)}% of your ${target.symbol}, over SolPortal's ${XCHAIN_MAX_SERVICE_FEE*100}% limit.`);
 return {ok:true,minReceived,expectedOut:createdOut,serviceFee};
}
