// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Networks, RPC endpoints and the mainnet beta limits, all in one place.
 *
 * Mainnet goes through SolPortal's own JSON-RPC proxy (/api/rpc on the web app), which
 * holds the Helius API key server-side; devnet uses the public Solana devnet RPC.
 * If you change an `rpc` URL, change the matching entry in manifest.json `host_permissions`
 * (and the host check in scripts/package.mjs) too.
 * Never put an API key in this file: it ships inside the extension and anyone can read it.
 * The proxy is HTTP POST only (no websocket), so the extension polls instead of subscribing.
 */

import type { TxRisk } from "./tx-risk.ts";
import {
  assertPriorityWithinCap,
  BASE_FEE_LAMPORTS_PER_SIGNATURE,
  DAPP_PRIORITY_MAX_LAMPORTS,
  maxPriorityLamports,
  type ComputeBudgetRead,
} from "../../../src/lib/vela/priority-fee.ts";

export type Network = "devnet" | "mainnet";

export const MAINNET_RPC = "https://app.solportalwallet.com/api/rpc";
export const DEVNET_RPC = "https://api.devnet.solana.com";

export const NETWORKS: Record<
  Network,
  { chain: `solana:${string}`; rpc: string; label: string; badge: string; explorerSuffix: string; faucet: boolean }
> = {
  devnet: { chain: "solana:devnet", rpc: DEVNET_RPC, label: "Devnet", badge: "DEVNET", explorerSuffix: "?cluster=devnet", faucet: true },
  mainnet: { chain: "solana:mainnet", rpc: MAINNET_RPC, label: "Mainnet", badge: "MAINNET", explorerSuffix: "", faucet: false },
};

/** New installs start on devnet. */
export const DEFAULT_NETWORK: Network = "devnet";

/** Chains advertised to dApps through the Wallet Standard. */
export const SUPPORTED_CHAINS = ["solana:mainnet", "solana:devnet"] as const;

/**
 * Beta safety limit for dApp / site signing: the most SOL of value one mainnet transaction a
 * site asks to sign may send out of the wallet (simulated SOL loss, the network + priority fee the
 * wallet pays, plus tokens; audit H1 counts the fee).
 * Used by capStatus, batchCap and betaCheck (extension approvals and the web app's bridge).
 */
export const MAINNET_DAPP_CAP_SOL = 0.5;
/** Beta safety limit for a plain SOL Send (extension popup Send and the web app Send): 1 SOL. */
export const MAINNET_SEND_CAP_SOL = 1;
/**
 * The general 0.5 SOL beta limit (dApp signing, staking). Kept equal to MAINNET_DAPP_CAP_SOL;
 * plain sends use MAINNET_SEND_CAP_SOL and in-app swaps MAINNET_SWAP_CAP_SOL (web app).
 */
export const MAINNET_BETA_CAP_SOL = MAINNET_DAPP_CAP_SOL;
/** Version of the Terms of Service a user must accept (clickwrap) before using Mainnet. Bump to ask everyone again. */
export const TERMS_VERSION = "2026-12-18.3";
/** Mainnet needs the current Terms, including for a wallet already left on mainnet. Devnet never prompts. */
export function mainnetTermsPrompt(network: Network, acceptedCurrent: boolean): boolean {
  return network === "mainnet" && !acceptedCurrent;
}
export const MAINNET_TERMS_REFUSAL =
  "Open SolPortal and accept the current Terms of Service first. Nothing was connected or signed.";
/** Background choke point: only the exact current version passes on mainnet; devnet is untouched. */
export function mainnetTermsRefusal(network: Network, ack: unknown): string | null {
  return network === "mainnet" && ack !== TERMS_VERSION ? MAINNET_TERMS_REFUSAL : null;
}
export const TERMS_URL = "https://app.solportalwallet.com/terms.html";
export const PRIVACY_URL = "https://app.solportalwallet.com/privacy.html";
export const APP_URL = "https://app.solportalwallet.com";
/** Wallet X-ray on the SolPortal web app, pre-filled with an address so it scans right away. */
export function xrayUrl(address?: string | null): string {
  return address ? `${APP_URL}/xray?address=${encodeURIComponent(address)}` : `${APP_URL}/xray`;
}
/** Incinerator on the SolPortal web app; it auto-connects the SolPortal extension through the Wallet Standard. */
export const INCINERATOR_URL = `${APP_URL}/burn?connect=solportal`;
/** Claim Links on the SolPortal web app: send SOL by private link instead of address spam. */
export const CLAIM_LINKS_URL = `${APP_URL}/claim-links?v=3`;
/** Token Check on the SolPortal web app: read-only token signals before a swap. */
export const TOKEN_CHECK_URL = `${APP_URL}/token-check?v=1`;
/** Buy SOL on the SolPortal web app (Coinbase checkout opens from the app home/Buy flow). */
export const BUY_SOL_URL = `${APP_URL}/`;
export const OVER_CAP_MESSAGE = `Over the beta limit (${MAINNET_DAPP_CAP_SOL} SOL)`;
/** Plain Send over MAINNET_SEND_CAP_SOL. */
export const OVER_SEND_CAP_MESSAGE = `Over the beta send limit (${MAINNET_SEND_CAP_SOL} SOL)`;

export const DEVNET_SIGN_ONLY_REFUSAL =
  "SolPortal will not sign-only on Devnet, because that signature could be replayed on Mainnet. Use sign-and-send on Devnet, or switch to Mainnet. Nothing was signed.";
/**
 * Security batch 1 (Devnet replay High): a Solana signature carries no
 * cluster binding, so signed bytes handed back on Devnet can land on
 * Mainnet while caps/blocks were skipped as Devnet. Refuse sign-only
 * methods on Devnet; sign-and-send stays (bytes go to Devnet RPC only,
 * never returned), mainnet sign-only keeps full cap/block enforcement.
 */
export function devnetSignOnlyRefusal(method: string, network: Network): string | null {
  return network === "devnet" &&
    (method === "solana:signTransaction" || method === "solana:signAllTransactions")
    ? DEVNET_SIGN_ONLY_REFUSAL
    : null;
}

export function parseNetwork(value: unknown): Network {
  return value === "mainnet" ? "mainnet" : DEFAULT_NETWORK;
}

export function networkForChain(chain: string): Network | null {
  for (const n of Object.keys(NETWORKS) as Network[]) if (NETWORKS[n].chain === chain) return n;
  return null;
}

export type ChainError = { code: 4901; message: string };

/**
 * A dApp request's chain must match the network selected in the extension.
 * `undefined` (the dApp named no chain) runs on the selected network; the approval
 * window shows which one. Returns null when the request may proceed.
 */
export function checkChain(chain: string | undefined, selected: Network): ChainError | null {
  if (chain === undefined) return null;
  const wanted = networkForChain(chain);
  if (!wanted) {
    return { code: 4901, message: `SolPortal supports solana:mainnet and solana:devnet only, not ${chain}.` };
  }
  if (wanted !== selected) {
    return {
      code: 4901,
      message: `SolPortal is on ${NETWORKS[selected].label}, switch to ${NETWORKS[wanted].label} in the extension.`,
    };
  }
  return null;
}

/** Popup Send: is this amount over the mainnet beta send cap (1 SOL)? */
export function sendOverCap(sol: number, network: Network): boolean {
  return network === "mainnet" && Number.isFinite(sol) && sol > MAINNET_SEND_CAP_SOL + 1e-12;
}

/** The parts of a transaction preview the cap and the warning need. */
export type CapInput = {
  signerIsFeePayer: boolean;
  /** Native SOL sent out of the wallet by decoded System transfers (offline decode). */
  decodedOutSol: number;
  /** Every instruction is a decoded System Transfer, Compute Budget or Memo (see TxSummary). */
  onlyDecodedTransfers?: boolean;
  simulation: { ok: true; solDelta: number; feeSol: number; stakeOutSol?: number } | { ok: false };
  /**
   * Compute budget read from the transaction's own instructions (audit H1). Counts toward the cap
   * as the worst-case priority fee, and on mainnet a site's priority fee is capped at
   * DAPP_PRIORITY_MAX_LAMPORTS.
   */
  computeBudget?: ComputeBudgetRead;
  /** Signatures the transaction needs (base fee = 5,000 lamports each). */
  numSignatures?: number;
  /**
   * Audit H2: some writable accounts could not be resolved or watched in the simulation, so token
   * movement out of the wallet may be invisible. Mainnet refuses to sign.
   */
  watchIncomplete?: boolean;
  /** Top-level program ids the transaction calls (TxSummary.programs), for the opaque-program check. */
  programs?: string[];
};

/**
 * Audit Dec 11 (opaque programs): programs SolPortal knows. Native / SPL programs it decodes, plus
 * the main swap programs. A successful simulation of a transaction calling anything else is not
 * taken on trust from its balance changes alone: on mainnet the user must tick an explicit
 * danger acknowledgement before approving (the caps still apply).
 */
export const KNOWN_PROGRAMS: ReadonlySet<string> = new Set([
  "11111111111111111111111111111111", // System
  "ComputeBudget111111111111111111111111111111",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", // Memo v2
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo", // Memo v1
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // SPL Token
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", // Associated Token Account
  "Stake11111111111111111111111111111111111111", // Stake (decoded)
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", // Jupiter v6 aggregator
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", // Orca Whirlpool
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", // Raydium AMM v4
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", // Raydium CLMM
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", // Meteora DLMM
]);

export const OPAQUE_PROGRAM_MESSAGE =
  "This transaction calls a program SolPortal doesn't know. The simulation looked fine, but SolPortal can't tell what that program is allowed to do with your accounts";

/** Programs in `programs` that are not on KNOWN_PROGRAMS. */
export function unknownProgramsOf(programs: readonly string[] | undefined): string[] {
  return [...new Set((programs ?? []).filter((p) => !KNOWN_PROGRAMS.has(p)))];
}

export const PRIORITY_FEE_MESSAGE = `this site set a priority fee above the ${DAPP_PRIORITY_MAX_LAMPORTS / 1e9} SOL beta limit for sites`;
export const WATCH_INCOMPLETE_MESSAGE =
  "this transaction touches more accounts than SolPortal could check, so it can't see every token leaving your wallet";

export const SIM_BLIND_MESSAGE =
  "The simulation failed and this transaction calls programs SolPortal can't read, so it can't check what leaves your wallet. Mainnet beta won't sign it";

export type CapStatus = {
  /** Native SOL leaving the wallet, excluding the network fee (the larger of the simulation and the decoded transfers). */
  outSol: number;
  /**
   * Network + priority fee the wallet pays (0 when someone else pays). The larger of the RPC's
   * fee and the worst case read from the compute budget. Counts toward the cap (audit H1).
   */
  feeSol: number;
  overCap: boolean;
  /** Simulation failed or was unavailable: on mainnet the user must tick an extra confirm box. */
  needsSimAck: boolean;
};

/** Worst-case fee the wallet pays for one transaction, in SOL: base fee per signature + max priority fee. */
export function worstCaseFeeSol(s: Pick<CapInput, "computeBudget" | "numSignatures">): number {
  const sigs = Math.max(1, s.numSignatures ?? 1);
  const priority = s.computeBudget ? maxPriorityLamports(s.computeBudget) : 0;
  return (sigs * BASE_FEE_LAMPORTS_PER_SIGNATURE + priority) / 1e9;
}

/**
 * Mainnet beta checks for one dApp transaction. The simulated SOL change already has the fee
 * taken off when the wallet pays it; the fee is split out (outSol) and then counted toward the cap
 * on its own (feeSol, audit H1), using the larger of the RPC's fee and the worst case read from the
 * compute budget, so a huge priority fee can't hide behind a ~0 simulated outflow.
 * SOL that leaves stake accounts the signer controls (simulation.stakeOutSol, audit H3) counts too.
 * Decoded System transfers are a second check that also works when simulation fails.
 * On devnet nothing is capped and no extra confirm is needed.
 */
export function capStatus(s: CapInput, network: Network): CapStatus {
  const simFee = s.simulation.ok && s.signerIsFeePayer ? s.simulation.feeSol : 0;
  const simOut = s.simulation.ok ? Math.max(0, -(s.simulation.solDelta + simFee) + (s.simulation.stakeOutSol ?? 0)) : 0;
  const outSol = Math.max(simOut, s.decodedOutSol);
  const feeSol = s.signerIsFeePayer ? Math.max(simFee, worstCaseFeeSol(s)) : 0;
  if (network !== "mainnet") return { outSol, feeSol, overCap: false, needsSimAck: false };
  return { outSol, feeSol, overCap: outSol + feeSol > MAINNET_DAPP_CAP_SOL + 1e-12, needsSimAck: !s.simulation.ok };
}

/**
 * Audit H1: a site's priority fee must stay within DAPP_PRIORITY_MAX_LAMPORTS (0.001 SOL), and
 * compute budget instructions SolPortal can't read are refused. Returns the blocking risk or null.
 */
export function sitePriorityRisk(cb: ComputeBudgetRead | undefined): TxRisk | null {
  if (!cb) return null;
  try {
    assertPriorityWithinCap(cb, DAPP_PRIORITY_MAX_LAMPORTS);
    return null;
  } catch {
    const fee = maxPriorityLamports(cb);
    return {
      level: "danger",
      kind: "priority-fee",
      message: cb.unknown
        ? "this transaction has a compute budget instruction SolPortal can't read"
        : `${PRIORITY_FEE_MESSAGE} (${(fee / 1e9).toFixed(6)} SOL)`,
      amount: String(fee),
    };
  }
}

/** Throws before signing when a site's transaction pays more priority fee than the site cap (audit H1). */
export function assertSitePriority(cb: ComputeBudgetRead, network: Network): void {
  if (network !== "mainnet") return;
  const risk = sitePriorityRisk(cb);
  if (risk) throw new Error(`Blocked for your safety: ${risk.message}. Nothing was signed.`);
}

/** Turn RPC failures (rate limits, blocks, network errors) into a readable message. */
export function friendlyRpcError(err: unknown, network: Network): string {
  const raw = err instanceof Error ? err.message : String(err);
  const label = NETWORKS[network].label;
  if (/\b429\b|too many requests|rate.?limit/i.test(raw)) {
    return `The Solana ${label} RPC is rate-limiting requests (HTTP 429). Wait a minute and try again.`;
  }
  if (/\b403\b|forbidden/i.test(raw)) {
    return `The Solana ${label} RPC refused the request (HTTP 403). Try again later.`;
  }
  const unavailable = /(?:^|[\s:])(404|50[0-4]) [A-Za-z ]*:/.exec(raw);
  if (unavailable) {
    return `The Solana ${label} RPC is unavailable right now (HTTP ${unavailable[1]}). Try again later.`;
  }
  if (/failed to fetch|fetch failed|networkerror|network request failed|ERR_/i.test(raw)) {
    return `Could not reach the Solana ${label} RPC. Check your connection and try again.`;
  }
  return raw;
}

export function isRpcAvailabilityError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return /\b(429|403|404|5\d\d)\b|too many requests|forbidden|failed to fetch|fetch failed|networkerror|ERR_/i.test(raw);
}

export function explorerTx(sig: string, network: Network): string {
  return `https://explorer.solana.com/tx/${sig}${NETWORKS[network].explorerSuffix}`;
}
export function explorerAddress(addr: string, network: Network): string {
  return `https://explorer.solana.com/address/${addr}${NETWORKS[network].explorerSuffix}`;
}

export type BetaCheckInput = CapInput & {
  risks?: TxRisk[];
  /** Transactions in this approval (audit M4): unknown programs are refused in batches. */
  batchSize?: number;
  /** Sign-only: signed bytes leave the wallet, so the verdict must bind to them (audit M4). */
  signOnly?: boolean;
};
export type BetaCheck = CapStatus & {
  /** SOL value of SPL tokens leaving the wallet (priced outflows only). */
  tokenOutSol: number;
  /** Native SOL plus the fee the wallet pays plus token value, compared against the beta cap on mainnet. */
  totalOutSol: number;
  /** Tokens leaving the wallet that couldn't be priced: they need the explicit confirm. */
  unpricedMints: string[];
  /** Instructions that hand over funds or control. On mainnet these block approval outright. */
  blocked: TxRisk[];
  /** First reason approval is refused, or null. */
  reason: string | null;
  /** Top-level programs not on KNOWN_PROGRAMS (audit Dec 11). */
  unknownPrograms: string[];
  /** Mainnet, simulation ok, unknown programs called: the user must tick the danger acknowledgement. */
  needsProgramAck: boolean;
};

export type BatchCap = {
  /** SOL value (SOL and priced tokens) all transactions in one approval send out, summed. */
  totalOutSol: number;
  overCap: boolean;
  /** Audit M4: a batch calling unknown programs is refused, ack or not. */
  blocked: boolean;
  reason: string | null;
};

export const UNKNOWN_BATCH_MESSAGE =
  "these transactions together call a program SolPortal doesn't know. Each one was simulated from the same starting state, so SolPortal can't tell what they do together. Ask the site to send them one at a time. Nothing was signed";
export const SIGN_ONLY_SIM_MESSAGE =
  "this transaction couldn't be simulated with the exact blockhash that would be signed, so the verdict wouldn't bind to the signed bytes. Ask the site to rebuild it. Nothing was signed";

/**
 * The beta cap applies to one approval as a whole, not to each transaction in it (audit M1):
 * signAllTransactions with 50 transactions of 0.49 SOL each would otherwise move ~24.5 SOL.
 * Each transaction is simulated against the same starting state, so their outflows add up.
 */
export function batchCap(
  checks: ReadonlyArray<Pick<BetaCheck, "totalOutSol"> & { unknownPrograms?: string[] }>,
  network: Network,
): BatchCap {
  const totalOutSol = checks.reduce((sum, c) => sum + (Number.isFinite(c.totalOutSol) ? Math.max(0, c.totalOutSol) : 0), 0);
  if (network !== "mainnet" || checks.length < 2) return { totalOutSol, overCap: false, blocked: false, reason: null };
  const overCap = totalOutSol > MAINNET_DAPP_CAP_SOL + 1e-12;
  const blocked = checks.some((c) => (c.unknownPrograms?.length ?? 0) > 0);
  return {
    totalOutSol,
    overCap,
    blocked,
    reason: blocked
      ? `Blocked for your safety: ${UNKNOWN_BATCH_MESSAGE}.`
      : overCap
        ? `${OVER_CAP_MESSAGE}: these ${checks.length} transactions together send about ${totalOutSol.toFixed(4)} SOL of value out (SOL, fees and tokens).`
        : null,
  };
}

/**
 * The full mainnet beta check for one transaction: native SOL (capStatus) + the SOL value of
 * token outflows against the cap, unpriced token outflows block, and dangerous instructions
 * (SetAuthority, Approve, closing to someone else, durable nonce, owner/delegate changes) block.
 * On devnet nothing blocks; the risks are still shown as warnings.
 */
export const UNPRICED_MESSAGE = "a token leaving your wallet has no market price, so the beta limit can't be checked";

export function betaCheck(s: BetaCheckInput, network: Network, tokens: { outSol: number; unpriced: string[] } = { outSol: 0, unpriced: [] }): BetaCheck {
  const base = capStatus(s, network);
  const risks = s.risks ?? [];
  const totalOutSol = base.outSol + base.feeSol + tokens.outSol;
  const unknownPrograms = unknownProgramsOf(s.programs);
  if (network !== "mainnet") {
    return { ...base, tokenOutSol: tokens.outSol, totalOutSol, unpricedMints: tokens.unpriced, blocked: [], reason: null, unknownPrograms, needsProgramAck: false };
  }
  const blocked = risks.filter((r) => r.level === "danger");
  // Audit H1: hard cap on the priority fee a site can make the wallet pay.
  const priority = sitePriorityRisk(s.computeBudget);
  if (priority) blocked.push(priority);
  // Audit H2: writable accounts that couldn't be watched may hide tokens leaving the wallet.
  if (s.watchIncomplete) blocked.push({ level: "danger", kind: "unverifiable", message: WATCH_INCOMPLETE_MESSAGE });
  // Audit M2: with no simulation, only decoded System transfers are counted against the cap, so a
  // site could fail simulation on purpose and move funds through its own program. Refuse that.
  if (!s.simulation.ok && !s.onlyDecodedTransfers) {
    blocked.push({ level: "danger", kind: "unverifiable", message: SIM_BLIND_MESSAGE });
  }
  // Audit M4: sign-only bytes can be submitted later, so a failed exact-blockhash
  // simulation is a refusal, never an ack; durable-nonce sign-only is already danger.
  if (s.signOnly && !s.simulation.ok) {
    blocked.push({ level: "danger", kind: "unverifiable", message: SIGN_ONLY_SIM_MESSAGE });
  }
  // Audit M4: batch members are each simulated from the same start state, so an
  // unknown program's later transactions can spend what earlier ones created.
  // Refuse unknown-program batches outright; one at a time keeps the ack path.
  if ((s.batchSize ?? 1) > 1 && unknownPrograms.length > 0) {
    blocked.push({ level: "danger", kind: "unverifiable", message: UNKNOWN_BATCH_MESSAGE });
  }
  // Fail closed like swaps: a token with no price can't be counted against the cap, so a site
  // could move a whole unlisted balance. Refuse unpriced outflows on mainnet.
  if (tokens.unpriced.length > 0) {
    blocked.push({ level: "danger", kind: "unpriced", message: UNPRICED_MESSAGE });
  }
  const overCap = totalOutSol > MAINNET_DAPP_CAP_SOL + 1e-12;
  const needsSimAck = base.needsSimAck;
  // Audit Dec 11: a simulation that succeeded is not enough on its own for programs SolPortal
  // doesn't know; the caps and blocks above still apply, and this adds an explicit acknowledgement.
  const needsProgramAck = s.simulation.ok && unknownPrograms.length > 0 && (s.batchSize ?? 1) <= 1;
  const reason = blocked.length
    ? `Blocked for your safety: ${blocked[0]!.message}`
    : overCap
      ? `${OVER_CAP_MESSAGE}: this sends about ${totalOutSol.toFixed(4)} SOL of value out (SOL, fees and tokens).`
      : null;
  return { outSol: base.outSol, feeSol: base.feeSol, overCap, needsSimAck, tokenOutSol: tokens.outSol, totalOutSol, unpricedMints: tokens.unpriced, blocked, reason, unknownPrograms, needsProgramAck };
}
