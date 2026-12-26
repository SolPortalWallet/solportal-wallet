// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Local payout proof for Giveaway Links. No cluster, no broadcast, no
 * env, no production key. A passing run does not mean a winner was paid,
 * that the feature is safe, audited, legal, non-custodial, or guaranteed.
 * Mainnet payout stays unproven until Joe runs the phone proof himself.
 *
 * What this file executes: the real intent/fund/entry/claim handlers
 * against MemoryGiveawayStore, with a signed transaction captured from
 * the payout path and checked by verifyGiveawayPayoutTx. Redis Lua and
 * any RPC are not executed here.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { base58 } from "@scure/base";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { dropTestCommitment } from "./drop-test.ts";
import {
  GIVEAWAY_AGGREGATE_CAP_LAMPORTS,
  GIVEAWAY_CLAIM_WINDOW_MS,
  GIVEAWAY_ENTRY_WINDOW_MS,
  GIVEAWAY_MAX_PRIZE_LAMPORTS,
  GIVEAWAY_MAX_PRIZE_USD_CENTS,
  GIVEAWAY_MIN_PRIZE_LAMPORTS,
  decideGiveawaySeal,
} from "./giveaway-custody.ts";
import { revealGiveawaySecret, sealGiveawaySecret, type GiveawayEnvelope } from "./giveaway-custody.server.ts";
import {
  GIVEAWAY_HELD_OUTCOME,
  GIVEAWAY_IP_ATTEMPT_LIMIT,
  GIVEAWAY_IP_COUNTED_LIMIT,
  GIVEAWAY_MAINNET_CONCURRENT,
  GIVEAWAY_PAYOUT_CU_LIMIT,
  GIVEAWAY_PAYOUT_CU_PRICE_MICRO,
  GIVEAWAY_PAYOUT_FEE_LAMPORTS,
  verifyGiveawayPayoutTx,
} from "./giveaway-mainnet.ts";
import { buildGiveawayFundingTx, checkGiveawayFundingInstructions } from "./giveaway-mainnet-tx.ts";
import {
  MemoryGiveawayStore,
  giveawayMainnetConfig,
  handleGiveawayCounter,
  handleGiveawayEntry,
  handleGiveawayFund,
  handleGiveawayIntent,
  handleGiveawayStatus,
  type GiveawayMainnetDeps,
} from "./giveaway-mainnet.server.ts";
import { decideGiveawayTakeBack } from "./giveaway-practice.ts";

const MASTER = Buffer.alloc(32, 7).toString("base64url");
const ENV = {
  GIVEAWAY_CUSTODY_ENABLED: "1",
  GIVEAWAY_CUSTODY_MASTER_KEY: MASTER,
  GIVEAWAY_UNCLAIMED_OUTCOME: GIVEAWAY_HELD_OUTCOME,
  DROP_TEST_TURNSTILE_SITE_KEY: "site-key-fixture",
  DROP_TEST_TURNSTILE_SECRET_KEY: "site-secret-fixture",
  VERCEL_ENV: "production",
};
const SENDER = Keypair.fromSeed(new Uint8Array(32).fill(3)).publicKey.toBase58();
const WINNER = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
const OTHER = Keypair.fromSeed(new Uint8Array(32).fill(4)).publicKey.toBase58();
const NOW = 1_800_000_000_000;
const BLOCKHASH = Keypair.fromSeed(new Uint8Array(32).fill(5)).publicKey.toBase58();
const PRIZE = 1_000_000;
const FUND = PRIZE + Number(GIVEAWAY_PAYOUT_FEE_LAMPORTS);

function req(host: string, path: string, body?: unknown, cookie?: string, extra?: Record<string, string>): Request {
  return new Request(`https://${host}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      origin: `https://${host}`,
      ...(cookie ? { cookie } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function appReq(path: string, body?: unknown, cookie?: string): Request {
  return req("app.solportalwallet.com", path, body, cookie);
}

function parsedTransfer(args: { from: string; to: string; lamports: number; fee?: number }) {
  return {
    slot: 1,
    blockTime: Math.floor(NOW / 1000),
    meta: { err: null, fee: args.fee ?? Number(GIVEAWAY_PAYOUT_FEE_LAMPORTS), innerInstructions: [] },
    transaction: {
      signatures: ["5".repeat(88)],
      message: {
        accountKeys: [
          { pubkey: args.from, signer: true, writable: true },
          { pubkey: args.to, signer: false, writable: true },
        ],
        instructions: [
          {
            programId: "ComputeBudget111111111111111111111111111111",
            data: undefined,
            parsed: { type: "setComputeUnitLimit", info: { units: GIVEAWAY_PAYOUT_CU_LIMIT } },
          },
          {
            programId: "ComputeBudget111111111111111111111111111111",
            data: undefined,
            parsed: { type: "setComputeUnitPrice", info: { microLamports: Number(GIVEAWAY_PAYOUT_CU_PRICE_MICRO) } },
          },
          {
            programId: "11111111111111111111111111111111",
            parsed: { type: "transfer", info: { source: args.from, destination: args.to, lamports: args.lamports } },
          },
        ],
      },
    },
  };
}

type Captured = { raw: string | null; sends: number };

function localDeps(over: Partial<GiveawayMainnetDeps> & { captured?: Captured; spot?: number } = {}): GiveawayMainnetDeps {
  const captured = over.captured ?? { raw: null, sends: 0 };
  let n = 0;
  const rpc: NonNullable<GiveawayMainnetDeps["rpc"]> = {
    getTransaction: async (signature) => {
      if (!captured.raw) return null;
      const fields = readPayout(captured.raw);
      if (base58.encode(fields.signature) !== signature) return null;
      return parsedTransfer({ from: fields.from, to: fields.to, lamports: fields.lamports });
    },
    getBalance: async () => FUND,
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 999 }),
    sendRawTransaction: async (raw) => {
      captured.sends += 1;
      captured.raw = raw;
      return "broadcast-not-used";
    },
    signatureStatus: async () => ({ err: null, confirmationStatus: "finalized" }),
    getBlockHeight: async () => 500,
  };
  return {
    env: { ...ENV },
    now: NOW,
    store: new MemoryGiveawayStore(),
    verifier: async () => true,
    rateStore: { consume: async () => ({ ok: true }) } as never,
    rpc,
    priceCents: async () => 12_000n,
    randomBytes: (len: number) => {
      const out = new Uint8Array(len);
      const mark = 20 + (n++ % 200);
      out.fill(mark);
      return out;
    },
    randomWinningEntry: () => over.spot ?? 1,
    sleep: async () => {},
    ...over,
    rpc: over.rpc ?? rpc,
  };
}

function readPayout(rawBase64: string) {
  const tx = Transaction.from(Buffer.from(rawBase64, "base64"));
  assert.equal(tx.verifySignatures(), true);
  const signature = tx.signature;
  assert.ok(signature && signature.length === 64);
  const budgets = tx.instructions.filter((ix) => ix.programId.toBase58().startsWith("ComputeBudget"));
  const transfers = tx.instructions.filter((ix) => ix.programId.equals(SystemProgram.programId));
  assert.equal(transfers.length, 1);
  assert.equal(budgets.length, 2);
  const transfer = transfers[0]!;
  assert.equal(transfer.data.readUInt32LE(0), 2);
  return {
    feePayer: tx.feePayer?.toBase58() ?? "",
    from: transfer.keys[0]!.pubkey.toBase58(),
    to: transfer.keys[1]!.pubkey.toBase58(),
    lamports: Number(transfer.data.readBigUInt64LE(4)),
    limit: budgets.find((ix) => ix.data[0] === 2)?.data.readUInt32LE(1),
    micro: Number(budgets.find((ix) => ix.data[0] === 3)?.data.readBigUInt64LE(1)),
    signature,
  };
}

function cookie(byte: string, n = 0): string {
  return `sp_giveaway=${(byte + n.toString(36)).padEnd(43, "a").slice(0, 43)}`;
}

async function sealAndFund(d: GiveawayMainnetDeps, bodyExtra: Record<string, unknown> = {}) {
  const intentRes = await handleGiveawayIntent(
    appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001", winningEntry: 44, seed: MASTER, ...bodyExtra }),
    d,
  );
  const intent = (await intentRes.json()) as Record<string, unknown>;
  assert.equal(intentRes.status, 201, JSON.stringify(intent));
  const id = String(intent.id);
  const envelope = String(intent.envelope);
  const store = d.store as MemoryGiveawayStore;
  const record = await store.get(id);
  assert.ok(record);
  assert.equal(record.winningEntry, d.randomWinningEntry?.());
  assert.equal(intent.winningEntry, undefined);
  assert.equal(intent.seed, undefined);
  assert.equal(intent.commitment, dropTestCommitment(id, record.winningEntry, record.salt, String(intent.rulesHash)));
  assert.equal(intent.transferLamports, FUND);
  assert.equal(intent.feeLamports, 0);
  const funding = buildGiveawayFundingTx(
    { sender: SENDER, envelope, transferLamports: FUND },
    { units: GIVEAWAY_PAYOUT_CU_LIMIT, microLamports: Number(GIVEAWAY_PAYOUT_CU_PRICE_MICRO) },
    BLOCKHASH,
    999,
  );
  checkGiveawayFundingInstructions(funding.instructions, { sender: SENDER, envelope, transferLamports: FUND });
  assert.throws(() =>
    checkGiveawayFundingInstructions(
      [
        ...funding.instructions,
        SystemProgram.transfer({ fromPubkey: Keypair.generate().publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }),
      ],
      { sender: SENDER, envelope, transferLamports: FUND },
    ),
  );
  const previous = d.rpc!.getTransaction;
  d.rpc!.getTransaction = async () => parsedTransfer({ from: SENDER, to: envelope, lamports: FUND });
  const fundRes = await handleGiveawayFund(appReq(`/api/giveaway/${id}/fund`, { signature: "5".repeat(88) }), id, d);
  d.rpc!.getTransaction = previous;
  assert.equal(fundRes.status, 200, JSON.stringify(await fundRes.clone().json()));
  return { id, envelope, intent, record };
}

function claim(d: GiveawayMainnetDeps, id: string, cookieHeader: string, token: string, address: string, key = "claim-key-000001") {
  return handleGiveawayEntry(
    appReq(`/api/giveaway/${id}/entry`, { action: "claim", idempotencyKey: key, turnstileToken: "t", claimToken: token, address }, cookieHeader),
    id,
    d,
  );
}

describe("giveaway payout proof (local only)", () => {
  it("seals, opens on the exact funding bytes, crowns entry 1, and signs one full-prize payout", async () => {
    const captured: Captured = { raw: null, sends: 0 };
    const d = localDeps({ captured, spot: 1 });
    const { id, envelope, intent } = await sealAndFund(d);
    const before = await handleGiveawayCounter(appReq(`/api/giveaway/${id}/counter`), id, d);
    const hidden = JSON.stringify(await before.json());
    assert.equal(hidden.includes("\"reveal\":null") || hidden.includes("\"reveal\": null"), true);
    assert.doesNotMatch(hidden, /envelopeCipher|ipSalt|GIVEAWAY_CUSTODY_MASTER_KEY/);
    const record = await (d.store as MemoryGiveawayStore).get(id);
    assert.ok(record);
    assert.equal(hidden.includes(record.salt), false);
    const opened = revealGiveawaySecret(id, JSON.parse(record.envelopeCipher) as GiveawayEnvelope, "opened", ENV);
    assert.equal(typeof opened, "string");
    assert.equal(hidden.includes(String(opened)), false);
    assert.equal(JSON.stringify(intent).includes(String(opened)), false);

    const win = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "winner-key-00001", turnstileToken: "t", follow: true }, cookie("w")),
      id,
      d,
    );
    const winBody = (await win.json()) as Record<string, unknown>;
    assert.equal(win.status, 200, JSON.stringify(winBody));
    assert.equal(winBody.outcome, "winner");
    assert.equal(winBody.ordinal, 1);
    const token = String(winBody.claimToken);
    assert.equal(JSON.stringify(winBody).includes(String(opened)), false);

    const late = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "late-key-00000001", turnstileToken: "t" }, cookie("z")),
      id,
      d,
    );
    assert.equal(((await late.json()) as { outcome: string }).outcome, "closed-opened");

    const wrong = await claim(d, id, cookie("x"), token, WINNER);
    assert.equal(wrong.status, 403);
    const wrongToken = await claim(d, id, cookie("w"), "not-the-winner-token-not-the-token", WINNER);
    assert.equal(wrongToken.status, 403);
    const badAddr = await claim(d, id, cookie("w"), token, "not-an-address");
    assert.equal(badAddr.status, 400);
    const envelopeAddr = await claim(d, id, cookie("w"), token, envelope);
    assert.equal(envelopeAddr.status, 400);
    assert.equal(captured.sends, 0);

    const paid = await claim(d, id, cookie("w"), token, WINNER);
    const paidBody = (await paid.json()) as Record<string, unknown>;
    assert.equal(paid.status, 200, JSON.stringify(paidBody));
    assert.equal(paidBody.outcome, "claimed");
    assert.equal(captured.sends, 1);
    assert.ok(captured.raw);
    const fields = readPayout(captured.raw);
    assert.equal(fields.feePayer, envelope);
    assert.equal(fields.from, envelope);
    assert.equal(fields.to, WINNER);
    assert.equal(fields.lamports, PRIZE);
    assert.equal(fields.limit, GIVEAWAY_PAYOUT_CU_LIMIT);
    assert.equal(fields.micro, Number(GIVEAWAY_PAYOUT_CU_PRICE_MICRO));
    assert.equal(base58.encode(fields.signature), paidBody.payoutSig);
    const verified = verifyGiveawayPayoutTx(parsedTransfer({ from: envelope, to: WINNER, lamports: PRIZE }), {
      envelope,
      destination: WINNER,
      lamports: PRIZE,
    });
    assert.equal(verified, true);
    assert.equal(
      verifyGiveawayPayoutTx(parsedTransfer({ from: envelope, to: OTHER, lamports: PRIZE }), {
        envelope,
        destination: WINNER,
        lamports: PRIZE,
      }),
      false,
    );

    const replay = await claim(d, id, cookie("w"), token, WINNER);
    assert.equal(((await replay.json()) as { outcome: string }).outcome, "already-claimed");
    const otherAddr = await claim(d, id, cookie("w"), token, OTHER, "claim-key-000002");
    assert.equal(((await otherAddr.json()) as { outcome: string }).outcome, "already-claimed");
    assert.equal(captured.sends, 1);

    const counter = await handleGiveawayCounter(appReq(`/api/giveaway/${id}/counter`), id, d);
    const snap = ((await counter.json()) as { snapshot: Record<string, unknown> }).snapshot;
    assert.equal(snap.state, "claimed");
    assert.equal(snap.held, false);
    assert.equal(snap.payoutSig, paidBody.payoutSig);
    assert.equal((snap.reveal as { winningEntry: number }).winningEntry, 1);
    const audit = (d.store as MemoryGiveawayStore).auditLog.join("\n");
    assert.equal(audit.includes(String(opened)), false);
    assert.equal(audit.includes(MASTER), false);
    assert.match(audit, /claimed\|/);
  });

  it("a broadcast loss stays paying until the signed body verifies, and a mismatched body does not claim", async () => {
    const captured: Captured = { raw: null, sends: 0 };
    let status: { err: null; confirmationStatus: string | null } | null = null;
    let tx: unknown = null;
    const d = localDeps({
      captured,
      spot: 1,
      rpc: {
        getTransaction: async () => tx,
        getBalance: async () => FUND,
        getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 999 }),
        sendRawTransaction: async (raw) => {
          captured.sends += 1;
          captured.raw = raw;
          throw new Error("lost response");
        },
        signatureStatus: async () => status,
        getBlockHeight: async () => 500,
      },
    });
    const { id, envelope } = await sealAndFund(d);
    const win = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "winner-key-00001", turnstileToken: "t" }, cookie("w")),
      id,
      d,
    );
    const token = String(((await win.json()) as { claimToken: string }).claimToken);
    const first = await claim(d, id, cookie("w"), token, WINNER);
    assert.equal(first.status, 202);
    assert.equal(((await first.json()) as { outcome: string }).outcome, "paying");
    assert.equal(captured.sends, 1);
    assert.ok(captured.raw);
    const fields = readPayout(captured.raw);
    status = { err: null, confirmationStatus: "finalized" };
    tx = parsedTransfer({ from: envelope, to: OTHER, lamports: PRIZE });
    const mismatched = await claim(d, id, cookie("w"), token, WINNER);
    assert.equal(((await mismatched.json()) as { outcome: string }).outcome, "held");
    assert.equal(captured.sends, 1);
    const mid = await (d.store as MemoryGiveawayStore).get(id);
    assert.equal(mid?.state, "revealed");
    tx = parsedTransfer({ from: fields.from, to: fields.to, lamports: fields.lamports });
    const resumed = await claim(d, id, cookie("w"), token, WINNER);
    const resumedBody = (await resumed.json()) as { outcome: string; payoutSig: string };
    assert.equal(resumed.status, 200, JSON.stringify(resumedBody));
    assert.equal(resumedBody.outcome, "claimed");
    assert.equal(resumedBody.payoutSig, base58.encode(fields.signature));
    assert.equal(captured.sends, 1);
  });

  it("an unopened expiry and a missed 48h claim stay held-pending with no payout", async () => {
    const captured: Captured = { raw: null, sends: 0 };
    const d = localDeps({ captured, spot: 44 });
    const { id } = await sealAndFund(d);
    const expiredAt = NOW + GIVEAWAY_ENTRY_WINDOW_MS;
    const expired = { ...d, now: expiredAt };
    const counter = await handleGiveawayCounter(appReq(`/api/giveaway/${id}/counter`), id, expired);
    const snap = ((await counter.json()) as { snapshot: Record<string, unknown> }).snapshot;
    assert.equal(snap.state, "expired-unopened");
    assert.equal(snap.held, true);
    assert.equal(snap.payoutSig, null);
    assert.equal((snap.reveal as { winningEntry: number }).winningEntry, 44);
    const entry = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "expired-key-00001", turnstileToken: "t" }, cookie("a")),
      id,
      expired,
    );
    assert.equal(((await entry.json()) as { outcome: string }).outcome, "closed-expired");
    assert.equal(captured.sends, 0);
    assert.equal((await (d.store as MemoryGiveawayStore).reservedIds()).includes(id), true);

    const live = localDeps({ captured, spot: 1 });
    const opened = await sealAndFund(live);
    const win = await handleGiveawayEntry(
      appReq(`/api/giveaway/${opened.id}/entry`, { action: "enter", idempotencyKey: "winner-key-00001", turnstileToken: "t" }, cookie("w")),
      opened.id,
      live,
    );
    const token = String(((await win.json()) as { claimToken: string }).claimToken);
    const deadline = NOW + GIVEAWAY_CLAIM_WINDOW_MS;
    assert.equal(deadline - NOW, 48 * 60 * 60_000);
    const missed = { ...live, now: deadline };
    const closed = await claim(missed, opened.id, cookie("w"), token, WINNER);
    assert.equal(closed.status, 409);
    assert.equal(((await closed.json()) as { outcome: string }).outcome, "closed");
    const held = await handleGiveawayCounter(appReq(`/api/giveaway/${opened.id}/counter`), opened.id, missed);
    const heldSnap = ((await held.json()) as { snapshot: Record<string, unknown> }).snapshot;
    assert.equal(heldSnap.state, "unclaimed");
    assert.equal(heldSnap.held, true);
    assert.equal(heldSnap.payoutSig, null);
    assert.equal((heldSnap.reveal as { winningEntry: number }).winningEntry, 1);
    assert.equal(captured.sends, 0);
    assert.equal(decideGiveawayTakeBack(0), true);
    assert.equal(decideGiveawayTakeBack(1), false);
    const cancel = await handleGiveawayEntry(
      appReq(`/api/giveaway/${opened.id}/entry`, { action: "cancel", idempotencyKey: "cancel-key-000001" }, cookie("w")),
      opened.id,
      live,
    );
    assert.equal(cancel.status, 400);
  });

  it("entry spam, a forged spot, and a leaked-key scan fail closed", async () => {
    const d = localDeps({ spot: 30 });
    const { id } = await sealAndFund(d, { follow: false, salt: "client-salt", envelopeCipher: "nope" });
    const store = d.store as MemoryGiveawayStore;
    let counted = 0;
    for (let i = 0; i < GIVEAWAY_IP_ATTEMPT_LIMIT + 2; i++) {
      const res = await handleGiveawayEntry(
        appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: `spam-key-${i.toString(36).padStart(8, "0")}`, turnstileToken: "t", winningEntry: 1 }, cookie("s", i)),
        id,
        d,
      );
      const body = (await res.json()) as { outcome: string };
      if (body.outcome === "counted") counted += 1;
      if (i >= GIVEAWAY_IP_ATTEMPT_LIMIT) assert.equal(body.outcome, "rate-limited-ip");
    }
    assert.equal(counted, GIVEAWAY_IP_COUNTED_LIMIT);
    const after = await store.get(id);
    assert.equal(after?.count, GIVEAWAY_IP_COUNTED_LIMIT);
    assert.equal(after?.winningEntry, 30);
    assert.equal(after?.state, "open");
    const replay = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "spam-key-00000000", turnstileToken: "t" }, cookie("s", 0)),
      id,
      d,
    );
    assert.equal(((await replay.json()) as { replay: boolean }).replay, true);
    assert.equal((await store.get(id))?.count, GIVEAWAY_IP_COUNTED_LIMIT);

    const surfaces = [JSON.stringify(await store.get(id)), store.auditLog.join("\n")];
    for (const surface of surfaces) {
      assert.equal(surface.includes(MASTER), false);
    }
    assert.equal(sealGiveawaySecret("drop", "seed", { ...ENV, GIVEAWAY_CUSTODY_ENABLED: "0" }), null);
    const cipher = JSON.parse(String(after?.envelopeCipher)) as GiveawayEnvelope;
    cipher.tag = cipher.tag.slice(0, -1) + (cipher.tag.endsWith("A") ? "B" : "A");
    assert.equal(revealGiveawaySecret(id, cipher, "opened", ENV), null);
    assert.equal(revealGiveawaySecret(id, JSON.parse(String((await store.get(id))?.envelopeCipher)) as GiveawayEnvelope, "open", ENV), null);
    const short = { ...ENV, GIVEAWAY_CUSTODY_MASTER_KEY: "aa" };
    assert.equal(giveawayMainnetConfig(short, "app.solportalwallet.com"), null);
    assert.equal(revealGiveawaySecret(id, JSON.parse(String(after?.envelopeCipher)) as GiveawayEnvelope, "opened", short), null);
  });

  it("parallel claims send one transaction", async () => {
    const captured: Captured = { raw: null, sends: 0 };
    const d = localDeps({ captured, spot: 1 });
    const { id } = await sealAndFund(d);
    const win = await handleGiveawayEntry(
      appReq(`/api/giveaway/${id}/entry`, { action: "enter", idempotencyKey: "winner-key-00001", turnstileToken: "t" }, cookie("w")),
      id,
      d,
    );
    const token = String(((await win.json()) as { claimToken: string }).claimToken);
    const [a, b] = await Promise.all([
      claim(d, id, cookie("w"), token, WINNER, "claim-key-00000a"),
      claim(d, id, cookie("w"), token, WINNER, "claim-key-00000b"),
    ]);
    assert.equal(captured.sends, 1);
    const bodies = [await a.json(), await b.json()] as Array<{ outcome: string }>;
    assert.ok(bodies.some((body) => body.outcome === "claimed" || body.outcome === "paying" || body.outcome === "already-claimed"));
    const follow = await claim(d, id, cookie("w"), token, WINNER);
    const followBody = (await follow.json()) as { outcome: string };
    assert.ok(followBody.outcome === "claimed" || followBody.outcome === "already-claimed");
    const snap = ((await (await handleGiveawayCounter(appReq(`/api/giveaway/${id}/counter`), id, d)).json()) as { snapshot: { state: string; payoutSig: string | null } }).snapshot;
    assert.equal(snap.state, "claimed");
    assert.ok(snap.payoutSig);
    assert.equal(captured.sends, 1);
  });

  it("keeps the published caps, and the root host cannot open a drop", async () => {
    assert.equal(GIVEAWAY_MIN_PRIZE_LAMPORTS, 1_000_000n);
    assert.equal(GIVEAWAY_MAX_PRIZE_LAMPORTS, 100_000_000n);
    assert.equal(GIVEAWAY_MAX_PRIZE_USD_CENTS, 2_500n);
    assert.equal(GIVEAWAY_AGGREGATE_CAP_LAMPORTS, 500_000_000n);
    assert.equal(GIVEAWAY_MAINNET_CONCURRENT, 2);
    const d = localDeps({ priceCents: async () => 30_000n });
    const tiny = await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.0009" }), d);
    assert.equal(((await tiny.json()) as { error: string }).error, "invalid-prize");
    const big = await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.11" }), d);
    assert.equal(((await big.json()) as { error: string }).error, "invalid-prize");
    assert.equal(decideGiveawaySeal({ prizeLamports: 999_999n, solUsdCents: 12_000n, aggregateLiveLamports: 0n, concurrentDrops: 0 }).ok, false);
    assert.equal(decideGiveawaySeal({ prizeLamports: 100_000_001n, solUsdCents: 12_000n, aggregateLiveLamports: 0n, concurrentDrops: 0 }).ok, false);
    const usd = await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.09" }), d);
    assert.equal(((await usd.json()) as { error: string }).error, "above-max-usd");
    const store = new MemoryGiveawayStore();
    assert.equal(await store.reserve("a", 400_000_000), "reserved");
    assert.equal(await store.reserve("b", 200_000_000), "aggregate-cap");
    assert.equal(await store.reserve("b", 100_000_000), "reserved");
    assert.equal(await store.reserve("c", 1), "too-many-drops");
    assert.equal(
      decideGiveawaySeal({ prizeLamports: 100_000_000n, solUsdCents: 12_000n, aggregateLiveLamports: 400_000_001n, concurrentDrops: 0 }).ok,
      false,
    );
    const live = localDeps();
    assert.equal((await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.1" }), live)).status, 201);
    assert.equal((await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.1" }), live)).status, 201);
    const third = await handleGiveawayIntent(appReq("/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), live);
    assert.equal(((await third.json()) as { error: string }).error, "too-many-drops");

    assert.equal(giveawayMainnetConfig(ENV, "solportalwallet.com"), null);
    assert.equal(giveawayMainnetConfig(ENV, "www.solportalwallet.com"), null);
    assert.ok(giveawayMainnetConfig(ENV, "app.solportalwallet.com"));
    assert.ok(giveawayMainnetConfig(ENV, "giveaway.solportalwallet.com"));
    for (const host of ["solportalwallet.com", "www.solportalwallet.com"]) {
      assert.equal((await handleGiveawayIntent(req(host, "/api/giveaway/intent", { sender: SENDER, prizeSol: "0.001" }), live)).status, 404);
      assert.equal((await handleGiveawayFund(req(host, "/api/giveaway/irrelevant/fund", { signature: "5".repeat(88) }), "a".repeat(32), live)).status, 404);
      assert.equal((await handleGiveawayCounter(req(host, "/api/giveaway/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/counter"), "a".repeat(32), live)).status, 404);
      assert.equal((await handleGiveawayEntry(req(host, "/api/giveaway/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/entry", { action: "enter", idempotencyKey: "root-key-00000001" }), "a".repeat(32), live)).status, 404);
    }
    const rootStatus = await handleGiveawayStatus(req("solportalwallet.com", "/api/giveaway/status"), live);
    assert.equal(rootStatus.status, 200);
    assert.deepEqual(await rootStatus.json(), { enabled: false, paused: false, siteKey: null });
    const appStatus = await handleGiveawayStatus(appReq("/api/giveaway/status"), live);
    assert.equal(appStatus.status, 200);
    assert.equal(((await appStatus.json()) as { enabled: boolean }).enabled, true);
  });
});
