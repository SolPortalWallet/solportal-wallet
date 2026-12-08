// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Landing a signed mainnet transaction (pure loop; RPC and clock injected so it can be tested).
 *
 * Standard Solana practice: send once with preflight, then rebroadcast the SAME signed bytes
 * (skipPreflight, maxRetries 0) every ~2 s while polling getSignatureStatuses, until it is
 * confirmed, fails on-chain, or the block height passes lastValidBlockHeight (then it can never
 * land: a genuine expiry). Re-sending identical bytes is safe: one signature lands at most once.
 *
 * /api/rpc allows 90 calls a minute per IP (40 of them sendTransaction). Each ~2 s tick rebroadcasts;
 * status is polled every other tick (status + block height batched in one request, 2 calls), so steady
 * state is ~45 requests (~60 calls, ~30 sends) a minute.
 * A hard LANDING_REQUEST_BUDGET per rolling minute backs that up, always keeping room for polls,
 * and leaves the rest of the limit to the screen around it.
 */

export const REBROADCAST_INTERVAL_MS = 2_000;
/** Requests the loop may make per rolling minute (proxy limit is 90 calls/min/IP). */
export const LANDING_REQUEST_BUDGET = 45;
/** Status is polled on the first tick and then every this many ticks (2 → every ~4 s). */
export const POLL_EVERY_TICKS = 2;
/** Budget slots a rebroadcast must leave free so a status poll always fits. */
const POLL_RESERVE = 2;
export const LANDING_WINDOW_MS = 60_000;
/** Safety net: a blockhash lives ~60-90 s; give up waiting (not landing) after this. */
export const LANDING_MAX_MS = 150_000;

export const EXPIRED_MESSAGE = "The network dropped it before confirming (blockhash expired). Check Solscan; if it isn't there, nothing was sent.";

/** Thrown only when the blockhash has provably expired with no status: the tx can never land. */
export class BlockhashExpiredError extends Error {
  readonly expired = true;
  constructor() {
    super(EXPIRED_MESSAGE);
    this.name = "BlockhashExpiredError";
  }
}

export function isBlockhashExpired(error: unknown): boolean {
  return error instanceof BlockhashExpiredError || (error instanceof Error && /blockhash expired/i.test(error.message));
}

export type LandingStatus = { err: unknown; confirmationStatus?: string | null } | null;

export type LandingRpc = {
  /** sendTransaction of the raw signed bytes; resolves to the signature. */
  send(raw: Uint8Array, opts: { skipPreflight: boolean }): Promise<string>;
  /** getSignatureStatuses([sig]) + getBlockHeight, ideally in one batched request. */
  poll(sig: string): Promise<{ status: LandingStatus; blockHeight: number | null }>;
};

export type LandingClock = { now(): number; sleep(ms: number): Promise<void> };

export const realClock: LandingClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Sliding-window request budget. */
export class RequestBudget {
  private stamps: number[] = [];
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  constructor(limit: number, windowMs: number, now: () => number) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }
  take(): boolean {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < this.windowMs);
    if (this.stamps.length >= this.limit) return false;
    this.stamps.push(t);
    return true;
  }
  used(): number {
    const t = this.now();
    return this.stamps.filter((s) => t - s < this.windowMs).length;
  }
}

export type LandingOptions = {
  raw: Uint8Array;
  lastValidBlockHeight: number;
  rpc: LandingRpc;
  clock?: LandingClock;
  onSent?: (sig: string) => void;
  intervalMs?: number;
  budget?: number;
  maxMs?: number;
};

export type LandingResult = { signature: string; rebroadcasts: number; polls: number };

/** Sends, rebroadcasts and polls until confirmed. Throws on-chain failure, expiry, or timeout. */
export async function landTransaction(o: LandingOptions): Promise<LandingResult> {
  const clock = o.clock ?? realClock;
  const interval = o.intervalMs ?? REBROADCAST_INTERVAL_MS;
  const budgetLimit = o.budget ?? LANDING_REQUEST_BUDGET;
  const budget = new RequestBudget(budgetLimit, LANDING_WINDOW_MS, () => clock.now());
  const maxMs = o.maxMs ?? LANDING_MAX_MS;

  budget.take();
  // First send with preflight: a bad transaction fails here with a readable error, nothing lands.
  const signature = await o.rpc.send(o.raw, { skipPreflight: false });
  o.onSent?.(signature);
  const started = clock.now();
  let lastSend = started;
  let rebroadcasts = 0;
  let polls = 0;

  let tick = 0;
  for (;;) {
    await clock.sleep(interval);
    tick++;
    if (clock.now() - started > maxMs) throw new Error("Still confirming after a couple of minutes. Check the Solscan link before trying again.");

    if ((tick === 1 || tick % POLL_EVERY_TICKS === 0) && budget.take()) {
      polls++;
      let res: Awaited<ReturnType<LandingRpc["poll"]>> | null = null;
      try {
        res = await o.rpc.poll(signature);
      } catch {
        res = null; // a dropped poll is retried next time
      }
      if (res) {
        const { status, blockHeight } = res;
        if (status?.err) throw new Error(`Transaction failed on mainnet: ${JSON.stringify(status.err).slice(0, 120)}`);
        if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
          return { signature, rebroadcasts, polls };
        }
        if (!status && blockHeight !== null && blockHeight > o.lastValidBlockHeight) throw new BlockhashExpiredError();
      }
    }

    if (clock.now() - lastSend >= interval && budget.used() < budgetLimit - POLL_RESERVE && budget.take()) {
      lastSend = clock.now();
      rebroadcasts++;
      try {
        await o.rpc.send(o.raw, { skipPreflight: true });
      } catch {
        /* "already processed", a blip, or an expired hash: the poll decides */
      }
    }
  }
}
