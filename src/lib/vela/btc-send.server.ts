// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/btc-send — narrow Bitcoin esplora proxy for PR6 native
 * BTC sending. Browser CSP stays closed; this route forwards ONLY
 * four actions (utxos / fees / broadcast / status) to two pinned
 * independent esplora operators (mempool.space primary,
 * blockstream.info secondary). Reads are untrusted quotes: the
 * client cross-checks both sources (UTXO set intersection, higher
 * fee rate) and the signer enforces caps/fees on exact fields.
 * Broadcast is primary-only and relay-guarded to the exact shapes
 * SolPortal signs: plain send (parsePlainBtcRawTx), claim funding
 * (parseBtcClaimFundingRawTx) or claim sweep
 * (parseBtcClaimSweepRawTx) — dynamic import, btc-send is
 * keystore-grouped. No caller-supplied URL, no arbitrary path.
 * The relay bounds shape/output value only; caps, destinations
 * and fees are signer-enforced before broadcast.
 */
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";
import { readBoundedBody, readBoundedResponseText } from "@/lib/vela/bounded-body.server";
import { clientIp, getRateStore } from "@/lib/rate-store";

export type BtcSource = "primary" | "secondary";
const BASE: Record<BtcSource, string> = {
  primary: "https://mempool.space/api",
  secondary: "https://blockstream.info/api",
};
const ADDRESS = /^(bc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{38,59}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/;
const TXID = /^[0-9a-f]{64}$/;

export type BtcSendDeps = { fetch?: typeof fetch; now?: number };

type UtxoRow = { txid: string; vout: number; value: number; confirmed: boolean };

function parseUtxos(body: unknown): UtxoRow[] | null {
  if (!Array.isArray(body) || body.length > 500) return null;
  const out: UtxoRow[] = [];
  for (const row of body as Array<Record<string, unknown>>) {
    const status = row?.status as Record<string, unknown> | undefined;
    if (typeof row?.txid !== "string" || !TXID.test(row.txid) ||
        !Number.isSafeInteger(row.vout) || (row.vout as number) < 0 ||
        !Number.isSafeInteger(row.value) || (row.value as number) < 0 ||
        typeof status?.confirmed !== "boolean") return null;
    out.push({ txid: row.txid, vout: row.vout as number, value: row.value as number, confirmed: status.confirmed });
  }
  return out;
}

/** Fee rate sat/vB for ~30-min target from each operator's shape. */
function parseFeeRate(source: BtcSource, body: unknown): number | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const raw = source === "primary" ? b.halfHourFee : b["3"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw < 10_000 ? raw : null;
}

export async function handleBtcSend(request: Request, deps: BtcSendDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const limited = await limitPerIp(request, "btc-send", 240, 600, deps.now ?? Date.now(), { shared: true });
  if (limited) return limited;
  const bounded = await readBoundedBody(request, 16_384);
  if (!bounded.ok) return json({ error: "Bad request." }, 400);
  let body: { source?: unknown; action?: unknown; address?: unknown; txid?: unknown; rawTx?: unknown };
  try { body = JSON.parse(bounded.text) as typeof body; } catch { return json({ error: "Bad request." }, 400); }
  const source: BtcSource | null = body.source === "primary" || body.source === "secondary" ? body.source : null;
  const action = typeof body.action === "string" ? body.action : "";
  if (!source || !["utxos", "fees", "broadcast", "status"].includes(action))
    return json({ error: "Unsupported Bitcoin request." }, 400);
  if (action === "broadcast" && source !== "primary")
    return json({ error: "Unsupported Bitcoin request." }, 400);
  if (action === "utxos" && (typeof body.address !== "string" || !ADDRESS.test(body.address)))
    return json({ error: "Unsupported Bitcoin request." }, 400);
  if (action === "status" && (typeof body.txid !== "string" || !TXID.test(body.txid)))
    return json({ error: "Unsupported Bitcoin request." }, 400);
  if (action === "broadcast") {
    const guard = await import("@/lib/vela/btc-send");
    if (!guard.parsePlainBtcRawTx(body.rawTx) &&
        !guard.parseBtcClaimFundingRawTx(body.rawTx) &&
        !guard.parseBtcClaimSweepRawTx(body.rawTx))
      return json({ error: "Unsupported Bitcoin request." }, 400);
  }
  const now = deps.now ?? Date.now();
  const ops = action === "broadcast"
    ? [{ key: "btcsend:send:global", limit: 30, windowMs: 60_000 },
       { key: `btcsend:send:${clientIp(request)}`, limit: 5, windowMs: 60_000 }]
    : [{ key: "btcsend:read:global", limit: 1_200, windowMs: 60_000 }];
  const rate = await getRateStore().consume(now, ops);
  if (!rate.ok) return json({ error: "Too many Bitcoin requests. Wait a minute." }, 429);

  const base = BASE[source];
  const fetchFn = deps.fetch ?? fetch;
  try {
    if (action === "broadcast") {
      const res = await fetchFn(`${base}/tx`, {
        method: "POST", headers: { "content-type": "text/plain" },
        body: body.rawTx as string, signal: AbortSignal.timeout(15_000),
      });
      const text = await readBoundedResponseText(res, 4_096);
      if (!res.ok || !text || !TXID.test(text.trim())) {
        const message = text && text.length <= 200 ? text.trim() : "Bitcoin broadcast was refused.";
        return json({ error: message }, 502);
      }
      return json({ result: { txid: text.trim() } });
    }
    const path = action === "utxos" ? `/address/${body.address}/utxo`
      : action === "status" ? `/tx/${body.txid}/status`
      : source === "primary" ? "/v1/fees/recommended" : "/fee-estimates";
    const res = await fetchFn(`${base}${path}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return json({ error: "Bitcoin network read failed." }, 502);
    const text = await readBoundedResponseText(res, 262_144);
    if (!text) return json({ error: "Bitcoin network read failed." }, 502);
    const parsed = JSON.parse(text) as unknown;
    if (action === "utxos") {
      const utxos = parseUtxos(parsed);
      if (!utxos) return json({ error: "Bitcoin network read failed." }, 502);
      return json({ result: { utxos } });
    }
    if (action === "fees") {
      const feeRateSatVb = parseFeeRate(source, parsed);
      if (feeRateSatVb === null) return json({ error: "Bitcoin network read failed." }, 502);
      return json({ result: { feeRateSatVb } });
    }
    const st = parsed as { confirmed?: unknown; block_height?: unknown } | null;
    if (!st || typeof st.confirmed !== "boolean") return json({ error: "Bitcoin network read failed." }, 502);
    return json({ result: { confirmed: st.confirmed, blockHeight: typeof st.block_height === "number" ? st.block_height : null } });
  } catch {
    return json({ error: "Bitcoin network read failed." }, 502);
  }
}
