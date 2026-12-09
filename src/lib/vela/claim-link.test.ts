// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  CLAIM_CAP_LAMPORTS,
  CLAIM_DEVNET_ONLY_MESSAGE,
  X_DM_TEXT,
  assertClaimNetworkAllowed,
  claimNetworkAllowed,
  sendInXDmUrl,
  SWEEP_FEE_LAMPORTS,
  SWEEP_FEE_RESERVE_LAMPORTS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  USDC_MINTS,
  buildClaimUrl,
  buildFundTx,
  buildSweepTx,
  checkClaimAmount,
  checkFundInstructions,
  checkSweepTx,
  claimKeypair,
  claimSummary,
  cleanHandle,
  decodeClaimFragment,
  encodeClaimFragment,
  fundPlan,
  newClaimSeed,
  parseAmountRaw,
  shareOnXUrl,
  sweepSolLamports,
  type SweepPlan,
} from "./claim-link.ts";
import { prepareSweep, readClaimHoldings } from "./claim-client.ts";
import { scrubSecrets, stripUrlFragment, takeClaimFragment, CLAIM_FRAGMENT_GUARD_JS } from "./claim-scrub.ts";
import { clientErrorLine } from "../../routes/api/client-error.ts";
import { addClaimLink, readClaimLinks, markTakenBack, type ClaimLinkRecord } from "./claim-store.ts";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "./spl-lite.ts";

const SENDER = Keypair.generate().publicKey.toBase58();
const RECEIVER = Keypair.generate().publicKey.toBase58();
const BH = "11111111111111111111111111111111";

// Most tests below exercise the mainnet path as it behaves with VITE_CLAIM_LINKS_MAINNET=true.
// The "devnet-only" tests turn it off (and check the default is off).
beforeEach(() => {
  process.env.VITE_CLAIM_LINKS_MAINNET = "true";
  delete process.env.VITE_REFERRAL_LINKS;
});
afterEach(() => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  delete process.env.VITE_REFERRAL_LINKS;
});

/* ---------------- link format ---------------- */

test("claim fragment round-trips for both networks", () => {
  for (const network of ["mainnet", "devnet"] as const) {
    const seed = newClaimSeed();
    const frag = encodeClaimFragment({ network, seed });
    assert.match(frag, /^c1[md][1-9A-HJ-NP-Za-km-z]{32,44}$/);
    const back = decodeClaimFragment(`#${frag}`);
    assert.ok(back);
    assert.equal(back.network, network);
    assert.deepEqual(Array.from(back.seed), Array.from(seed));
    assert.equal(claimKeypair(back.seed).publicKey.toBase58(), claimKeypair(seed).publicKey.toBase58());
  }
});

test("malformed fragments decode to null", () => {
  for (const bad of [null, "", "#", "c1x123", "c2m" + "1".repeat(40), "c1m0OIl" + "1".repeat(30), "c1m" + "z".repeat(60), "ref=abc"]) {
    assert.equal(decodeClaimFragment(bad as string), null, String(bad));
  }
});

test("claim URL keeps the secret in the fragment, ref (public) in the query", () => {
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed() });
  const url = new URL(buildClaimUrl(frag, "sp-abcdefghij", undefined, true));
  assert.equal(url.origin + url.pathname, "https://app.solportalwallet.com/claim");
  assert.equal(url.searchParams.get("ref"), "sp-abcdefghij");
  assert.equal(url.hash, `#${frag}`);
  assert.ok(!url.search.includes(frag.slice(3)));
  // A non-wallet ref is dropped.
  assert.equal(new URL(buildClaimUrl(frag, "evil<script>", undefined, true)).search, "");
});

test("referral flag off (default): claim links carry no ref", () => {
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed() });
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij")).search, "");
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij", undefined, false)).search, "");
  process.env.VITE_REFERRAL_LINKS = "true";
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij")).searchParams.get("ref"), "sp-abcdefghij");
});

test("Send in X DM: compose URL with neutral text and the link, nothing else", () => {
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed() });
  const link = buildClaimUrl(frag);
  const dm = new URL(sendInXDmUrl(link));
  assert.equal(dm.origin + dm.pathname, "https://x.com/messages/compose");
  assert.deepEqual([...dm.searchParams.keys()], ["text"]);
  assert.equal(dm.searchParams.get("text"), `${X_DM_TEXT} ${link}`);
  assert.equal(X_DM_TEXT, "I sent you crypto with SolPortal. Open this link to claim it:");
  assert.ok(!/free|earn|only|first|guarantee/i.test(X_DM_TEXT));
  // The secret is only ever inside the link part of the message.
  assert.equal(dm.searchParams.get("text")!.split(frag).length, 2);
});

/* ---------------- devnet-only (VITE_CLAIM_LINKS_MAINNET off) ---------------- */

test("mainnet flag is off by default and devnet stays allowed", () => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  assert.equal(claimNetworkAllowed("mainnet"), false);
  assert.equal(claimNetworkAllowed("devnet"), true);
  assert.throws(() => assertClaimNetworkAllowed("mainnet"), new RegExp(CLAIM_DEVNET_ONLY_MESSAGE));
  assert.doesNotThrow(() => assertClaimNetworkAllowed("devnet"));
  process.env.VITE_CLAIM_LINKS_MAINNET = "false";
  assert.equal(claimNetworkAllowed("mainnet"), false);
  assert.equal(CLAIM_DEVNET_ONLY_MESSAGE, "Claim links are devnet-only for now.");
});

test("mainnet off: creating a mainnet claim link is blocked at every step", () => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  const seed = newClaimSeed();
  const claim = claimKeypair(seed).publicKey.toBase58();
  const amountRaw = parseAmountRaw("0.1", 9)!;
  const limit = checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw, solPriceUsd: 200 });
  assert.deepEqual(limit, { ok: false, reason: CLAIM_DEVNET_ONLY_MESSAGE });
  assert.throws(() => encodeClaimFragment({ network: "mainnet", seed }), /devnet-only/);
  assert.throws(() => fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress: claim, amountRaw }), /devnet-only/);
  // A plan/tx built while the flag was on is still refused by the builder and the pre-sign guard.
  const plan = fundPlan({ network: "mainnet", token: "USDC", from: SENDER, claimAddress: claim, amountRaw: 5_000_000n }, true);
  const tx = buildFundTx(plan, null, BH, 100, true);
  assert.throws(() => buildFundTx(plan, null, BH, 100), /devnet-only/);
  assert.throws(() => checkFundInstructions(tx.instructions, plan, 200), /devnet-only for now\. Nothing was sent/);
  // Devnet still works.
  const dPlan = fundPlan({ network: "devnet", token: "SOL", from: SENDER, claimAddress: claim, amountRaw });
  assert.doesNotThrow(() => checkFundInstructions(buildFundTx(dPlan, null, BH, 100).instructions, dPlan, null));
  assert.equal(checkClaimAmount({ network: "devnet", token: "SOL", amountRaw, solPriceUsd: null }).ok, true);
  assert.match(encodeClaimFragment({ network: "devnet", seed }), /^c1d/);
});

test("mainnet off: claiming a c1m link is refused before any RPC call", async () => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  const seed = newClaimSeed();
  const frag = encodeClaimFragment({ network: "mainnet", seed }, true);
  assert.match(frag, /^c1m/);
  const secret = decodeClaimFragment(frag);
  assert.equal(secret?.network, "mainnet");
  assert.equal(claimNetworkAllowed(secret!.network), false);
  const seen: string[] = [];
  const conn = recordingRpc(seen);
  await assert.rejects(prepareSweep(conn, "mainnet", seed, RECEIVER), /devnet-only/);
  await assert.rejects(readClaimHoldings(conn, "mainnet", claimKeypair(seed).publicKey.toBase58()), /devnet-only/);
  assert.equal(seen.length, 0, "no request may reach a mainnet RPC");
  const p = sweepPlan();
  assert.throws(() => buildSweepTx(p, BH, 1), /devnet-only/);
  assert.throws(() => checkSweepTx(buildSweepTx(p, BH, 1, true), p), /devnet-only for now\. Nothing was sent/);
  // Devnet claims still go through.
  const prepared = await prepareSweep(conn, "devnet", seed, RECEIVER);
  assert.equal(prepared.sim.ok, true);
});

test("Share on X text is neutral and the secret appears only inside the link", () => {
  const frag = encodeClaimFragment({ network: "mainnet", seed: newClaimSeed() });
  const link = buildClaimUrl(frag);
  const intent = new URL(shareOnXUrl(link, "@friend_1"));
  assert.equal(intent.hostname, "x.com");
  const text = intent.searchParams.get("text") ?? "";
  assert.ok(!text.includes(frag));
  assert.ok(text.startsWith("@friend_1 "));
  assert.ok(!/free|earn|only|first/i.test(text));
  assert.equal(intent.searchParams.get("url"), link);
  assert.equal(cleanHandle("not a handle!"), null);
});

/* ---------------- limits ---------------- */

test("mainnet caps a link at 0.5 SOL of value, devnet does not", () => {
  const big = parseAmountRaw("0.5", 9);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw: big, solPriceUsd: 200 }).ok, false); // + fee reserve tips it over
  assert.equal(checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw: parseAmountRaw("0.4", 9), solPriceUsd: null }).ok, true);
  assert.equal(checkClaimAmount({ network: "devnet", token: "SOL", amountRaw: parseAmountRaw("5", 9), solPriceUsd: null }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: parseAmountRaw("90", 6), solPriceUsd: 200 }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: parseAmountRaw("101", 6), solPriceUsd: 200 }).ok, false);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: parseAmountRaw("1", 6), solPriceUsd: null }).ok, false);
  // Too small to open a rent-exempt account.
  assert.equal(checkClaimAmount({ network: "devnet", token: "SOL", amountRaw: parseAmountRaw("0.0001", 9), solPriceUsd: null }).ok, false);
});

/* ---------------- funding guard ---------------- */

test("funding tx passes its own guard (SOL and USDC)", () => {
  for (const token of ["SOL", "USDC"] as const) {
    const claim = claimKeypair(newClaimSeed()).publicKey.toBase58();
    const plan = fundPlan({ network: "mainnet", token, from: SENDER, claimAddress: claim, amountRaw: parseAmountRaw(token === "SOL" ? "0.1" : "5", token === "SOL" ? 9 : 6)! });
    const tx = buildFundTx(plan, { units: 60_000, microLamports: 10_000 }, BH, 100);
    assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200));
  }
});

test("funding guard rejects extra instructions, wrong destination, changed amount, over cap", () => {
  const claim = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const plan = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress: claim, amountRaw: parseAmountRaw("0.1", 9)! });
  const tx = buildFundTx(plan, null, BH, 100);
  const extra = SystemProgram.transfer({ fromPubkey: new PublicKey(SENDER), toPubkey: new PublicKey(RECEIVER), lamports: 1 });
  assert.throws(() => checkFundInstructions([...tx.instructions, extra], plan, 200), /Unexpected instructions/);
  const wrongTo = buildFundTx({ ...plan, claimAddress: RECEIVER }, null, BH, 100);
  assert.throws(() => checkFundInstructions(wrongTo.instructions, plan, 200), /doesn't go to this claim link/);
  const changed = buildFundTx({ ...plan, lamports: plan.lamports + 1 }, null, BH, 100);
  assert.throws(() => checkFundInstructions(changed.instructions, plan, 200), /changed since review/);
  const over = fundPlan({ ...plan, amountRaw: BigInt(CLAIM_CAP_LAMPORTS) });
  assert.throws(() => checkFundInstructions(buildFundTx(over, null, BH, 100).instructions, over, 200), /beta limit/);
  const drain = new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [], data: Buffer.from([12]) });
  assert.throws(() => checkFundInstructions([tx.instructions[0]!, drain], plan, 200));
});

/* ---------------- sweep ---------------- */

function sweepPlan(over: Partial<SweepPlan> = {}): SweepPlan {
  return {
    network: "mainnet",
    claimAddress: claimKeypair(newClaimSeed()).publicKey.toBase58(),
    to: RECEIVER,
    holdings: { lamports: 100_000_000 + SWEEP_FEE_RESERVE_LAMPORTS, usdcRaw: 0n, usdcAccount: false },
    receiverUsdcAccount: false,
    ...over,
  };
}

test("SOL sweep empties the one-time account to exactly 0", () => {
  const p = sweepPlan();
  const tx = buildSweepTx(p, BH, 1);
  const transfer = tx.instructions.at(-1)!;
  assert.ok(transfer.programId.equals(SystemProgram.programId));
  assert.equal(Number(transfer.data.readBigUInt64LE(4)), p.holdings.lamports - SWEEP_FEE_LAMPORTS);
  assert.equal(sweepSolLamports(p) + SWEEP_FEE_LAMPORTS, p.holdings.lamports);
  assert.equal(tx.feePayer?.toBase58(), p.claimAddress);
  assert.doesNotThrow(() => checkSweepTx(tx, p));
  assert.deepEqual(claimSummary(p.holdings), { token: "SOL", amount: "0.100002" });
});

test("USDC sweep creates the receiver account when needed, transfers all, closes ours to the receiver", () => {
  const holdings = { lamports: TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS, usdcRaw: 5_000_000n, usdcAccount: true };
  const p = sweepPlan({ holdings });
  const tx = buildSweepTx(p, BH, 1);
  const mint = new PublicKey(USDC_MINTS.mainnet);
  const ours = getAssociatedTokenAddressSync(mint, new PublicKey(p.claimAddress));
  const theirs = getAssociatedTokenAddressSync(mint, new PublicKey(RECEIVER), true);
  const kinds = tx.instructions.map((ix) => `${ix.programId.toBase58().slice(0, 6)}:${ix.data[0]}`);
  assert.deepEqual(kinds.slice(2), ["AToken:1", "Tokenk:12", "Tokenk:9", "111111:2"]);
  const xfer = tx.instructions[3]!;
  assert.ok(xfer.keys[0]!.pubkey.equals(ours) && xfer.keys[2]!.pubkey.equals(theirs));
  assert.equal(xfer.data.readBigUInt64LE(1), 5_000_000n);
  assert.ok(tx.instructions[4]!.keys[1]!.pubkey.equals(new PublicKey(RECEIVER)));
  // Rent for the receiver's account came out of the one-time account's SOL.
  assert.equal(sweepSolLamports(p), holdings.lamports - SWEEP_FEE_LAMPORTS - TOKEN_ACCOUNT_RENT_LAMPORTS);
  // Receiver already has a USDC account: everything left goes to them.
  assert.equal(sweepSolLamports({ ...p, receiverUsdcAccount: true }), holdings.lamports - SWEEP_FEE_LAMPORTS);
  assert.deepEqual(claimSummary(holdings), { token: "USDC", amount: "5" });
});

test("sweep guard refuses a foreign destination and over-cap SOL on mainnet", () => {
  const p = sweepPlan();
  const tx = buildSweepTx(p, BH, 1);
  assert.throws(() => checkSweepTx(tx, { ...p, to: SENDER }), /Unexpected destination/);
  const big = sweepPlan({ holdings: { lamports: CLAIM_CAP_LAMPORTS + 1_000_000, usdcRaw: 0n, usdcAccount: false } });
  assert.throws(() => checkSweepTx(buildSweepTx(big, BH, 1), big), /beta limit/);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx({ ...big, network: "devnet" }, BH, 1), { ...big, network: "devnet" }));
  assert.throws(() => buildSweepTx({ ...p, to: p.claimAddress }, BH, 1), /different address/);
});

/* ---------------- the secret never leaves the browser ---------------- */

/** A fake JSON-RPC server behind a recording fetch. */
function recordingRpc(seenOut: string[]) {
  const fake: typeof fetch = async (input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    seenOut.push(String(input), body, JSON.stringify(init?.headers ?? {}));
    const reqs = JSON.parse(body) as { id: number | string; method: string } | Array<{ id: number | string; method: string }>;
    const answer = (r: { id: number | string; method: string }) => {
      const ctx = { slot: 1 };
      switch (r.method) {
        case "getMultipleAccounts":
          return { jsonrpc: "2.0", id: r.id, result: { context: ctx, value: [{ lamports: 50_000_000, owner: SystemProgram.programId.toBase58(), data: ["", "base64"], executable: false, rentEpoch: 0, space: 0 }, null] } };
        case "getMinimumBalanceForRentExemption":
          return { jsonrpc: "2.0", id: r.id, result: TOKEN_ACCOUNT_RENT_LAMPORTS };
        case "getLatestBlockhash":
          return { jsonrpc: "2.0", id: r.id, result: { context: ctx, value: { blockhash: BH, lastValidBlockHeight: 10 } } };
        case "simulateTransaction":
          return { jsonrpc: "2.0", id: r.id, result: { context: ctx, value: { err: null, logs: [], unitsConsumed: 1000, accounts: null, returnData: null } } };
        default:
          return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "nope" } };
      }
    };
    const out = Array.isArray(reqs) ? reqs.map(answer) : answer(reqs);
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  };
  return new Connection("http://localhost/api/rpc", { fetch: fake, commitment: "confirmed", disableRetryOnRateLimit: true });
}

test("no secret reaches fetch: holdings read and sweep send only public data", async () => {
  const seed = newClaimSeed();
  const frag = encodeClaimFragment({ network: "mainnet", seed });
  const kp = claimKeypair(seed);
  const seen: string[] = [];
  const conn = recordingRpc(seen);
  const h = await readClaimHoldings(conn, "mainnet", kp.publicKey.toBase58());
  assert.equal(h.lamports, 50_000_000);
  const prepared = await prepareSweep(conn, "mainnet", seed, RECEIVER);
  assert.equal(prepared.sim.ok, true);
  const tx = Transaction.from(prepared.raw);
  assert.ok(tx.verifySignatures());
  const forbidden = [frag, frag.slice(3), Buffer.from(seed).toString("hex"), Buffer.from(seed).toString("base64"), Buffer.from(kp.secretKey).toString("base64"), JSON.stringify(Array.from(seed))];
  const wire = seen.join("\n");
  assert.ok(seen.length > 0);
  for (const f of forbidden) assert.ok(!wire.includes(f), "secret material leaked into a request");
  // Even the signed bytes carry no seed.
  const rawB64 = Buffer.from(prepared.raw).toString("base64");
  assert.ok(!Buffer.from(prepared.raw).includes(Buffer.from(seed)));
  assert.ok(rawB64.length > 0);
});

test("error logging: client-error scrubs fragments and bare claim payloads from every field", () => {
  const frag = encodeClaimFragment({ network: "mainnet", seed: newClaimSeed() });
  const line = clientErrorLine(
    {
      message: `TypeError at https://app.solportalwallet.com/claim?ref=sp-abcdefghij#${frag}`,
      stack: `Error: bad ${frag}\n at x (https://app.solportalwallet.com/claim#${frag}:1:2)`,
      url: `/claim#${frag}`,
    },
    "UA",
  );
  assert.ok(!line.includes(frag));
  assert.ok(!line.includes(frag.slice(3)));
  assert.match(line, /\[redacted\]/);
  assert.equal(scrubSecrets("plain message"), "plain message");
  assert.equal(stripUrlFragment(`https://a.b/claim?x=1#${frag}`), "https://a.b/claim?x=1");
});

test("analytics: the head guard lifts the fragment out of the URL and strips fragments from analytics events", () => {
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed() });
  const calls: unknown[][] = [];
  let url = `/claim?ref=sp-abcdefghij#${frag}`;
  const w: Record<string, unknown> = {
    location: {
      get pathname() {
        return "/claim";
      },
      get search() {
        return "?ref=sp-abcdefghij";
      },
      get hash() {
        return url.includes("#") ? url.slice(url.indexOf("#")) : "";
      },
    },
    history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => (url = u) },
    va: (...args: unknown[]) => calls.push(args),
  };
  new Function("window", "history", CLAIM_FRAGMENT_GUARD_JS)(w, w.history);
  assert.equal(url, "/claim?ref=sp-abcdefghij");
  const before = calls.find((c) => c[0] === "beforeSend")?.[1] as (e: { url: string }) => { url: string };
  assert.ok(before);
  assert.equal(before({ url: `https://app.solportalwallet.com/claim#${frag}` }).url, "https://app.solportalwallet.com/claim");
  // The page takes it once, then it's gone.
  const taken = takeClaimFragment(w as Parameters<typeof takeClaimFragment>[0]);
  assert.equal(taken, frag);
  assert.equal(takeClaimFragment(w as Parameters<typeof takeClaimFragment>[0]), null);
  assert.ok(!Object.keys(w).includes("__spClaim"));
});

/* ---------------- local list ---------------- */

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), dump: () => [...m.values()].join("") };
}

test("My claim links: mainnet links must be sealed; the stored list never holds a mainnet secret in the clear", () => {
  const store = memStore();
  const frag = encodeClaimFragment({ network: "mainnet", seed: newClaimSeed() });
  const base: ClaimLinkRecord = {
    v: 1,
    id: "a",
    network: "mainnet",
    token: "SOL",
    amount: "0.1",
    handle: null,
    note: null,
    createdAt: 1,
    claimAddress: RECEIVER,
    ref: null,
    takenBack: false,
    secret: { kind: "plain", fragment: frag },
  };
  assert.throws(() => addClaimLink(store, base), /sealed/);
  addClaimLink(store, { ...base, secret: { kind: "sealed", blob: { iv: "aXY=", ct: "Y3Q=" } } });
  assert.ok(!store.dump().includes(frag));
  markTakenBack(store, "a");
  assert.equal(readClaimLinks(store)[0]!.takenBack, true);
});
