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
 * site asks to sign may send out of the wallet (simulated SOL loss excluding fees, plus tokens).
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
export const TERMS_VERSION = "2026-12-01";
export const TERMS_URL = "https://app.solportalwallet.com/terms.html";
export const PRIVACY_URL = "https://app.solportalwallet.com/privacy.html";
export const APP_URL = "https://app.solportalwallet.com";
/** Wallet X-ray on the SolPortal web app, pre-filled with an address so it scans right away. */
export function xrayUrl(address?: string | null): string {
  return address ? `${APP_URL}/xray?address=${encodeURIComponent(address)}` : `${APP_URL}/xray`;
}
/** Incinerator on the SolPortal web app; it auto-connects the SolPortal extension through the Wallet Standard. */
export const INCINERATOR_URL = `${APP_URL}/burn?connect=solportal`;
export const OVER_CAP_MESSAGE = `Over the beta limit (${MAINNET_DAPP_CAP_SOL} SOL)`;
/** Plain Send over MAINNET_SEND_CAP_SOL. */
export const OVER_SEND_CAP_MESSAGE = `Over the beta send limit (${MAINNET_SEND_CAP_SOL} SOL)`;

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
  simulation: { ok: true; solDelta: number; feeSol: number } | { ok: false };
};

export const SIM_BLIND_MESSAGE =
  "The simulation failed and this transaction calls programs SolPortal can't read, so it can't check what leaves your wallet. Mainnet beta won't sign it";

export type CapStatus = {
  /** Native SOL leaving the wallet, excluding the network fee (the larger of the simulation and the decoded transfers). */
  outSol: number;
  overCap: boolean;
  /** Simulation failed or was unavailable: on mainnet the user must tick an extra confirm box. */
  needsSimAck: boolean;
};

/**
 * Mainnet beta checks for one dApp transaction. The simulated SOL change already has
 * the fee taken off when the wallet pays it, so the fee is added back before comparing.
 * Decoded System transfers are a second check that also works when simulation fails.
 * On devnet nothing is capped and no extra confirm is needed.
 */
export function capStatus(s: CapInput, network: Network): CapStatus {
  const simOut = s.simulation.ok
    ? Math.max(0, -(s.simulation.solDelta + (s.signerIsFeePayer ? s.simulation.feeSol : 0)))
    : 0;
  const outSol = Math.max(simOut, s.decodedOutSol);
  if (network !== "mainnet") return { outSol, overCap: false, needsSimAck: false };
  return { outSol, overCap: outSol > MAINNET_DAPP_CAP_SOL + 1e-12, needsSimAck: !s.simulation.ok };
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

export type BetaCheckInput = CapInput & { risks?: TxRisk[] };
export type BetaCheck = CapStatus & {
  /** SOL value of SPL tokens leaving the wallet (priced outflows only). */
  tokenOutSol: number;
  /** Native SOL plus token value, compared against the beta cap on mainnet. */
  totalOutSol: number;
  /** Tokens leaving the wallet that couldn't be priced: they need the explicit confirm. */
  unpricedMints: string[];
  /** Instructions that hand over funds or control. On mainnet these block approval outright. */
  blocked: TxRisk[];
  /** First reason approval is refused, or null. */
  reason: string | null;
};

export type BatchCap = {
  /** SOL value (SOL and priced tokens) all transactions in one approval send out, summed. */
  totalOutSol: number;
  overCap: boolean;
  reason: string | null;
};

/**
 * The beta cap applies to one approval as a whole, not to each transaction in it (audit M1):
 * signAllTransactions with 50 transactions of 0.49 SOL each would otherwise move ~24.5 SOL.
 * Each transaction is simulated against the same starting state, so their outflows add up.
 */
export function batchCap(checks: ReadonlyArray<Pick<BetaCheck, "totalOutSol">>, network: Network): BatchCap {
  const totalOutSol = checks.reduce((sum, c) => sum + (Number.isFinite(c.totalOutSol) ? Math.max(0, c.totalOutSol) : 0), 0);
  if (network !== "mainnet" || checks.length < 2) return { totalOutSol, overCap: false, reason: null };
  const overCap = totalOutSol > MAINNET_DAPP_CAP_SOL + 1e-12;
  return {
    totalOutSol,
    overCap,
    reason: overCap
      ? `${OVER_CAP_MESSAGE}: these ${checks.length} transactions together send about ${totalOutSol.toFixed(4)} SOL of value out (SOL and tokens).`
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
  const totalOutSol = base.outSol + tokens.outSol;
  if (network !== "mainnet") {
    return { ...base, tokenOutSol: tokens.outSol, totalOutSol, unpricedMints: tokens.unpriced, blocked: [], reason: null };
  }
  const blocked = risks.filter((r) => r.level === "danger");
  // Audit M2: with no simulation, only decoded System transfers are counted against the cap, so a
  // site could fail simulation on purpose and move funds through its own program. Refuse that.
  if (!s.simulation.ok && !s.onlyDecodedTransfers) {
    blocked.push({ level: "danger", kind: "unverifiable", message: SIM_BLIND_MESSAGE });
  }
  // Fail closed like swaps: a token with no price can't be counted against the cap, so a site
  // could move a whole unlisted balance. Refuse unpriced outflows on mainnet.
  if (tokens.unpriced.length > 0) {
    blocked.push({ level: "danger", kind: "unpriced", message: UNPRICED_MESSAGE });
  }
  const overCap = totalOutSol > MAINNET_DAPP_CAP_SOL + 1e-12;
  const needsSimAck = base.needsSimAck;
  const reason = blocked.length
    ? `Blocked for your safety: ${blocked[0]!.message}`
    : overCap
      ? `${OVER_CAP_MESSAGE}: this sends about ${totalOutSol.toFixed(4)} SOL of value out (SOL and tokens).`
      : null;
  return { outSol: base.outSol, overCap, needsSimAck, tokenOutSol: tokens.outSol, totalOutSol, unpricedMints: tokens.unpriced, blocked, reason };
}
