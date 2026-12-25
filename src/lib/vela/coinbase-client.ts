// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Browser half of Coinbase staging Buy. The server sends a nonce and an expiry only; this
 * builds the canonical message itself (coinbase.ts) and refuses a response carrying any
 * other text, so the wallet never signs arbitrary server-supplied bytes. The caller passes
 * the guarded signMessage, which still refuses transaction-shaped bytes.
 */
import { COINBASE_CHALLENGE_TTL_MS, COINBASE_NONCE_RE, coinbaseAmountUsd, coinbaseAuthMessage, isCoinbaseOnrampUrl } from "@/lib/vela/coinbase";

export type CoinbaseClientDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  sign: (message: Uint8Array) => Promise<Uint8Array> | Uint8Array;
};

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

async function post(doFetch: typeof fetch, body: unknown): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await doFetch("/api/coinbase-session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    cache: "no-store",
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
}

/**
 * Single flight per address+host+amount, module-level so it survives component remounts.
 * A duplicate concurrent run (double-tap, remount, racing overlay) mints its own
 * challenge and races the first: two signatures, two sessions, double rate-limit
 * burn, and whichever settles last wins the screen — CDP's reviewer saw one session
 * succeed and a duplicate fail, and the error overwrote the success. Concurrent
 * callers share one run instead.
 * Cleared on settle, so a genuine retry after failure starts fresh.
 */
const inFlight = new Map<string, Promise<string>>();

/** One challenge, one signature, one single-use Coinbase URL. Throws plain words only. */
export function startCoinbaseBuy(input: { address: string; host: string; amountUsd: number }, deps: CoinbaseClientDeps): Promise<string> {
  const amountUsd = coinbaseAmountUsd(input.amountUsd);
  if (amountUsd === null) return Promise.reject(new Error("Pick an amount from $5 to $2,500."));
  const key = JSON.stringify([input.host, input.address, amountUsd]);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const run = runCoinbaseBuy({ ...input, amountUsd }, deps).finally(() => {
    if (inFlight.get(key) === run) inFlight.delete(key);
  });
  inFlight.set(key, run);
  return run;
}

async function runCoinbaseBuy(input: { address: string; host: string; amountUsd: number }, deps: CoinbaseClientDeps): Promise<string> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const now = (deps.now ?? Date.now)();
  const challenge = await post(doFetch, { action: "challenge", address: input.address, amountUsd: input.amountUsd });
  if (!challenge.ok) throw new Error(challenge.status === 429 ? "Too many tries. Wait a few minutes." : "Coinbase Buy isn't available right now.");
  const { nonce, expiresAt, message: serverMessage } = challenge.body;
  if (
    typeof nonce !== "string" ||
    !COINBASE_NONCE_RE.test(nonce) ||
    typeof expiresAt !== "number" ||
    expiresAt <= now ||
    expiresAt > now + COINBASE_CHALLENGE_TTL_MS + 60_000
  ) {
    throw new Error("Coinbase Buy isn't available right now.");
  }
  const message = coinbaseAuthMessage({ host: input.host, address: input.address, nonce, expiresAt, amountUsd: input.amountUsd });
  if (serverMessage !== undefined && serverMessage !== message) throw new Error("Coinbase Buy isn't available right now.");
  const signature = await deps.sign(new TextEncoder().encode(message));
  const session = await post(doFetch, { action: "session", address: input.address, nonce, signature: b64(signature), amountUsd: input.amountUsd });
  if (!session.ok || !isCoinbaseOnrampUrl(session.body.url)) {
    // The server sends this code only after the wallet signature verifies, so naming
    // the staging test list here tells the signer about its own wallet only. Without
    // it a reviewer whose wallet is not allowlisted sees the same "isn't available"
    // as a real outage and reports the integration broken (CDP, 2026-12-19).
    if (session.body.error === "coinbase-not-allowlisted") {
      throw new Error("This wallet is not on the Coinbase staging test list yet. Send us this wallet's public address and we will add it for the review.");
    }
    throw new Error(session.status === 429 ? "Too many tries. Wait a few minutes." : "Coinbase Buy isn't available right now.");
  }
  return session.body.url;
}
