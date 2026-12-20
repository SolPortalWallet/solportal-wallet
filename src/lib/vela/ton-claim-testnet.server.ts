// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/ton-claim-testnet and /api/ton-claim-mainnet: GRAM claim engine
 * proxies, one route per network. Each route's host is hard-pinned
 * (testnet.toncenter.com / toncenter.com), its key is that network's key
 * only with NO fallback either direction, and the request schema has no
 * host, network, seed, fragment or pin field — extra fields are refused, so
 * a caller cannot talk a route into the other network or hand it a bearer
 * secret. The network comes from which route was called, never the body.
 * Separate from /api/ton-send on purpose. Signing stays on device; fee
 * estimates are zero-signature bodies (enforced), a signed sweep passes
 * through only as the broadcast BoC.
 *
 * Kill switches (env, Joe sets in Vercel; unset = open):
 * TON_CLAIM_SEAL_PAUSED / TON_CLAIM_CLAIM_PAUSED = "1" pauses new seals /
 * claims on BOTH routes. Take-back has NO switch and is never refused by
 * one: senders must always be able to pull their GRAM back. A seal body is
 * recognised by its sender-subwallet wallet_id; claim vs take-back sweeps
 * are indistinguishable on-chain, so the client's `purpose` label decides —
 * the switches are an operational brake for the honest app, not a security
 * boundary (a bearer holder can always broadcast elsewhere).
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { clientIp } from "@/lib/vela/xchain.server";
import { parseTonFriendlyAddress, TON_CLAIM_SUBWALLET, tonClaimSenderSubwallet, type TonClaimNetwork } from "@/lib/vela/ton-address-codec";
import { broadcastOutcome, isUnsignedTonBody, parseLandedTxs } from "@/lib/vela/ton-send.server";
import { TON_BROADCAST_NOT_SENT, TON_CONFIRM_LIMIT, tonWindowComplete } from "@/lib/vela/ton-send";

const TIMEOUT_MS = 8_000;
const NO_STORE = { "cache-control": "no-store" } as const;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
export const TON_CLAIM_TESTNET_MAX_BODY_CHARS = 16_384;
export const TON_CLAIM_TESTNET_MAX_BODY_BYTES = TON_CLAIM_TESTNET_MAX_BODY_CHARS * 3;
export type TonClaimTestnetDeps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };

const HOST: Record<TonClaimNetwork, string> = { mainnet: "toncenter.com", testnet: "testnet.toncenter.com" };
const KEY_ENV: Record<TonClaimNetwork, string> = { mainnet: "TONCENTER_API_KEY", testnet: "TONCENTER_TESTNET_API_KEY" };

/** Kill-switch state from env. Take-back deliberately has no switch. */
export function tonClaimKillSwitches(env: NodeJS.Dict<string>): { sealPaused: boolean; claimPaused: boolean } {
  const on = (v: string | undefined) => v?.trim() === "1" || v?.trim().toLowerCase() === "true";
  return { sealPaused: on(env.TON_CLAIM_SEAL_PAUSED), claimPaused: on(env.TON_CLAIM_CLAIM_PAUSED) };
}

async function upstream(network: TonClaimNetwork, deps: TonClaimTestnetDeps, path: string, body?: unknown): Promise<{ status: number; json: unknown } | null> {
  const f = deps.fetch ?? fetch;
  // Toncenter keys are per-network and 403 on the wrong host ("Network not
  // allowed"). This route's key only, never fall back; unset = anonymous.
  const key = (deps.env ?? process.env)[KEY_ENV[network]]?.trim();
  try {
    const res = await f(`https://${HOST[network]}/api/v2/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(key ? { "X-API-Key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}
const result = (r: { json: unknown } | null): Record<string, unknown> | null => {
  const j = r?.json as { ok?: unknown; result?: unknown } | null;
  return j?.ok === true && j.result && typeof j.result === "object" ? (j.result as Record<string, unknown>) : null;
};
const nano = (v: unknown) => (typeof v === "string" && /^\d{1,40}$/.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : null);

/** Raw account states kept distinct: nonexist is never-funded (sweeps no longer destroy). */
export type TonClaimAccountState = "active" | "uninit" | "nonexist" | "frozen";
function rawState(v: unknown): TonClaimAccountState | null {
  return v === "active" || v === "uninit" || v === "nonexist" || v === "frozen" ? v : v === "uninitialized" ? "uninit" : null;
}

async function account(network: TonClaimNetwork, deps: TonClaimTestnetDeps, address: string) {
  const answer = await upstream(network, deps, `getAddressInformation?address=${encodeURIComponent(address)}`);
  if (!answer || answer.status < 200 || answer.status >= 300) return null;
  const r = result(answer);
  if (!r) return null;
  const state = rawState(r.state);
  const balanceNano = nano(r.balance);
  if (!state || balanceNano === null) return null;
  const lt = (r.last_transaction_id as { lt?: unknown } | undefined)?.lt;
  return {
    state, balanceNano,
    lastLt: typeof lt === "string" && /^\d{1,30}$/.test(lt) ? lt : "0",
    syncUtime: typeof r.sync_utime === "number" && Number.isSafeInteger(r.sync_utime) ? r.sync_utime : null,
  };
}

async function seqnoOf(network: TonClaimNetwork, deps: TonClaimTestnetDeps, address: string, state: TonClaimAccountState): Promise<number | null> {
  if (state !== "active") return 0;
  const r = result(await upstream(network, deps, `getWalletInformation?address=${encodeURIComponent(address)}`));
  if (!r || r.wallet !== true) return null;
  // Only this network's claim account and dedicated sender read seqno here;
  // the other network's ids, the main wallet (191) and anything else refuse.
  if (typeof r.wallet_id === "number" && r.wallet_id !== TON_CLAIM_SUBWALLET[network] && r.wallet_id !== tonClaimSenderSubwallet(network)) return null;
  if (typeof r.wallet_type === "string" && !/v4/i.test(r.wallet_type)) return null;
  return typeof r.seqno === "number" && Number.isSafeInteger(r.seqno) && r.seqno >= 0 ? r.seqno : null;
}

/**
 * Broadcast BoC shape, checked before budget: exactly one root cell, bounded cell count,
 * one external-in message to a workchain-0 destination with a body. The destination cell
 * carries no network flag — the route's pinned host decides the network.
 */
export async function singleExternalBocWalletId(boc: string): Promise<number | null> {
  try {
    const ton = await import("@ton/core");
    const cells = ton.Cell.fromBoc(Buffer.from(boc, "base64"));
    if (cells.length !== 1) return null;
    let count = 0;
    const walk = (c: InstanceType<typeof ton.Cell>): boolean => {
      if (++count > 64) return false;
      return c.refs.every(walk);
    };
    if (!walk(cells[0]!)) return null;
    const msg = ton.loadMessage(cells[0]!.beginParse());
    if (!(msg.info.type === "external-in" && msg.info.dest instanceof ton.Address &&
      msg.info.dest.workChain === 0 && !!msg.body && msg.body.beginParse().remainingBits >= 512 + 32)) return null;
    // Body = 64-byte signature + wallet_id: tells a seal (sender subwallet)
    // from a sweep (claim subwallet) without trusting the client's label.
    const slice = msg.body.beginParse();
    slice.loadBuffer(64);
    return slice.loadUint(32);
  } catch {
    return null;
  }
}

export async function isSingleExternalBoc(boc: string): Promise<boolean> {
  return (await singleExternalBocWalletId(boc)) !== null;
}

const ALLOWED: Record<string, ReadonlySet<string>> = {
  status: new Set(["action"]),
  state: new Set(["action", "address"]),
  fee: new Set(["action", "address", "body", "initCode", "initData", "purpose"]),
  broadcast: new Set(["action", "boc", "purpose"]),
  confirm: new Set(["action", "address", "baselineLt"]),
};
const PURPOSES = new Set(["seal", "claim", "takeback"]);

export async function handleTonClaim(network: TonClaimNetwork, request: Request, deps: TonClaimTestnetDeps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const read = await readBoundedBody(request, TON_CLAIM_TESTNET_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") return json({ error: "Too large." }, 413);
  const text = read.ok ? read.text : "";
  if (text.length > TON_CLAIM_TESTNET_MAX_BODY_CHARS) return json({ error: "Too large." }, 413);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Bad request." }, 400);
  const b = parsed as Record<string, unknown>;

  // Validate everything BEFORE budget: strict keys (no host/network/seed/pin can ride),
  // this network's flagged friendly address only (other network/raw refused),
  // unsigned fee body, single-external broadcast BoC.
  const action = typeof b.action === "string" ? b.action : "";
  const allowed = ALLOWED[action];
  if (!allowed || Object.keys(b).some((k) => !allowed.has(k))) return json({ error: "Bad request." }, 400);
  const addr = (v: unknown) => {
    const p = parseTonFriendlyAddress(v);
    return p && p.testOnly === (network === "testnet") ? p.address : null;
  };
  const purpose = typeof b.purpose === "string" && PURPOSES.has(b.purpose) ? b.purpose : null;
  if ((action === "fee" || action === "broadcast") && b.purpose !== undefined && !purpose)
    return json({ error: "Bad request." }, 400);
  const switches = tonClaimKillSwitches(deps.env ?? process.env);
  const pausedFor = (p: string | null) =>
    (p === "seal" && switches.sealPaused) || (p === "claim" && switches.claimPaused);
  const b64 = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max && B64.test(v) ? v : null);
  const address = addr(b.address);
  let feeBody: string | null = null;
  let initCode: string | undefined;
  let initData: string | undefined;
  let boc: string | null = null;
  let baselineLt: string | null = null;
  let cost: number;
  let bocWalletId: number | null = null;
  if (action === "status") {
    cost = 0;
  } else if (action === "state" && address) {
    cost = TONCENTER_COST.state;
  } else if (action === "fee" && address && (feeBody = b64(b.body, 4096))) {
    for (const v of [b.initCode, b.initData]) {
      if (v !== undefined && v !== null && !b64(v, 4096)) return json({ error: "Bad request." }, 400);
    }
    initCode = b64(b.initCode, 4096) ?? undefined;
    initData = b64(b.initData, 4096) ?? undefined;
    if (!(await isUnsignedTonBody(feeBody))) return json({ error: "Fee estimates take an unsigned message only." }, 400);
    cost = TONCENTER_COST.fee;
  } else if (action === "broadcast" && (boc = b64(b.boc, 8192))) {
    bocWalletId = await singleExternalBocWalletId(boc);
    if (bocWalletId === null) return json({ error: "Bad request." }, 400);
    cost = TONCENTER_COST.broadcast;
  } else if (action === "confirm" && address) {
    if (b.baselineLt !== undefined) {
      if (typeof b.baselineLt !== "string" || !/^\d{1,30}$/.test(b.baselineLt)) return json({ error: "Bad request." }, 400);
      baselineLt = b.baselineLt;
    }
    cost = TONCENTER_COST.confirm;
  } else {
    return json({ error: "Bad request." }, 400);
  }

  // Status is two env booleans, no upstream call: it gets its OWN per-IP
  // bucket and never touches the shared global/upstream budget, so status
  // reads cannot starve seals/claims/take-backs (2026-12-19 Medium). No
  // global status bucket at any size — that re-creates the bug smaller.
  // Residual, named: state/fee/confirm/broadcast still share the global
  // 60/min bucket; that generic-relay design item is parked, not solved here.
  if (action === "status") {
    const rate = await getRateStore().consume(deps.now ?? Date.now(), [
      { key: `tonclaim${network}:status:${clientIp(request)}`, limit: 30, windowMs: 60_000 },
    ]);
    if (!rate.ok) return json({ error: "Too many TON requests. Wait a minute." }, 429);
    return json({ sealPaused: switches.sealPaused, claimPaused: switches.claimPaused });
  }

  // Kill switches, before budget/upstream so a paused broadcast is provably
  // not sent. Seal is recognised by sender-subwallet wallet_id (label cannot
  // dodge it); a sweep labelled claim pauses, take-back NEVER pauses. A
  // sweep with no purpose label pauses when either switch is on — the honest
  // client always labels, and take-back always labels itself.
  if (action === "fee" && pausedFor(purpose))
    return json({ error: "Claim links are paused right now. Nothing was sent.", code: "paused" }, 503);
  if (action === "broadcast") {
    const isSeal = bocWalletId === tonClaimSenderSubwallet(network);
    const paused = isSeal ? switches.sealPaused
      : purpose === "takeback" ? false
      : purpose === "claim" ? switches.claimPaused
      : switches.sealPaused || switches.claimPaused;
    if (paused)
      return json({ error: "Claim links are paused right now. Nothing was sent.", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 503);
  }

  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  const rate = await getRateStore().consume(now, [
    { key: `tonclaim${network}:global`, limit: 60, windowMs: 60_000 },
    { key: `tonclaim${network}:${ip}`, limit: 30, windowMs: 60_000 },
    ...toncenterBudgetOps("read", cost, process.env, ip),
  ]);
  if (!rate.ok) {
    // Pre-upstream denial is the one provably-not-sent broadcast answer (ton-send discipline).
    return action === "broadcast"
      ? json({ error: "Too many TON requests. Wait a minute.", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 429)
      : json({ error: "Too many TON requests. Wait a minute." }, 429);
  }

  // Read-only calls (state, fee estimate, confirm) pace + bounded-retry like
  // ton-send reads, or confirm polling self-429s on the anonymous tier.
  // Broadcast never does: an ambiguous broadcast is never resent.
  const readDeps: TonClaimTestnetDeps = action !== "broadcast"
    ? {
        ...deps,
        // Pacing keys off this route's key only: the other network's key in
        // env must not skip anonymous-tier spacing on this host.
        fetch: pacedToncenterFetch({ ...deps, env: { TONCENTER_API_KEY: (deps.env ?? process.env)[KEY_ENV[network]] } }, Date.now() + 24_000, {
          retries: 2,
          onRetry: async () => (await getRateStore().consume(Date.now(), toncenterBudgetOps("read", TONCENTER_COST.retry, process.env, ip))).ok,
        }),
      }
    : deps;

  if (action === "state" && address) {
    const own = await account(network, readDeps, address);
    if (!own) return json({ error: "Couldn't read the claim account. Try again." }, 502);
    const seqno = await seqnoOf(network, readDeps, address, own.state);
    if (seqno === null) return json({ error: "Couldn't read the claim seqno. Nothing was sent." }, 502);
    return json({ state: own.state, balanceNano: own.balanceNano, lastLt: own.lastLt, syncUtime: own.syncUtime, seqno });
  }
  if (action === "fee" && address && feeBody) {
    const r = result(await upstream(network, readDeps, "estimateFee", {
      address, body: feeBody, init_code: initCode, init_data: initData, ignore_chksig: true,
    }));
    const fees = r?.source_fees as Record<string, unknown> | undefined;
    const parts = fees ? ["in_fwd_fee", "storage_fee", "gas_fee", "fwd_fee"].map((k) => nano(fees[k])) : [];
    return json({ feeNano: parts.length === 4 && parts.every((x) => x !== null) ? parts.reduce((a, x) => a + BigInt(x!), 0n).toString() : null });
  }
  if (action === "broadcast" && boc) {
    const answer = await upstream(network, deps, "sendBoc", { boc });
    const outcome = broadcastOutcome(answer);
    if (outcome !== "unknown") return json({ outcome });
    // Diagnostics only: upstream status, never the BoC/address. The code lets
    // the client say rate-limited instead of a generic unknown.
    console.warn(`[ton-claim-${network}] broadcast unknown`, { status: answer?.status ?? null });
    return json({ outcome, code: answer?.status === 429 ? "rate_limited" : "upstream_unknown" });
  }
  if (action === "confirm" && address) {
    // Clients only read txs: one upstream call, not account+seqno+txs.
    // archival=true for the same reason as ton-send confirm: a sender
    // subwallet that ages into a history gap would otherwise 500 every
    // confirm read (lt not in db) and landed seals would read unknown.
    const raw = await upstream(network, readDeps, `getTransactions?address=${encodeURIComponent(address)}&limit=${TON_CONFIRM_LIMIT}&archival=true`);
    const txs = await parseLandedTxs(raw?.json);
    const answer = raw?.json as { ok?: unknown; result?: unknown } | null;
    const readOk = answer?.ok === true && Array.isArray(answer.result) && txs.length === answer.result.slice(0, TON_CONFIRM_LIMIT).length;
    return json({ txs, windowComplete: tonWindowComplete(txs, baselineLt, readOk) });
  }
  return json({ error: "Bad request." }, 400);
}

/** POST /api/ton-claim-testnet — testnet-pinned. */
export function handleTonClaimTestnet(request: Request, deps: TonClaimTestnetDeps = {}): Promise<Response> {
  return handleTonClaim("testnet", request, deps);
}

/** POST /api/ton-claim-mainnet — mainnet-pinned, mainnet key only. */
export function handleTonClaimMainnet(request: Request, deps: TonClaimTestnetDeps = {}): Promise<Response> {
  return handleTonClaim("mainnet", request, deps);
}
