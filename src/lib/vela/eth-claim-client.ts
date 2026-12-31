// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * ETH claim envelope client: two-endpoint chain reads + sweep
 * broadcast for the receiver page and sender take-back. The
 * envelope key never leaves this device; only the signed public
 * sweep transaction is broadcast through the narrow eth-rpc proxy.
 * Signer loads dynamically (keystore chunk rule).
 */
import { decodeEthClaimFragment, ethClaimAlreadySettled } from "@/lib/vela/eth-claim-link";
import { formatEth } from "@/lib/vela/eth-send";

export type EthEnvelopeState = {
  envelopeAddress: string;
  balanceWei: bigint;
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
};

async function ethRpc(source: "primary" | "secondary", method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch("/api/eth-rpc", {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ source, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  if (!res.ok || !body || body.error) throw new Error(body?.error ?? "Ethereum couldn't be read. Nothing was sent.");
  return body.result;
}
function hexQuantity(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value))
    throw new Error(`Ethereum ${what} couldn't be read. Nothing was sent.`);
  return BigInt(value);
}

/** Envelope address from the fragment key (dynamic signer chunk). Caller wipes the key. */
export async function ethEnvelopeAddress(key: Uint8Array): Promise<string> {
  const m = await import("@/lib/vela/mainnet-multichain");
  return m.ethClaimEnvelopeAddress(key);
}

/**
 * Two-endpoint cross-checked envelope read. Balance/nonce take the
 * agreeing-or-lower read only when both endpoints answer; nonce
 * disagreement refuses (claim vs take-back race must be exact).
 */
export async function readEthEnvelope(envelopeAddress: string): Promise<EthEnvelopeState> {
  const read = async (source: "primary" | "secondary") => {
    const [chainId, nonce, balance, block, priority, code] = await Promise.all([
      ethRpc(source, "eth_chainId", []),
      ethRpc(source, "eth_getTransactionCount", [envelopeAddress, "latest"]),
      ethRpc(source, "eth_getBalance", [envelopeAddress, "latest"]),
      ethRpc(source, "eth_getBlockByNumber", ["latest", false]),
      ethRpc(source, "eth_maxPriorityFeePerGas", []),
      ethRpc(source, "eth_getCode", [envelopeAddress, "latest"]),
    ]);
    const baseFee = (block as { baseFeePerGas?: unknown } | null)?.baseFeePerGas;
    return {
      chainId: hexQuantity(chainId, "chain"), nonce: hexQuantity(nonce, "nonce"),
      balance: hexQuantity(balance, "balance"), baseFee: hexQuantity(baseFee, "base fee"),
      priority: hexQuantity(priority, "priority fee"), code,
    };
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  if (a.chainId !== 1n || b.chainId !== 1n)
    throw new Error("Ethereum network check failed (wrong chain). Nothing was sent.");
  if (a.code !== "0x" || b.code !== "0x")
    throw new Error("That claim envelope check failed. Nothing was sent.");
  if (a.nonce !== b.nonce || a.balance !== b.balance)
    throw new Error("Ethereum reads disagree right now. Try again in a moment. Nothing was sent.");
  const baseFee = a.baseFee > b.baseFee ? a.baseFee : b.baseFee;
  let priority = a.priority > b.priority ? a.priority : b.priority;
  if (priority < 1_000_000n) priority = 1_000_000n;
  return {
    envelopeAddress,
    balanceWei: a.balance,
    nonce: a.nonce,
    maxFeePerGas: baseFee * 2n + priority,
    maxPriorityFeePerGas: priority,
  };
}

export type EthSweepResult = { hash: string; valueWei: bigint; remainderWei: bigint; to: string };

/**
 * Signs + broadcasts one claim/take-back sweep against the exact
 * reviewed envelope state. Re-reads first: a changed balance or an
 * advanced nonce (already claimed/taken back) refuses before
 * signing. Receipt must land 0x1 on both endpoints.
 */
export async function sweepEthEnvelope(input: {
  fragment: string;
  destination: string;
  reviewed: EthEnvelopeState;
}): Promise<EthSweepResult> {
  const key = decodeEthClaimFragment(input.fragment);
  if (!key) throw new Error("That claim link is damaged. Nothing was sent.");
  try {
    const envelopeAddress = await ethEnvelopeAddress(key);
    if (envelopeAddress.toLowerCase() !== input.reviewed.envelopeAddress.toLowerCase())
      throw new Error("That claim link doesn't match this envelope. Nothing was sent.");
    const fresh = await readEthEnvelope(envelopeAddress);
    const destCodes = await Promise.all([
      ethRpc("primary", "eth_getCode", [input.destination, "latest"]),
      ethRpc("secondary", "eth_getCode", [input.destination, "latest"]),
    ]);
    if (destCodes[0] !== "0x" || destCodes[1] !== "0x")
      throw new Error("That destination is a contract address, not a plain Ethereum wallet. Paste a wallet address. Nothing was sent.");
    if (ethClaimAlreadySettled(input.reviewed.nonce, fresh.nonce))
      throw new Error("This link was already claimed or taken back. Nothing was sent again.");
    if (fresh.balanceWei !== input.reviewed.balanceWei || fresh.nonce !== input.reviewed.nonce)
      throw new Error("The link amount changed since review. Review again. Nothing was sent.");
    if (fresh.maxFeePerGas > input.reviewed.maxFeePerGas || fresh.maxPriorityFeePerGas > input.reviewed.maxPriorityFeePerGas)
      throw new Error("Ethereum fee rose above the reviewed maximum. Review again. Nothing was sent.");
    const m = await import("@/lib/vela/mainnet-multichain");
    const now = Date.now();
    const signed = m.signEthClaimSweepWithKey(key, {
      destination: input.destination,
      balanceWei: fresh.balanceWei,
      nonce: fresh.nonce,
      maxFeePerGas: input.reviewed.maxFeePerGas,
      maxPriorityFeePerGas: input.reviewed.maxPriorityFeePerGas,
      nowMs: now, expiresAtMs: now + 60_000,
    });
    try {
      const result = await ethRpc("primary", "eth_sendRawTransaction", [signed.rawTx]);
      if (typeof result !== "string" || result.toLowerCase() !== signed.hash.toLowerCase())
        throw new Error("Ethereum broadcast answer didn't match. Check the envelope before trying again.");
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!/already known/i.test(text)) throw error;
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const receipt = async (source: "primary" | "secondary") => {
        try {
          const r = await ethRpc(source, "eth_getTransactionReceipt", [signed.hash]) as
            { status?: unknown; transactionHash?: unknown; from?: unknown; to?: unknown } | null;
          if (!r || typeof r !== "object") return null;
          if (typeof r.transactionHash !== "string" || r.transactionHash.toLowerCase() !== signed.hash.toLowerCase()) return null;
          if (typeof r.from !== "string" || r.from.toLowerCase() !== envelopeAddress.toLowerCase()) return null;
          if (typeof r.to !== "string" || r.to.toLowerCase() !== signed.to.toLowerCase()) return null;
          return r.status === "0x1" || r.status === "0x0" ? r.status : null;
        } catch { return null; }
      };
      const [ra, rb] = await Promise.all([receipt("primary"), receipt("secondary")]);
      if (ra === "0x1" && rb === "0x1")
        return { hash: signed.hash, valueWei: signed.valueWei, remainderWei: signed.remainderWei, to: signed.to };
      if (ra === "0x0" && rb === "0x0")
        throw new Error("The claim failed on-chain. The fee may still have been charged. Nothing was sent again.");
    }
    throw new Error(`Claim of ${formatEth(signed.valueWei)} ETH is still unconfirmed. Check the envelope before trying again.`);
  } finally {
    key.fill(0);
  }
}

/** Mainnet bearer links always point at the real app origin, never a preview/staging host. */
export function buildEthClaimUrl(fragment: string): string {
  return `https://app.solportalwallet.com/claim-eth#${fragment}`;
}

/**
 * Resume a pending funding: rebroadcast the saved signed legs
 * (public bytes; "already known" is fine) and reconcile both
 * receipts. Resolves true only when both legs landed 0x1.
 */
export async function resumeEthClaimFunding(input: {
  feeRaw: string; envelopeRaw: string; feeHash: string; envelopeHash: string;
  senderAddress: string; envelopeAddress: string; feeDestination: string;
}): Promise<boolean> {
  for (const [raw, hash] of [[input.feeRaw, input.feeHash], [input.envelopeRaw, input.envelopeHash]] as const) {
    try {
      const result = await ethRpc("primary", "eth_sendRawTransaction", [raw]);
      if (typeof result !== "string" || result.toLowerCase() !== hash.toLowerCase())
        throw new Error("Ethereum broadcast answer didn't match. Check the envelope before trying again.");
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!/already known|nonce too low/i.test(text)) throw error;
    }
  }
  const receiptOk = async (hash: string, from: string, to: string) => {
    const read = async (source: "primary" | "secondary") => {
      try {
        const r = await ethRpc(source, "eth_getTransactionReceipt", [hash]) as
          { status?: unknown; transactionHash?: unknown; from?: unknown; to?: unknown } | null;
        if (!r || typeof r !== "object") return null;
        if (typeof r.transactionHash !== "string" || r.transactionHash.toLowerCase() !== hash.toLowerCase()) return null;
        if (typeof r.from !== "string" || r.from.toLowerCase() !== from.toLowerCase()) return null;
        if (typeof r.to !== "string" || r.to.toLowerCase() !== to.toLowerCase()) return null;
        return r.status === "0x1" || r.status === "0x0" ? r.status : null;
      } catch { return null; }
    };
    const [ra, rb] = await Promise.all([read("primary"), read("secondary")]);
    return ra === "0x1" && rb === "0x1";
  };
  for (let attempt = 0; attempt < 15; attempt++) {
    const [feeOk, envOk] = await Promise.all([
      receiptOk(input.feeHash, input.senderAddress, input.feeDestination),
      receiptOk(input.envelopeHash, input.senderAddress, input.envelopeAddress),
    ]);
    if (feeOk && envOk) return true;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return false;
}
