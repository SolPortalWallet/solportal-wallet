// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { describe, it } from "node:test";

import {
  allowanceMonth,
  base58Encode,
  bronzeAllowanceMessage,
  bronzeClaimMessage,
  CLAIM_INTENT_TTL_MS,
  RESERVATION_TTL_MS,
} from "./solomon-pass-bronze.ts";
import { MemoryBronzeBadgeStore } from "./solomon-pass-bronze.server.ts";
import { bronzeSendOutcomeKnownNotLanded } from "./solomon-pass-bronze-client.ts";
import { handleBronzePost, verifyFreeReclaimTx } from "./solomon-pass-bronze-wiring.server.ts";

const NOW = Date.UTC(2026, 11, 26, 1, 0, 0);
const FEE_WALLET = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SYSTEM = "11111111111111111111111111111111";
const ACCT = "AcctA11111111111111111111111111111111111111";
const EARN_SIG = "5".repeat(88);
const FREE_SIG = "6".repeat(88);

function makeWallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = (publicKey as KeyObject).export({ format: "der", type: "spki" }) as Buffer;
  const wallet = base58Encode(new Uint8Array(der.subarray(der.length - 32)));
  return {
    wallet,
    sign: (message: string) =>
      base58Encode(new Uint8Array(cryptoSign(null, Buffer.from(message, "utf8"), privateKey))),
  };
}

function reclaimTx(wallet: string, feeLeg: number) {
  const gross = 2_039_280;
  const fee = 5_000;
  const ixs: unknown[] = [
    { programId: TOKEN, parsed: { type: "closeAccount", info: { account: ACCT, destination: wallet, owner: wallet } } },
  ];
  if (feeLeg > 0) {
    ixs.push({
      programId: SYSTEM,
      parsed: { type: "transfer", info: { source: wallet, destination: FEE_WALLET, lamports: feeLeg } },
    });
  }
  return {
    slot: 123_456,
    blockTime: Math.floor(NOW / 1000) - 60,
    meta: {
      err: null,
      fee,
      preBalances: [10_000_000, gross, 0],
      postBalances: [10_000_000 + gross - feeLeg - fee, 0, feeLeg],
      preTokenBalances: [],
      postTokenBalances: [],
      innerInstructions: [],
    },
    transaction: {
      signatures: [feeLeg > 0 ? EARN_SIG : FREE_SIG],
      message: {
        accountKeys: [wallet, ACCT, FEE_WALLET].map((pubkey) => ({
          pubkey,
          signer: pubkey === wallet,
          writable: true,
        })),
        instructions: ixs,
      },
    },
  };
}

function post(body: Record<string, unknown>): Request {
  return new Request("https://app.solportalwallet.com/api/solomon-pass-bronze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const envOn = {
  SOLOMON_PASS_BRONZE_BADGE: "1",
  SOLOMON_PASS_BRONZE_EARN_NOT_BEFORE_SEC: String(Math.floor(NOW / 1000) - 3600),
};

function claimBody(w: ReturnType<typeof makeWallet>, signer = w) {
  const expiresAtMs = NOW + CLAIM_INTENT_TTL_MS;
  const message = bronzeClaimMessage({
    proof: { wallet: w.wallet, signature: EARN_SIG, kind: "reclaim", network: "mainnet", feeLamports: 1, verifiedAtMs: NOW },
    expiresAtMs,
  });
  return {
    action: "claim",
    wallet: w.wallet,
    txSignature: EARN_SIG,
    kind: "reclaim",
    expiresAtMs,
    intentSignature: signer.sign(message),
  };
}

describe("Bronze wiring handler (gated)", () => {
  it("gated off answers before any RPC or store spend", async () => {
    let rpc = 0;
    const res = await handleBronzePost(post({ action: "status", wallet: makeWallet().wallet }), {
      env: {},
      skipGuards: true,
      now: () => NOW,
      fetchTx: async () => {
        rpc += 1;
        return null;
      },
    });
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.code, "gated_off");
    assert.equal(data.badge, false);
    assert.equal(rpc, 0);
  });

  it("claim earns once from a fee-paying reclaim; replay and stranger intent refuse", async () => {
    const w = makeWallet();
    const store = new MemoryBronzeBadgeStore();
    let rpc = 0;
    const deps = {
      env: envOn,
      store,
      skipGuards: true,
      now: () => NOW,
      fetchTx: async () => {
        rpc += 1;
        return reclaimTx(w.wallet, 40_785);
      },
    };
    const first = (await (await handleBronzePost(post(claimBody(w)), deps)).json()) as Record<string, unknown>;
    assert.equal(first.code, "earned");
    assert.equal(first.badge, true);
    assert.equal("record" in first, false);
    assert.equal("earnSignature" in first, false);
    assert.equal("feeLamports" in first, false);

    const replay = (await (await handleBronzePost(post(claimBody(w)), deps)).json()) as Record<string, unknown>;
    assert.equal(replay.badge, true);
    assert.notEqual(replay.code, "earned");

    const status = (await (
      await handleBronzePost(post({ action: "status", wallet: w.wallet }), deps)
    ).json()) as Record<string, unknown>;
    assert.deepEqual(status, { code: "earned", badge: true });

    const stranger = makeWallet();
    const before = rpc;
    const grief = await handleBronzePost(post(claimBody(w, stranger)), deps);
    assert.equal(grief.status, 400);
    assert.equal(rpc, before);
  });

  it("claim refuses without season-start env, on fee-config drift, and on zero-fee reclaim", async () => {
    const w = makeWallet();
    const noSeason = await handleBronzePost(post(claimBody(w)), {
      env: { SOLOMON_PASS_BRONZE_BADGE: "1" },
      store: new MemoryBronzeBadgeStore(),
      skipGuards: true,
      now: () => NOW,
      fetchTx: async () => reclaimTx(w.wallet, 40_785),
    });
    assert.equal(noSeason.status, 503);

    const drift = await handleBronzePost(post(claimBody(w)), {
      env: envOn,
      store: new MemoryBronzeBadgeStore(),
      skipGuards: true,
      now: () => NOW,
      feeWallet: makeWallet().wallet,
      fetchTx: async () => reclaimTx(w.wallet, 40_785),
    });
    assert.equal(drift.status, 503);

    const zeroFee = await handleBronzePost(post(claimBody(w)), {
      env: envOn,
      store: new MemoryBronzeBadgeStore(),
      skipGuards: true,
      now: () => NOW,
      fetchTx: async () => reclaimTx(w.wallet, 0),
    });
    assert.equal(zeroFee.status, 400);
  });

  it("reserve then commit only on a landed fee-free reclaim; fee leg refuses commit", async () => {
    const w = makeWallet();
    const store = new MemoryBronzeBadgeStore();
    const deps = {
      env: envOn,
      store,
      skipGuards: true,
      now: () => NOW,
      fetchTx: async (sig: string) => (sig === EARN_SIG ? reclaimTx(w.wallet, 40_785) : reclaimTx(w.wallet, 0)),
    };
    await handleBronzePost(post(claimBody(w)), deps);

    const month = allowanceMonth(NOW);
    const reservationId = "reservation-bronze-0001";
    const reserveReq = {
      action: "reserve" as const,
      wallet: w.wallet,
      month,
      reservationId,
      accounts: 1,
      feeLamports: 40_785,
      expiresAtMs: NOW + RESERVATION_TTL_MS,
    };
    const reserve = (await (
      await handleBronzePost(post({ ...reserveReq, signature: w.sign(bronzeAllowanceMessage(reserveReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(reserve.waiveFee, true);
    assert.equal(reserve.blockReclaim, false);

    const commitReq = {
      action: "commit" as const,
      wallet: w.wallet,
      month,
      reservationId,
      accounts: 1,
      feeLamports: 40_785,
      expiresAtMs: NOW + CLAIM_INTENT_TTL_MS,
      txSignature: FREE_SIG,
    };
    const commit = (await (
      await handleBronzePost(post({ ...commitReq, signature: w.sign(bronzeAllowanceMessage(commitReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(commit.code, "committed");

    assert.equal(verifyFreeReclaimTx(reclaimTx(w.wallet, 40_785), w.wallet, EARN_SIG).ok, false);
    const free = verifyFreeReclaimTx(reclaimTx(w.wallet, 0), w.wallet, FREE_SIG);
    assert.equal(free.ok, true);
    if (free.ok) {
      assert.equal(free.accounts, 1);
      assert.equal(free.grossLamports, 2_039_280);
      assert.equal(free.waivedFeeLamports, 40_785);
    }
    // Hidden balance leg breaks gross reconciliation.
    const skimmed = reclaimTx(w.wallet, 0) as ReturnType<typeof reclaimTx>;
    skimmed.meta.postBalances[0] -= 1_000;
    assert.equal(verifyFreeReclaimTx(skimmed, w.wallet, FREE_SIG).ok, false);
    assert.equal(verifyFreeReclaimTx(reclaimTx(w.wallet, 0), makeWallet().wallet, FREE_SIG).ok, false);

    const wrongDest = reclaimTx(w.wallet, 0) as ReturnType<typeof reclaimTx>;
    (wrongDest.transaction.message.instructions[0] as { parsed: { info: { destination: string } } }).parsed.info.destination =
      makeWallet().wallet;
    assert.equal(verifyFreeReclaimTx(wrongDest, w.wallet, FREE_SIG).ok, false);
  });

  it("finalized-fetch race: claim retries boundedly and pending record persists then clears", async () => {
    const w = makeWallet();
    const store = new MemoryBronzeBadgeStore();
    let calls = 0;
    const deps = {
      env: envOn,
      store,
      skipGuards: true,
      now: () => NOW,
      fetchTxRetryDelaysMs: [0, 1, 1],
      sleep: async () => {},
      fetchTx: async () => {
        calls += 1;
        return calls < 3 ? null : reclaimTx(w.wallet, 40_785);
      },
    };
    const res = (await (await handleBronzePost(post(claimBody(w)), deps)).json()) as Record<string, unknown>;
    assert.equal(res.code, "earned");
    assert.equal(calls, 3);
    assert.equal(await store.readPendingClaim(w.wallet, EARN_SIG), null);

    // Fetch never lands: pending_claim, record persisted for retry.
    const w2 = makeWallet();
    const store2 = new MemoryBronzeBadgeStore();
    let calls2 = 0;
    const deps2 = {
      env: envOn,
      store: store2,
      skipGuards: true,
      now: () => NOW,
      fetchTxRetryDelaysMs: [0, 1],
      sleep: async () => {},
      fetchTx: async () => {
        calls2 += 1;
        return null;
      },
    };
    const pendingRes = await handleBronzePost(post(claimBody(w2)), deps2);
    assert.equal(pendingRes.status, 503);
    assert.equal(((await pendingRes.json()) as Record<string, unknown>).code, "pending_claim");
    assert.equal(calls2, 2);
    assert.equal((await store2.readPendingClaim(w2.wallet, EARN_SIG))?.kind, "reclaim");
    assert.equal(await store2.readBadge(w2.wallet), null);
  });

  it("commit fetch race persists pending-commit, blocks second reserve, settle retry commits", async () => {
    const w = makeWallet();
    const store = new MemoryBronzeBadgeStore();
    let freeVisible = false;
    const deps = {
      env: envOn,
      store,
      skipGuards: true,
      now: () => NOW,
      fetchTxRetryDelaysMs: [0, 1],
      sleep: async () => {},
      fetchTx: async (sig: string) =>
        sig === EARN_SIG ? reclaimTx(w.wallet, 40_785) : freeVisible ? reclaimTx(w.wallet, 0) : null,
    };
    await handleBronzePost(post(claimBody(w)), deps);
    const month = allowanceMonth(NOW);
    const reserveReq = {
      action: "reserve" as const,
      wallet: w.wallet,
      month,
      reservationId: "reservation-bronze-0002",
      accounts: 1,
      feeLamports: 40_785,
      expiresAtMs: NOW + RESERVATION_TTL_MS,
    };
    const reserve = (await (
      await handleBronzePost(post({ ...reserveReq, signature: w.sign(bronzeAllowanceMessage(reserveReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(reserve.waiveFee, true);

    const commitReq = {
      action: "commit" as const,
      wallet: w.wallet,
      month,
      reservationId: "reservation-bronze-0002",
      accounts: 1,
      feeLamports: 40_785,
      expiresAtMs: NOW + CLAIM_INTENT_TTL_MS,
      txSignature: FREE_SIG,
    };
    const pendingRes = await handleBronzePost(
      post({ ...commitReq, signature: w.sign(bronzeAllowanceMessage(commitReq)) }),
      deps,
    );
    assert.equal(pendingRes.status, 503);
    assert.equal(((await pendingRes.json()) as Record<string, unknown>).code, "pending_commit");

    // Pending holds the month: no second waiver, release cannot free it.
    const secondReq = { ...reserveReq, reservationId: "reservation-bronze-0003" };
    const second = (await (
      await handleBronzePost(post({ ...secondReq, signature: w.sign(bronzeAllowanceMessage(secondReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(second.code, "pending_commit");
    assert.equal(second.waiveFee, false);
    const releaseReq = {
      action: "release" as const,
      wallet: w.wallet,
      month,
      reservationId: "reservation-bronze-0002",
      expiresAtMs: NOW + CLAIM_INTENT_TTL_MS,
    };
    const release = (await (
      await handleBronzePost(post({ ...releaseReq, signature: w.sign(bronzeAllowanceMessage(releaseReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(release.code, "pending_commit");

    // A verified landed fee-free close consumes the month even when the
    // signed terms drifted from the stored reservation: it must never
    // stay releasable for a second waiver.
    freeVisible = true;
    const wrongTerms = { ...commitReq, accounts: 2, feeLamports: 81_570 };
    const wrong = await handleBronzePost(post({ ...wrongTerms, signature: w.sign(bronzeAllowanceMessage(wrongTerms)) }), deps);
    assert.equal(wrong.status, 200);
    assert.equal(((await wrong.json()) as Record<string, unknown>).code, "committed");

    const settled = (await (
      await handleBronzePost(post({ ...commitReq, signature: w.sign(bronzeAllowanceMessage(commitReq)) }), deps)
    ).json()) as Record<string, unknown>;
    assert.equal(settled.code, "already_committed_same");
  });

  it("unknown send outcome is never known-not-landed", () => {
    assert.equal(bronzeSendOutcomeKnownNotLanded(new Error("Still confirming after a couple of minutes")), false);
    assert.equal(bronzeSendOutcomeKnownNotLanded(new Error("network dropped")), false);
    assert.equal(bronzeSendOutcomeKnownNotLanded(new Error("Unlock your wallet first. Nothing was sent.")), true);
    assert.equal(bronzeSendOutcomeKnownNotLanded(new Error("blockhash expired")), true);
    assert.equal(bronzeSendOutcomeKnownNotLanded(new Error("Transaction failed on mainnet: {}")), true);
  });
});
