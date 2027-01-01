// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * BTC claim envelope client: two-operator esplora reads + sweep
 * broadcast for the receiver page and sender take-back. The
 * envelope key never leaves this device; only the signed public
 * sweep transaction is broadcast through the narrow btc-send
 * proxy (relay-guarded to the exact claim shapes). Signer loads
 * dynamically (keystore chunk rule).
 *
 * Cross-check rule (mailbox): both esplora operators must agree
 * on the exact envelope UTXO set before any sweep signing — one
 * operator lying or lagging means refuse/wait, never sign on a
 * single read. Claim/take-back need 1 confirmation; an
 * unconfirmed envelope is "sealing", never spendable here.
 */
import { decodeBtcClaimFragment } from "@/lib/vela/btc-claim-link";
import { formatBtc, type BtcUtxo } from "@/lib/vela/btc-send";

export type BtcEnvelopeState = {
  envelopeAddress: string;
  utxos: BtcUtxo[];
  confirmedSats: bigint;
  unconfirmedSats: bigint;
  feeRateSatVb: number;
};

async function btcApi(source: "primary" | "secondary", action: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await fetch("/api/btc-send", {
    method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ source, action, ...extra }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => null)) as { result?: Record<string, unknown>; error?: string } | null;
  if (!res.ok || !body?.result) throw new Error(body?.error ?? "Bitcoin network couldn't be read. Nothing was sent.");
  return body.result;
}

function parseUtxoRows(result: Record<string, unknown>): BtcUtxo[] {
  const rows = result.utxos as Array<{ txid: string; vout: number; value: number; confirmed: boolean }> | undefined;
  if (!Array.isArray(rows)) throw new Error("Bitcoin balance couldn't be read. Nothing was sent.");
  return rows.map((u) => {
    if (typeof u?.txid !== "string" || !/^[0-9a-f]{64}$/.test(u.txid) ||
        !Number.isSafeInteger(u.vout) || u.vout < 0 ||
        !Number.isSafeInteger(u.value) || u.value < 0 || typeof u.confirmed !== "boolean")
      throw new Error("Bitcoin balance couldn't be read. Nothing was sent.");
    return { txid: u.txid, vout: u.vout, valueSats: BigInt(u.value), confirmed: u.confirmed };
  });
}

const utxoKey = (u: BtcUtxo) => `${u.txid}:${u.vout}:${u.valueSats}:${u.confirmed}`;

/** Envelope address from the fragment key (dynamic signer chunk). Caller wipes the key. */
export async function btcEnvelopeAddress(key: Uint8Array): Promise<string> {
  const m = await import("@/lib/vela/mainnet-multichain");
  return m.btcClaimEnvelopeAddress(key);
}

/**
 * Two-operator cross-checked envelope read. The UTXO sets must be
 * identical (txid/vout/value/confirmed); fee rate is the higher
 * read. Disagreement refuses — the sweep planner and signer only
 * ever see an agreed set.
 */
export async function readBtcEnvelope(envelopeAddress: string): Promise<BtcEnvelopeState> {
  const [a, b, feeA, feeB] = await Promise.all([
    btcApi("primary", "utxos", { address: envelopeAddress }),
    btcApi("secondary", "utxos", { address: envelopeAddress }),
    btcApi("primary", "fees"),
    btcApi("secondary", "fees"),
  ]);
  const utxosA = parseUtxoRows(a);
  const utxosB = parseUtxoRows(b);
  const keysA = utxosA.map(utxoKey).sort();
  const keysB = utxosB.map(utxoKey).sort();
  if (keysA.length !== keysB.length || keysA.some((k, i) => k !== keysB[i]))
    throw new Error("Bitcoin reads disagree right now. Try again in a moment. Nothing was sent.");
  const rateA = feeA.feeRateSatVb, rateB = feeB.feeRateSatVb;
  if (typeof rateA !== "number" || typeof rateB !== "number" || !(rateA > 0) || !(rateB > 0))
    throw new Error("Bitcoin fee rate couldn't be read. Nothing was sent.");
  let confirmedSats = 0n;
  let unconfirmedSats = 0n;
  for (const u of utxosA) {
    if (u.confirmed) confirmedSats += u.valueSats;
    else unconfirmedSats += u.valueSats;
  }
  return {
    envelopeAddress,
    utxos: utxosA,
    confirmedSats,
    unconfirmedSats,
    feeRateSatVb: Math.max(rateA, rateB),
  };
}

export type BtcSweepResult = {
  txid: string; to: string; outputSats: bigint; feeSats: bigint;
  leftoverSats: bigint; confirmed: boolean;
};

/**
 * Signs + broadcasts one claim/take-back sweep against the exact
 * reviewed envelope state. Re-reads first: a changed UTXO set
 * (already claimed/taken back, top-up landed) or a fee rate above
 * the reviewed rate refuses before signing. Broadcast acceptance
 * is reported as broadcast, not confirmed — first to confirm
 * lands, and the copy must say so.
 */
export async function sweepBtcEnvelope(input: {
  fragment: string;
  destination: string;
  reviewed: BtcEnvelopeState;
}): Promise<BtcSweepResult> {
  const key = decodeBtcClaimFragment(input.fragment);
  if (!key) throw new Error("That claim link is damaged. Nothing was sent.");
  try {
    const envelopeAddress = await btcEnvelopeAddress(key);
    if (envelopeAddress !== input.reviewed.envelopeAddress)
      throw new Error("That claim link doesn't match this envelope. Nothing was sent.");
    const fresh = await readBtcEnvelope(envelopeAddress);
    const reviewedKeys = input.reviewed.utxos.map(utxoKey).sort();
    const freshKeys = fresh.utxos.map(utxoKey).sort();
    if (reviewedKeys.length !== freshKeys.length || reviewedKeys.some((k, i) => k !== freshKeys[i]))
      throw new Error("The link coins changed since review — it may already be claimed or taken back. Review again. Nothing was sent.");
    if (fresh.feeRateSatVb > input.reviewed.feeRateSatVb)
      throw new Error("Bitcoin fee rose above the reviewed rate. Review again. Nothing was sent.");
    const m = await import("@/lib/vela/mainnet-multichain");
    const now = Date.now();
    const signed = m.signBtcClaimSweepWithKey(key, {
      destination: input.destination,
      utxos: fresh.utxos,
      feeRateSatVb: input.reviewed.feeRateSatVb,
      nowMs: now, expiresAtMs: now + 60_000,
    });
    try {
      const result = await btcApi("primary", "broadcast", { rawTx: signed.rawTx });
      if (result.txid !== signed.txid)
        throw new Error(`Bitcoin broadcast answer didn't match. Check the envelope before trying again. Sweep of ${formatBtc(signed.plan.outputSats)} BTC may already be on its way.`);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!/already|in block chain|txn-already/i.test(text)) throw error;
    }
    return {
      txid: signed.txid, to: signed.to,
      outputSats: signed.plan.outputSats, feeSats: signed.plan.feeSats,
      leftoverSats: signed.plan.leftoverSats, confirmed: false,
    };
  } finally {
    key.fill(0);
  }
}

/** Mainnet bearer links always point at the real app origin, never a preview/staging host. */
export function buildBtcClaimUrl(fragment: string): string {
  return `https://app.solportalwallet.com/claim-btc#${fragment}`;
}

/**
 * Resume a pending funding: rebroadcast the saved signed funding
 * transaction byte-identical (same txid, no double-fund;
 * "already known" is fine), then read confirmation on both
 * operators. Resolves true only when both report confirmed.
 */
export async function resumeBtcClaimFunding(input: {
  fundingRaw: string; fundingTxid: string;
}): Promise<boolean> {
  try {
    const result = await btcApi("primary", "broadcast", { rawTx: input.fundingRaw });
    if (result.txid !== input.fundingTxid)
      throw new Error("Bitcoin broadcast answer didn't match. Check the dispatch before trying again.");
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (!/already|in block chain|txn-already/i.test(text)) throw error;
  }
  const read = async (source: "primary" | "secondary") => {
    try { return (await btcApi(source, "status", { txid: input.fundingTxid })).confirmed === true; }
    catch { return false; }
  };
  const [a, b] = await Promise.all([read("primary"), read("secondary")]);
  return a && b;
}
