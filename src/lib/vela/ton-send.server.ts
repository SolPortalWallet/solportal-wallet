// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/ton-send: uncached Toncenter v2 proxy for native TON sending (state/seqno, fee
 * estimate, broadcast, confirmation). Signing happens on the device; a signed message passes
 * through here only as the broadcast BoC (fee estimates are zero-signature bodies, enforced
 * below), which this server can withhold but not alter.
 * No secrets, no comments or addresses logged, bounded inputs, own rate limits. The optional
 * TONCENTER_API_KEY is read if the owner has set it (anonymous Toncenter is 1 rps, so polling
 * can be slow without it); this code never changes environment or hosting settings.
 */
import { isFirstPartyBrowserRequest } from "@/lib/api-guard.server";
import { getRateStore } from "@/lib/rate-store";
import { TONCENTER_COST, toncenterBudgetOps } from "@/lib/upstream-budget.server";
import { pacedToncenterFetch } from "@/lib/toncenter-pacing.server";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { validateTonAddress } from "@/lib/vela/xchain";
import { clientIp } from "@/lib/vela/xchain.server";
import { base64ToHex, tonAddressIdentity } from "@/lib/vela/ton-parse";
import { pinnedJetton, type PinnedJetton } from "@/lib/vela/ton-jetton-registry";
import { derivePinnedJettonWallet } from "@/lib/vela/ton-usdt-wallet";
import { tradableJetton } from "@/lib/vela/mainnet-core";
import { codeHashOf, readGramStaking } from "@/lib/vela/gram-staking.server";
import { TELEGRAM_CONNECT_MAX_AGE_SEC, verifyTelegramLaunchData } from "@/lib/telegram/verify-init-data.server";
import { TON_BROADCAST_NOT_SENT, TON_CONFIRM_LIMIT, tonWindowComplete, type TonAccountState, type TonBroadcastOutcome, type TonLandedTx } from "@/lib/vela/ton-send";

const TIMEOUT_MS = 8_000;
const NO_STORE = { "cache-control": "no-store" } as const;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** The route's long-standing character cap, unchanged: it decides what is accepted. */
export const TON_SEND_MAX_BODY_CHARS = 16_384;
/**
 * Streamed byte bound in front of it. UTF-8 takes at most 3 bytes per UTF-16
 * code unit, so 3x the character cap can never refuse a body the character
 * cap would have accepted — signing payloads included — while an oversized
 * request is cancelled mid-stream instead of buffered whole first.
 */
export const TON_SEND_MAX_BODY_BYTES = TON_SEND_MAX_BODY_CHARS * 3;
export type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; sleep?: (ms: number) => Promise<void> };

async function toncenter(deps: Deps, path: string, body?: unknown, version = "v2"): Promise<{ status: number; json: unknown } | null> {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  try {
    const res = await f(`https://toncenter.com/api/${version}/${path}`, {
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
export function parseTonState(v: unknown): TonAccountState | null {
  return v === "active" || v === "uninitialized" || v === "frozen" ? v : v === "nonexist" || v === "uninit" ? "uninitialized" : null;
}
const nano = (v: unknown) => (typeof v === "string" && /^\d{1,40}$/.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : null);

async function account(deps: Deps, address: string) {
  const answer = await toncenter(deps, `getAddressInformation?address=${encodeURIComponent(address)}`);
  if (!answer || answer.status < 200 || answer.status >= 300) return null; // a non-2xx is no account, whatever its body claims
  const r = result(answer);
  if (!r) return null;
  const state = parseTonState(r.state);
  const balanceNano = nano(r.balance);
  if (!state || balanceNano === null) return null;
  const lt = (r.last_transaction_id as { lt?: unknown } | undefined)?.lt;
  return {
    state, balanceNano,
    lastLt: typeof lt === "string" && /^\d{1,30}$/.test(lt) ? lt : "0",
    syncUtime: typeof r.sync_utime === "number" && Number.isSafeInteger(r.sync_utime) ? r.sync_utime : null,
    // Internal only, bounded like every other code read: the pinned jetton
    // wallet check below hashes it, and no handler answer may carry it
    // (the state answer names its fields explicitly, never spreads this).
    code: typeof r.code === "string" && r.code.length > 0 && r.code.length <= 131_072 ? r.code : null,
  };
}
async function seqnoOf(deps: Deps, address: string, state: TonAccountState): Promise<number | null> {
  if (state !== "active") return 0;
  const r = result(await toncenter(deps, `getWalletInformation?address=${encodeURIComponent(address)}`));
  if (!r || r.wallet !== true) return null;
  if (typeof r.wallet_id === "number" && r.wallet_id !== 698983191) return null;
  if (typeof r.wallet_type === "string" && !/v4/i.test(r.wallet_type)) return null;
  return typeof r.seqno === "number" && Number.isSafeInteger(r.seqno) && r.seqno >= 0 ? r.seqno : null;
}

export async function parseLandedTxs(json: unknown): Promise<TonLandedTx[]> {
  const j = json as { ok?: unknown; result?: unknown } | null;
  if (j?.ok !== true || !Array.isArray(j.result)) return [];
  const ton = await import("@ton/core");
  // Opcode + query id from an incoming body, bounded and fail-closed: one
  // cell, at most 8 KB of base64 (a DeDust payout body is 97 bits), opcode
  // only with 32 bits present, query id only with 64 more. Anything else is
  // nulls, so a hostile or buggy upstream body can never mint a payout.
  const bodyHead = (body: unknown): { opcode: number | null; queryId: string | null } => {
    if (typeof body !== "string" || body.length === 0 || body.length > 8_192 || !B64.test(body)) return { opcode: null, queryId: null };
    try {
      const cells = ton.Cell.fromBoc(Buffer.from(body, "base64"));
      if (cells.length !== 1) return { opcode: null, queryId: null };
      const s = cells[0]!.beginParse();
      if (s.remainingBits < 32) return { opcode: null, queryId: null };
      const opcode = s.loadUint(32);
      return { opcode, queryId: s.remainingBits >= 64 ? s.loadUintBig(64).toString() : null };
    } catch { return { opcode: null, queryId: null }; }
  };
  const out: TonLandedTx[] = [];
  for (const raw of j.result.slice(0, TON_CONFIRM_LIMIT)) {
    const t = raw as {
      transaction_id?: { lt?: unknown; hash?: unknown };
      in_msg?: { body_hash?: unknown; source?: unknown; value?: unknown; msg_data?: { body?: unknown } };
      out_msgs?: unknown;
    };
    const lt = typeof t?.transaction_id?.lt === "string" && /^\d{1,30}$/.test(t.transaction_id.lt) ? t.transaction_id.lt : null;
    const hash = typeof t?.transaction_id?.hash === "string" ? base64ToHex(t.transaction_id.hash) : null;
    if (!lt || !hash) continue;
    const outs = (Array.isArray(t.out_msgs) ? t.out_msgs : []).flatMap((m) => {
      const o = m as { destination?: unknown; value?: unknown };
      const valueNano = nano(o?.value);
      return typeof o?.destination === "string" && o.destination.length <= 80 && valueNano !== null
        ? [{ destination: o.destination, valueNano }] : [];
    });
    // in_msg.body_hash is the cell hash of the incoming body (verified against live
    // Toncenter answers 2026-12-11): it binds a landed tx to the exact signed message.
    const inBodyHash = typeof t?.in_msg?.body_hash === "string" ? base64ToHex(t.in_msg.body_hash) : null;
    // Incoming source/value/body head (shape verified live 2026-12-12: in_msg
    // .source/.value/.msg_data.body, the body a base64 BoC). An external
    // message has an empty source, which reads as null here.
    const source = typeof t?.in_msg?.source === "string" && /^[A-Za-z0-9_\-+/:]{1,80}$/.test(t.in_msg.source) ? t.in_msg.source : null;
    const inMsg = { source, valueNano: nano(t?.in_msg?.value), ...bodyHead(t?.in_msg?.msg_data?.body) };
    out.push({ lt, hash, inBodyHash, outs, inMsg });
  }
  return out;
}

/**
 * True only for a wallet body whose first 64 bytes (the v4 signature slot) are all zero.
 * Fee estimation must never receive a signed body: signed body + address + init cells are
 * enough to reconstruct and broadcast the message, so a signed-looking body is refused
 * here even if a client bug sent one. Malformed cells are refused too.
 */
export async function isUnsignedTonBody(bodyB64: string): Promise<boolean> {
  try {
    const ton = await import("@ton/core");
    const cells = ton.Cell.fromBoc(Buffer.from(bodyB64, "base64"));
    if (cells.length !== 1) return false;
    const slice = cells[0]!.beginParse();
    if (slice.remainingBits < 512) return false;
    return slice.loadBuffer(64).every((b) => b === 0);
  } catch { return false; }
}

/** Only an explicit upstream refusal is rejected; timeouts/5xx/429 are unknown and must be polled, never rebuilt. */
export function broadcastOutcome(r: { status: number; json: unknown } | null): TonBroadcastOutcome {
  if (!r) return "unknown";
  const j = r.json as { ok?: unknown } | null;
  if (r.status >= 200 && r.status < 300 && j?.ok === true) return "accepted";
  if (r.status >= 400 && r.status < 500 && r.status !== 429 && j?.ok === false) return "rejected";
  return "unknown";
}


/**
 * Pinned jetton wallet + balance, read-only (USDT was first, jettons PR A). The entry
 * comes from the reviewed registry only — never an arbitrary master from a request.
 * The wallet is derived LOCALLY from the pinned code and master (ton-usdt-wallet.ts,
 * audit B-M2), then the pinned master's TEP-74 get_wallet_address (Toncenter v3
 * runGetMethod — shape captured live 2026-12-11: {exit_code, stack:[{type,value}]},
 * numbers hex) must name that exact address or the read fails closed: a lying RPC
 * cannot substitute another contract, and a master code change stops reads instead
 * of silently using a stale derivation. Never guessed from a symbol or indexer row.
 * An entry without a pinned local derivation is refused outright — adding one to
 * the registry means proving its code/layout the same way first.
 * Uninitialized is the only proven zero; frozen or any malformed answer is unavailable.
 * An active wallet's deployed code cell — already in the account answer, so
 * zero extra calls — must hash locally to the pinned wallet code hash before
 * get_wallet_data is even asked (2026-12-16 capture proved Toncenter returns
 * the unresolved library-reference cell for the library coins and the ordinary
 * pinned cell for the rest, one deployed wallet per coin). A mismatch, missing
 * or junk code is unavailable, deliberately NOT a named code change: this read
 * also serves balances and the USDT send, and a throw-shaped refusal here
 * could reach post-broadcast polling. Then get_wallet_data must name this
 * owner and the pinned master before its balance is trusted.
 */
export type UsdtWallet = { jettonWallet: string; units: string; deployed: boolean };
type StackEntry = { type?: unknown; value?: unknown };
async function runGet(deps: Deps, address: string, method: string, stack: unknown[]): Promise<StackEntry[] | null> {
  const r = await toncenter(deps, "runGetMethod", { address, method, stack }, "v3");
  const j = r?.json as { exit_code?: unknown; stack?: unknown } | null;
  return r && r.status >= 200 && r.status < 300 && j?.exit_code === 0 && Array.isArray(j.stack) ? (j.stack as StackEntry[]) : null;
}
export async function readPinnedJettonWallet(deps: Deps, entry: PinnedJetton, owner: string): Promise<UsdtWallet | null> {
  const ton = await import("@ton/core");
  const cellAddress = (e: StackEntry | undefined): string | null => {
    if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
    try { return ton.Cell.fromBase64(e.value).beginParse().loadAddress()?.toString() ?? null; } catch { return null; }
  };
  // Only an entry with a pinned local derivation (the tradable table) reads;
  // the registry and table masters must be the same contract.
  const pins = tradableJetton(entry.id);
  if (!pins || tonAddressIdentity(entry.master) !== tonAddressIdentity(pins.master)) return null;
  let ownerCell: string;
  let local: string;
  try {
    const ownerAddress = ton.Address.parse(owner);
    ownerCell = ton.beginCell().storeAddress(ownerAddress).endCell().toBoc().toString("base64");
    local = derivePinnedJettonWallet(ton, pins, ownerAddress).toString();
  } catch { return null; }
  const derived = await runGet(deps, entry.master, "get_wallet_address", [{ type: "slice", value: ownerCell }]);
  const named = derived?.length === 1 ? cellAddress(derived[0]) : null;
  if (!named || tonAddressIdentity(named) !== tonAddressIdentity(local)) return null;
  const jettonWallet = local;
  const wallet = await account(deps, jettonWallet);
  if (wallet?.state === "uninitialized") return { jettonWallet, units: "0", deployed: false }; // no code exists to check
  if (wallet?.state !== "active") return null; // frozen/unknown is unavailable, never zero
  if (codeHashOf(ton, wallet.code) !== pins.walletCodeHash) return null; // changed/missing/junk code: no wallet data
  const data = await runGet(deps, jettonWallet, "get_wallet_data", []);
  if (!data || data.length < 3) return null;
  const num = data[0];
  const units = num?.type === "num" && typeof num.value === "string" && /^(0x[0-9a-fA-F]{1,64}|\d{1,40})$/.test(num.value)
    ? BigInt(num.value) : null;
  const dataOwner = cellAddress(data[1]);
  const dataMaster = cellAddress(data[2]);
  if (units === null || !dataOwner || !dataMaster) return null;
  if (tonAddressIdentity(dataOwner) !== tonAddressIdentity(owner)) return null;
  if (tonAddressIdentity(dataMaster) !== tonAddressIdentity(entry.master)) return null;
  return { jettonWallet, units: units.toString(), deployed: true };
}

/** USDT exactly as before: the registry's USDT entry through the generalized reader. */
export async function readUsdtWallet(deps: Deps, owner: string): Promise<UsdtWallet | null> {
  const entry = pinnedJetton("usdt");
  return entry ? readPinnedJettonWallet(deps, entry, owner) : null;
}

export async function handleTonSend(request: Request, deps: Deps = {}): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const read = await readBoundedBody(request, TON_SEND_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") return json({ error: "Too large." }, 413);
  const text = read.ok ? read.text : "";
  if (text.length > TON_SEND_MAX_BODY_CHARS) return json({ error: "Too large." }, 413);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return json({ error: "Bad request." }, 400); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Bad request." }, 400);
  const b = parsed as Record<string, unknown>;

  // Validate the whole request BEFORE charging any budget (re-audit
  // 2026-12-11 M1): junk actions, bad addresses and malformed bodies used to
  // cost 3 units of the shared Toncenter budget each, so nonsense alone
  // could starve real sends. Nothing below this block reaches Toncenter
  // unless the action and every field it uses are already known good; the
  // unsigned-fee-body check is part of that, not an afterthought.
  const addr = (v: unknown) => { const c = validateTonAddress(v); return c.ok && c.address.length === 48 ? c.address : null; };
  const b64 = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max && B64.test(v) ? v : null);
  const address = addr(b.address);
  let destination: string | null = null;
  let feeBody: string | null = null;
  let initCode: string | undefined;
  let initData: string | undefined;
  let boc: string | null = null;
  let baselineLt: string | null = null;
  let toncenterCost: number;
  if (b.action === "state" && address) {
    if (b.destination !== undefined) {
      destination = addr(b.destination);
      if (!destination) return json({ error: "Bad destination." }, 400);
    }
    toncenterCost = destination ? TONCENTER_COST.stateWithDestination : TONCENTER_COST.state;
  } else if (b.action === "fee" && address && (feeBody = b64(b.body, 4096))) {
    // Init cells are null/absent for a deployed wallet; anything else must
    // be a bounded base64 cell, never silently dropped into a wrong estimate.
    for (const v of [b.initCode, b.initData]) {
      if (v !== undefined && v !== null && !b64(v, 4096)) return json({ error: "Bad request." }, 400);
    }
    initCode = b64(b.initCode, 4096) ?? undefined;
    initData = b64(b.initData, 4096) ?? undefined;
    if (!(await isUnsignedTonBody(feeBody))) return json({ error: "Fee estimates take an unsigned message only." }, 400);
    toncenterCost = TONCENTER_COST.fee;
  } else if (b.action === "broadcast" && (boc = b64(b.boc, 8192))) {
    toncenterCost = TONCENTER_COST.broadcast;
  } else if (b.action === "confirm" && address) {
    if (b.baselineLt !== undefined) {
      if (typeof b.baselineLt !== "string" || !/^\d{1,30}$/.test(b.baselineLt)) return json({ error: "Bad request." }, 400);
      baselineLt = b.baselineLt;
    }
    toncenterCost = TONCENTER_COST.confirm;
  } else if (b.action === "usdt" && address) {
    toncenterCost = TONCENTER_COST.jettonWallet;
  } else if (b.action === "staking" && address) {
    // Telegram-only 6-unit read (review 2026-12-13): signed initData is
    // re-verified here, BEFORE budget, so unauthenticated calls can never
    // spend send-tier headroom. Same 1-hour replay window as the launch gate.
    const token = (deps.env ?? process.env).TELEGRAM_BOT_TOKEN?.trim();
    if (!token || typeof b.telegramInitData !== "string" ||
        !verifyTelegramLaunchData(b.telegramInitData, token, Math.floor((deps.now ?? Date.now()) / 1000), TELEGRAM_CONNECT_MAX_AGE_SEC))
      return json({ error: "GRAM staking is inside Telegram only. Reopen SolPortal in Telegram. Nothing was sent." }, 401);
    toncenterCost = TONCENTER_COST.gramStaking;
  } else if (b.action === "jetton" && address && tradableJetton(b.id) && pinnedJetton(String(b.id))) {
    // Id only, validated against the table BEFORE budget (M1): an address,
    // symbol or unknown id never reaches Toncenter.
    toncenterCost = TONCENTER_COST.jettonWallet;
  } else {
    return json({ error: "Bad request." }, 400);
  }

  const now = deps.now ?? Date.now();
  const ip = clientIp(request);
  // Shared Toncenter budget at the send tier: reads/quotes can never take
  // this headroom, and the per-IP counter shared by every Toncenter route
  // means this route alone cannot spend it all either
  // (upstream-budget.server.ts). Cost is the validated action's worst-case
  // upstream calls; a denial here is before any broadcast, so nothing was
  // sent and the client may safely retry later.
  const rate = await getRateStore().consume(now, [
    { key: "tonsend:global", limit: 600, windowMs: 60_000 },
    { key: `tonsend:${ip}`, limit: 60, windowMs: 60_000 },
    ...toncenterBudgetOps("send", toncenterCost, process.env, ip),
  ]);
  if (!rate.ok) {
    // A denied consume (route limit, shared/per-IP budget, or the rate store
    // failing closed) is the ONE broadcast answer that is provably not sent:
    // no Toncenter call has been made on this path, and none is made after
    // it. Say so in structure, not prose, so the client stops cleanly
    // instead of reporting a never-sent message as ambiguous (review
    // 2026-12-13). Reads keep the plain 429; anything past this branch —
    // upstream 429/5xx/timeout included — is never labelled not sent.
    return b.action === "broadcast"
      ? json({ error: "Too many TON requests. Wait a minute.", code: TON_BROADCAST_NOT_SENT, outcome: "not_sent" }, 429)
      : json({ error: "Too many TON requests. Wait a minute." }, 429);
  }

  // State and USDT are sequential read-only calls (Trade review fires one
  // right after the other), so unpaced they routinely lost to anonymous
  // Toncenter's ~1 rps 429 — reproduced 2026-12-12, see
  // toncenter-pacing.server.ts. Pace those two actions and retry a
  // 429/5xx/network answer at most twice per request, each retry charged
  // one more send-tier budget unit as it happens (a denied charge stops
  // the retry, so the budget ceiling is never exceeded and a quiet request
  // costs exactly what it did before). Broadcast NEVER goes through this
  // (an ambiguous broadcast is never resent); the fee estimate is retried
  // by the client. Confirm is paced too: its three sequential reads
  // self-429 on the anonymous tier exactly like state/usdt did (the claim
  // route already paces confirm for this reason), and a 429ed seqno/tx
  // read turns a landed send into minutes of Waiting, then unknown.
  const readDeps: Deps = b.action === "state" || b.action === "usdt" || b.action === "jetton" || b.action === "confirm"
    ? {
        ...deps,
        fetch: pacedToncenterFetch(deps, Date.now() + 24_000, { // inside the route's 30 s function limit
          retries: 2,
          onRetry: async () => (await getRateStore().consume(Date.now(), toncenterBudgetOps("send", TONCENTER_COST.retry, process.env, ip))).ok,
        }),
      }
    : deps;

  if (b.action === "state" && address) {
    const own = await account(readDeps, address);
    if (!own) return json({ error: "Couldn't read the TON wallet. Try again." }, 502);
    const seqno = await seqnoOf(readDeps, address, own.state);
    if (seqno === null) return json({ error: "Couldn't read the TON wallet seqno. Nothing was sent." }, 502);
    let destinationState: TonAccountState | null = null;
    if (destination) {
      destinationState = (await account(readDeps, destination))?.state ?? null;
      if (!destinationState) return json({ error: "Couldn't check the destination. Nothing was sent." }, 502);
    }
    // Named fields only: own.code is internal and must never ride an answer.
    return json({ state: own.state, balanceNano: own.balanceNano, lastLt: own.lastLt, syncUtime: own.syncUtime, seqno, destinationState });
  }
  if (b.action === "fee" && address && feeBody) {
    const r = result(await toncenter(deps, "estimateFee", {
      // ignore_chksig: the body carries a zero signature by design (checked above).
      address, body: feeBody, init_code: initCode, init_data: initData, ignore_chksig: true,
    }));
    const fees = r?.source_fees as Record<string, unknown> | undefined;
    const parts = fees ? ["in_fwd_fee", "storage_fee", "gas_fee", "fwd_fee"].map((k) => nano(fees[k])) : [];
    return json({ feeNano: parts.length === 4 && parts.every((x) => x !== null) ? parts.reduce((a, x) => a + BigInt(x!), 0n).toString() : null });
  }
  if (b.action === "broadcast" && boc) {
    return json({ outcome: broadcastOutcome(await toncenter(deps, "sendBoc", { boc })) });
  }
  if (b.action === "confirm" && address) {
    const own = await account(readDeps, address);
    // archival=true: the non-archival lite server only holds recent blocks,
    // so walking 100 txs back across a history gap 500s the WHOLE read
    // (LITE_SERVER_UNKNOWN, lt not in db — reproduced on a real wallet
    // 2026-12-18). Every poll then returned no txs and a landed send read
    // unknown after minutes of Waiting. Archival reads the full window;
    // pre-baseline rows still cannot match (tonMatchingTx requires
    // lt > baseline and this message's body hash).
    const raw = await toncenter(readDeps, `getTransactions?address=${encodeURIComponent(address)}&limit=${TON_CONFIRM_LIMIT}&archival=true`);
    const txs = await parseLandedTxs(raw?.json);
    const answer = raw?.json as { ok?: unknown; result?: unknown } | null;
    // Complete only on a good read with nothing malformed dropped, reaching the baseline.
    const readOk = answer?.ok === true && Array.isArray(answer.result) && txs.length === answer.result.slice(0, TON_CONFIRM_LIMIT).length;
    return json({
      seqno: own ? await seqnoOf(readDeps, address, own.state) : null,
      state: own?.state ?? null, balanceNano: own?.balanceNano ?? null,
      txs, windowComplete: tonWindowComplete(txs, baselineLt, readOk),
    });
  }
  if (b.action === "usdt" && address) {
    const wallet = await readUsdtWallet(readDeps, address);
    if (!wallet) return json({ error: "Couldn't read the USDT balance. Try again." }, 502);
    return json(wallet);
  }
  if (b.action === "staking" && address) {
    // Deliberately NOT readDeps: staking reads take zero retries and a
    // Toncenter 429 hard-stops the whole read (gram-staking.server.ts).
    const read = await readGramStaking(deps, address);
    if (read === "rate-limited") return json({ error: "TON is busy right now. Wait a minute. Nothing was sent." }, 429);
    if (!read) return json({ error: "Couldn't read Tonstakers right now. Nothing was sent." }, 502);
    return json(read);
  }
  if (b.action === "jetton" && address) {
    const entry = pinnedJetton(String(b.id));
    const wallet = entry ? await readPinnedJettonWallet(readDeps, entry, address) : null;
    if (!wallet || !entry) return json({ error: "Couldn't read that token balance. Try again." }, 502);
    return json({ ...wallet, id: entry.id });
  }
  return json({ error: "Bad request." }, 400);
}
