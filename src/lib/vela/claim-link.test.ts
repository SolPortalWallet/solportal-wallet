// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  CLAIM_CAP_LAMPORTS,
  CLAIM_CHARITY_LAMPORTS,
  CLAIM_CHARITY_POOL,
  CLAIM_DEVNET_ONLY_MESSAGE,
  assertClaimNetworkAllowed,
  claimNetworkAllowed,
  SWEEP_FEE_LAMPORTS,
  SWEEP_FEE_RESERVE_LAMPORTS,
  TOKEN_ACCOUNT_RENT_LAMPORTS,
  USDC_MINTS,
  buildClaimUrl,
  buildFundTx,
  buildSweepTx,
  checkClaimAmount,
  checkFundInstructions,
  claimFeeRaw,
  checkSweepTx,
  claimKeypair,
  claimDust,
  claimSummary,
  cleanHandle,
  decodeClaimFragment,
  encodeClaimFragment,
  fundPlan,
  fundingReview,
  holdingsChanged,
  newClaimSeed,
  parseAmountRaw,
  sweepCharityLamports,
  sweepSolLamports,
  type ClaimHoldings,
  type SweepPlan,
} from "./claim-link.ts";
import { checkPastedDestination, parseTokenAccount, prepareSweep, readClaimHoldings } from "./claim-client.ts";
import { scrubSecrets, stripUrlFragment, takeClaimFragment, CLAIM_FRAGMENT_GUARD_JS } from "./claim-scrub.ts";
import { clientErrorLine } from "../../routes/api/client-error.ts";
import { addClaimLink, readClaimLinks, markTakenBack, type ClaimLinkRecord } from "./claim-store.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "./spl-lite.ts";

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
    const frag = encodeClaimFragment({ network, seed, charity: false });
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
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed(), charity: false });
  const url = new URL(buildClaimUrl(frag, "sp-abcdefghij", undefined, true));
  assert.equal(url.origin + url.pathname, "https://app.solportalwallet.com/claim");
  assert.equal(url.searchParams.get("ref"), "sp-abcdefghij");
  assert.equal(url.hash, `#${frag}`);
  assert.ok(!url.search.includes(frag.slice(3)));
  // A non-wallet ref is dropped.
  assert.equal(new URL(buildClaimUrl(frag, "evil<script>", undefined, true)).search, "");
});

test("referral flag off (default): claim links carry no ref", () => {
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed(), charity: false });
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij")).search, "");
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij", undefined, false)).search, "");
  process.env.VITE_REFERRAL_LINKS = "true";
  assert.equal(new URL(buildClaimUrl(frag, "sp-abcdefghij")).searchParams.get("ref"), "sp-abcdefghij");
});

test("claim links are never put in an X share or DM URL (the #seed is a bearer secret)", async () => {
  const mod = (await import("./claim-link.ts")) as Record<string, unknown>;
  assert.equal(mod.shareOnXUrl, undefined);
  assert.equal(mod.sendInXDmUrl, undefined);
  assert.equal(mod.X_DM_TEXT, undefined);
  const page = (await import("node:fs")).readFileSync(new URL("../../components/vela/claim-links-page.tsx", import.meta.url), "utf8");
  assert.ok(!/shareOnXUrl|sendInXDmUrl|x\.com\/messages\/compose|intent\/post/.test(page));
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
  assert.throws(() => encodeClaimFragment({ network: "mainnet", seed, charity: false }), /devnet-only/);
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
  assert.match(encodeClaimFragment({ network: "devnet", seed, charity: false }), /^c1d/);
});

test("mainnet off: claiming a c1m link is refused before any RPC call", async () => {
  delete process.env.VITE_CLAIM_LINKS_MAINNET;
  const seed = newClaimSeed();
  const frag = encodeClaimFragment({ network: "mainnet", seed, charity: false }, true);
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

test("cleanHandle keeps X's handle rules", () => {
  assert.equal(cleanHandle("@friend_1"), "@friend_1");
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

test("0.5% fee on top: exact math, receiver full, guard rejects fee tampering", () => {
  assert.equal(claimFeeRaw(100_000_000n), 500_000n); // 0.1 SOL -> 0.0005 SOL
  assert.equal(claimFeeRaw(5_000_000n), 25_000n); // $5 -> $0.025
  assert.equal(claimFeeRaw(1n), 1n);
  assert.equal(claimFeeRaw(199n), 1n);
  assert.equal(claimFeeRaw(200n), 1n);
  assert.equal(claimFeeRaw(201n), 2n);
  for (const token of ["SOL", "USDC"] as const) {
    const claim = claimKeypair(newClaimSeed()).publicKey.toBase58();
    const plan = fundPlan({ network: "mainnet", token, from: SENDER, claimAddress: claim, amountRaw: parseAmountRaw(token === "SOL" ? "0.1" : "5", token === "SOL" ? 9 : 6)! });
    const tx = buildFundTx(plan, null, BH, 100);
    assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200));
    // Fee omitted.
    assert.throws(() => checkFundInstructions(tx.instructions.slice(0, -1), plan, 200), /Unexpected instructions/);
    // Fee short by one raw unit (plan tampered, tx built from it).
    const short = { ...plan, feeRaw: plan.feeRaw - 1n };
    assert.throws(() => checkFundInstructions(buildFundTx(short, null, BH, 100).instructions, short, 200), /fee changed/);
    assert.throws(() => checkFundInstructions(buildFundTx(short, null, BH, 100).instructions, plan, 200), /fee changed/);
    // Fee to the wrong wallet.
    const wrongWallet = { ...plan, feeWallet: RECEIVER };
    assert.throws(() => checkFundInstructions(buildFundTx(wrongWallet, null, BH, 100).instructions, wrongWallet, 200), /fee changed/);
    assert.throws(() => checkFundInstructions(buildFundTx(wrongWallet, null, BH, 100).instructions, plan, 200));
  }
});

/* ---------------- sweep ---------------- */

function sweepPlan(over: Partial<SweepPlan> = {}): SweepPlan {
  return {
    network: "mainnet",
    claimAddress: claimKeypair(newClaimSeed()).publicKey.toBase58(),
    to: RECEIVER,
    holdings: { lamports: 100_000_000 + SWEEP_FEE_RESERVE_LAMPORTS, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } },
    receiverAta: { kind: "absent" },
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
  assert.deepEqual(claimSummary(p.holdings), { token: "SOL", amount: "0.1", detail: "Exactly 0.100002 SOL (100,002,000 lamports) after the network fee." });
});

test("USDC sweep creates the receiver account when needed, transfers all, closes ours to the receiver", () => {
  const holdings: ClaimHoldings = { lamports: TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS, usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "valid", amountRaw: 5_000_000n } };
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
  assert.equal(sweepSolLamports({ ...p, receiverAta: { kind: "valid", amountRaw: 0n } }), holdings.lamports - SWEEP_FEE_LAMPORTS);
  assert.deepEqual(claimSummary(holdings), { token: "USDC", amount: "5", detail: "Exactly 5 USDC, plus 0.000764475 SOL in the link before the network fee and any token-account rent." });
});

test("sweep guard refuses a foreign destination; an outside topup over the creation cap still recovers in full", () => {
  const p = sweepPlan();
  const tx = buildSweepTx(p, BH, 1);
  assert.throws(() => checkSweepTx(tx, { ...p, to: SENDER }), /Unexpected destination/);
  // The 0.5 SOL cap governs what SolPortal places in a link, not recovery of the bearer account.
  const big = sweepPlan({ holdings: { lamports: CLAIM_CAP_LAMPORTS + 1_000_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } } });
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(big, BH, 1), big));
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
  const frag = encodeClaimFragment({ network: "mainnet", seed, charity: false });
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
  const frag = encodeClaimFragment({ network: "mainnet", seed: newClaimSeed(), charity: false });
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
  const frag = encodeClaimFragment({ network: "devnet", seed: newClaimSeed(), charity: false });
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
  const frag = encodeClaimFragment({ network: "mainnet", seed: newClaimSeed(), charity: false });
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

/* ---------------- M3: rent-inclusive USDC cap and review ---------------- */

test("mainnet USDC cap counts USDC + link SOL + claim token rent, exact at the boundary", () => {
  // At $200/SOL one USDC raw unit is 5 lamports. Overhead SolPortal places: link SOL
  // (754,475 receiver-rent allowance + 10,000 reserve) + 754,475 claim token rent = 1,518,950,
  // so 99,696,210 raw lands on the 500,000,000 cap exactly.
  const at = 99_696_210n;
  assert.equal(TOKEN_ACCOUNT_RENT_LAMPORTS, 754_475);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: at - 1n, solPriceUsd: 200 }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: at, solPriceUsd: 200 }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: at + 1n, solPriceUsd: 200 }).ok, false);
  // The old USDC-only check waved this through: $100 of USDC is 0.5 SOL before any rent.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: 100_000_000n, solPriceUsd: 200 }).ok, false);
  // A fractional price too: $36.605 at $73.21 is 0.5 SOL of USDC alone, before rent and reserve.
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: 36_605_000n, solPriceUsd: 73.21 }).ok, false);
});

test("fundingReview itemises link SOL, claim token rent, network fee, and total sender SOL", () => {
  const claim = claimKeypair(newClaimSeed()).publicKey.toBase58();
  const usdc = fundPlan({ network: "mainnet", token: "USDC", from: SENDER, claimAddress: claim, amountRaw: 5_000_000n });
  assert.deepEqual(fundingReview(usdc, 8_000), {
    linkSolLamports: TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS,
    charityLamports: 0,
    claimTokenRentLamports: TOKEN_ACCOUNT_RENT_LAMPORTS,
    feeRaw: 25_000n,
    feeSolLamports: 0,
    feeTokenRentLamports: TOKEN_ACCOUNT_RENT_LAMPORTS,
    partnerSplit: false,
    partnerFeeRaw: 0n,
    partnerTokenRentLamports: 0,
    networkFeeLamports: 8_000,
    totalSenderSolLamports: 3 * TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS + 8_000,
  });
  const sol = fundPlan({ network: "mainnet", token: "SOL", from: SENDER, claimAddress: claim, amountRaw: 100_000_000n });
  assert.deepEqual(fundingReview(sol, 5_000), { linkSolLamports: 100_010_000, charityLamports: 0, claimTokenRentLamports: 0, feeRaw: 500_000n, feeSolLamports: 500_000, feeTokenRentLamports: 0, partnerSplit: false, partnerFeeRaw: 0n, partnerTokenRentLamports: 0, networkFeeLamports: 5_000, totalSenderSolLamports: 100_515_000 });
  assert.throws(() => fundingReview(sol, Number.NaN), /network fee/);
});

/* ---------------- M4: ATA identity ---------------- */

function tokenData(mint: PublicKey, owner: PublicKey, amount: bigint, state = 1): Buffer {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = state;
  return d;
}

test("parseTokenAccount: only the Token program's exact account for this mint and owner counts", () => {
  const mint = new PublicKey(USDC_MINTS.mainnet);
  const owner = new PublicKey(RECEIVER);
  const good = tokenData(mint, owner, 5_000_000n);
  assert.deepEqual(parseTokenAccount(null, mint, owner), { kind: "absent" });
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: good }, mint, owner), { kind: "valid", amountRaw: 5_000_000n });
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: tokenData(mint, owner, 7n, 2) }, mint, owner), { kind: "frozen", amountRaw: 7n });
  // Plain dust at the PDA: a system account with lamports and no data is not a USDC account.
  assert.deepEqual(parseTokenAccount({ owner: SystemProgram.programId, data: Buffer.alloc(0) }, mint, owner), { kind: "unusable", reason: "wrong program" });
  assert.equal(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: good.subarray(0, 164) }, mint, owner).kind, "unusable");
  assert.equal(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: Buffer.concat([good, Buffer.alloc(1)]) }, mint, owner).kind, "unusable");
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: tokenData(new PublicKey(SENDER), owner, 1n) }, mint, owner), { kind: "unusable", reason: "wrong mint" });
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: tokenData(mint, new PublicKey(SENDER), 1n) }, mint, owner), { kind: "unusable", reason: "wrong owner" });
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: tokenData(mint, owner, 1n, 0) }, mint, owner), { kind: "unusable", reason: "wrong state" });
  assert.deepEqual(parseTokenAccount({ owner: TOKEN_PROGRAM_ID, data: tokenData(mint, owner, 1n, 3) }, mint, owner), { kind: "unusable", reason: "wrong state" });
});

const usdcHoldings = (lamports: number, amountRaw: bigint): ClaimHoldings => ({ lamports, usdcRaw: amountRaw, usdcAccount: true, ata: { kind: "valid", amountRaw } });

test("dusted or unusable claim ATA never blocks the SOL and is never touched; frozen USDC refuses", () => {
  const dusted = sweepPlan({ holdings: { lamports: 100_010_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "unusable", reason: "wrong program" } } });
  const tx = buildSweepTx(dusted, BH, 1);
  assert.equal(tx.instructions.length, 3); // compute budget x2 + SOL transfer only
  assert.doesNotThrow(() => checkSweepTx(tx, dusted));
  assert.match(claimSummary(dusted.holdings)!.detail, /could not be verified and will not move/);
  const frozen = sweepPlan({ holdings: { lamports: 764_475, usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "frozen", amountRaw: 5_000_000n } } });
  assert.throws(() => buildSweepTx(frozen, BH, 1), /frozen/);
  assert.match(claimSummary(frozen.holdings)!.detail, /frozen/);
  // A frozen account holding no USDC strands nothing: the SOL still moves, the account untouched.
  const frozenZero = sweepPlan({ holdings: { lamports: 100_010_000, usdcRaw: 0n, usdcAccount: true, ata: { kind: "frozen", amountRaw: 0n } } });
  assert.equal(buildSweepTx(frozenZero, BH, 1).instructions.length, 3);
});

test("receiver ATA: absent creates only when USDC moves, valid is used, unusable or frozen refuses", () => {
  const p = sweepPlan({ holdings: usdcHoldings(764_475, 5_000_000n) });
  assert.ok(buildSweepTx(p, BH, 1).instructions.some((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
  const valid = { ...p, receiverAta: { kind: "valid", amountRaw: 1n } as const };
  const tx = buildSweepTx(valid, BH, 1);
  assert.ok(!tx.instructions.some((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
  assert.doesNotThrow(() => checkSweepTx(tx, valid));
  assert.throws(() => buildSweepTx({ ...p, receiverAta: { kind: "unusable", reason: "wrong mint" } }, BH, 1), /can't receive USDC/);
  assert.throws(() => buildSweepTx({ ...p, receiverAta: { kind: "frozen", amountRaw: 0n } }, BH, 1), /can't receive USDC/);
});

test("zero-USDC valid claim ATA closes to the receiver with no receiver account and no rent deducted", () => {
  const p = sweepPlan({ holdings: usdcHoldings(100_010_000, 0n) });
  assert.equal(sweepSolLamports(p), 100_010_000 - SWEEP_FEE_LAMPORTS);
  const tx = buildSweepTx(p, BH, 1);
  assert.deepEqual(tx.instructions.map((ix) => ix.data[0]), [2, 3, 9, 2]);
  assert.ok(!tx.instructions.some((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
  assert.doesNotThrow(() => checkSweepTx(tx, p));
});

/* ---------------- M5: exact sweep guard and topups ---------------- */

test("exact sweep guard refuses a mutation of every instruction field that matters", () => {
  const p = sweepPlan({ holdings: usdcHoldings(764_475 + 50_000_000, 5_000_000n) });
  const OTHER = Keypair.generate().publicKey;
  const mutations: Array<[string, (tx: Transaction) => void]> = [
    ["fee payer", (tx) => void (tx.feePayer = OTHER)],
    ["compute limit", (tx) => void tx.instructions[0]!.data.writeUInt32LE(60_001, 1)],
    ["compute price", (tx) => void tx.instructions[1]!.data.writeBigUInt64LE(50_001n, 1)],
    // A heap-frame request (ComputeBudget 1) wearing the limit's slot is not a compute limit.
    ["heap frame", (tx) => void (tx.instructions[0]!.data[0] = 1)],
    ["loaded data size", (tx) => void (tx.instructions[0]!.data[0] = 4)],
    ["extra instruction", (tx) => void tx.instructions.push(SystemProgram.transfer({ fromPubkey: new PublicKey(p.claimAddress), toPubkey: OTHER, lamports: 1 }))],
    ["duplicate close", (tx) => void tx.instructions.push(tx.instructions[4]!)],
    ["missing SOL transfer", (tx) => void tx.instructions.pop()],
    ["reordered", (tx) => void ([tx.instructions[2], tx.instructions[3]] = [tx.instructions[3]!, tx.instructions[2]!])],
    ["usdc amount", (tx) => void tx.instructions[3]!.data.writeBigUInt64LE(4_999_999n, 1)],
    ["usdc decimals", (tx) => void (tx.instructions[3]!.data[9] = 9)],
    ["sol lamports", (tx) => void tx.instructions[5]!.data.writeBigUInt64LE(tx.instructions[5]!.data.readBigUInt64LE(4) - 1n, 4)],
    ["foreign program", (tx) => void (tx.instructions[4] = new TransactionInstruction({ programId: OTHER, keys: tx.instructions[4]!.keys, data: tx.instructions[4]!.data }))],
    ["close flag", (tx) => void (tx.instructions[4]!.keys[1] = { ...tx.instructions[4]!.keys[1]!, isWritable: false })],
  ];
  // Every account of the create, USDC transfer, close, and SOL transfer.
  const shape = buildSweepTx(p, BH, 1);
  shape.instructions.forEach((ix, i) => ix.keys.forEach((_, j) => mutations.push([`account ${i}.${j}`, (tx) => void (tx.instructions[i]!.keys[j] = { ...tx.instructions[i]!.keys[j]!, pubkey: OTHER })])));
  for (const [name, mutate] of mutations) {
    const tx = buildSweepTx(p, BH, 1);
    mutate(tx);
    assert.throws(() => checkSweepTx(tx, p), /Nothing was sent/, name);
  }
  // The unmutated transaction still passes.
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(p, BH, 1), p));
});

test("topups sweep in full: SOL, USDC, and both, well over the creation cap", () => {
  const sol = sweepPlan({ holdings: { lamports: 2_000_000_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } } });
  const solTx = buildSweepTx(sol, BH, 1);
  assert.equal(Number(solTx.instructions.at(-1)!.data.readBigUInt64LE(4)), 2_000_000_000 - SWEEP_FEE_LAMPORTS);
  assert.doesNotThrow(() => checkSweepTx(solTx, sol));
  const both = sweepPlan({ holdings: usdcHoldings(3_000_000_000, 500_000_000n) });
  const tx = buildSweepTx(both, BH, 1);
  assert.equal(tx.instructions[3]!.data.readBigUInt64LE(1), 500_000_000n);
  assert.doesNotThrow(() => checkSweepTx(tx, both));
  // An inconsistent plan (holdings that disagree with their ATA) never builds.
  assert.throws(() => buildSweepTx(sweepPlan({ holdings: { lamports: 100_000_000, usdcRaw: 5n, usdcAccount: false, ata: { kind: "absent" } } }), BH, 1), /could not be read/);
});

/* ---------------- Lows: dust, summary, changed holdings, destination ---------------- */

test("dust at or below the sweep fee is never ready 0 SOL and never empty", () => {
  const dust: ClaimHoldings = { lamports: SWEEP_FEE_LAMPORTS, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } };
  assert.equal(claimDust(dust), true);
  assert.equal(claimDust({ ...dust, lamports: 1 }), true);
  assert.equal(claimSummary(dust), null);
  assert.equal(claimDust({ ...dust, lamports: 0 }), false); // empty is empty
  assert.equal(claimDust({ ...dust, lamports: SWEEP_FEE_LAMPORTS + 1 }), false);
  assert.equal(claimDust(usdcHoldings(1_000, 5_000_000n)), false); // valid USDC is not dust
  assert.throws(() => buildSweepTx(sweepPlan({ holdings: dust }), BH, 1), /too little/);
});

test("clean SOL headline only for the known remainder; an arbitrary topup stays exact", () => {
  const topup: ClaimHoldings = { lamports: 123_456_789, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } };
  const s = claimSummary(topup)!;
  assert.equal(s.amount, "0.123448789");
  assert.match(s.detail, /Exactly 0\.123448789 SOL \(123,448,789 lamports\)/);
  const typed: ClaimHoldings = { lamports: 123_400_000 + SWEEP_FEE_RESERVE_LAMPORTS, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } };
  assert.equal(claimSummary(typed)!.amount, "0.1234");
  assert.match(claimSummary(typed)!.detail, /123,402,000 lamports/);
});

test("holdingsChanged sees lamports, USDC, and ATA state", () => {
  const a = usdcHoldings(764_475, 5_000_000n);
  assert.equal(holdingsChanged(a, { ...a }), false);
  assert.equal(holdingsChanged(a, { ...a, lamports: a.lamports + 1 }), true);
  assert.equal(holdingsChanged(a, usdcHoldings(764_475, 5_000_001n)), true);
  assert.equal(holdingsChanged(a, { lamports: 764_475, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } }), true);
  assert.equal(holdingsChanged(a, { ...a, ata: { kind: "frozen", amountRaw: 5_000_000n } }), true);
});

/** A Connection-like fake over an address -> account map. */
function fakeRpc(accounts: Map<string, { owner: PublicKey; data: Buffer; lamports: number }>) {
  return {
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map((k) => accounts.get(k.toBase58()) ?? null),
    getLatestBlockhash: async () => ({ blockhash: BH, lastValidBlockHeight: 10 }),
    getMinimumBalanceForRentExemption: async () => TOKEN_ACCOUNT_RENT_LAMPORTS,
    simulateTransaction: async () => ({ value: { err: null } }),
  } as unknown as Parameters<typeof prepareSweep>[0];
}

test("pasted destination: token account and claim account refused, off-curve reported not blocked", async () => {
  const mint = new PublicKey(USDC_MINTS.mainnet);
  const tokenAccount = getAssociatedTokenAddressSync(mint, new PublicKey(RECEIVER), true);
  const rpc = fakeRpc(new Map([[tokenAccount.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(mint, new PublicKey(RECEIVER), 1n), lamports: 754_475 }]]));
  await assert.rejects(checkPastedDestination(rpc, tokenAccount.toBase58(), SENDER), /token account, not a wallet/);
  await assert.rejects(checkPastedDestination(rpc, SENDER, SENDER), /different address/);
  await assert.rejects(checkPastedDestination(rpc, "not an address", SENDER), /valid Solana address/);
  assert.deepEqual(await checkPastedDestination(rpc, RECEIVER, SENDER), { offCurve: false, lamports: 0 });
  // An empty PDA (a smart wallet shape) is off-curve but allowed.
  const pda = getAssociatedTokenAddressSync(mint, new PublicKey(SENDER), true);
  assert.deepEqual(await checkPastedDestination(rpc, pda.toBase58(), RECEIVER), { offCurve: true, lamports: 0 });
});

test("prepareSweep refuses changed holdings and a token-account destination before signing", async () => {
  const seed = newClaimSeed();
  const claim = claimKeypair(seed).publicKey.toBase58();
  const rpc = fakeRpc(new Map([[claim, { owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: 100_010_000 }]]));
  const seen: ClaimHoldings = { lamports: 100_010_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } };
  const ok = await prepareSweep(rpc, "mainnet", seed, RECEIVER, true, seen);
  assert.equal(ok.sim.ok, true);
  await assert.rejects(prepareSweep(rpc, "mainnet", seed, RECEIVER, true, { ...seen, lamports: 90_000_000 }), (e: Error) => e.message.startsWith("This link changed"));
  await assert.rejects(prepareSweep(rpc, "mainnet", seed, RECEIVER, true, usdcHoldings(100_010_000, 1n)), (e: Error) => e.message.startsWith("This link changed"));
  const mint = new PublicKey(USDC_MINTS.mainnet);
  const tokenAccount = getAssociatedTokenAddressSync(mint, new PublicKey(RECEIVER), true);
  const trapped = fakeRpc(new Map([
    [claim, { owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: 100_010_000 }],
    [tokenAccount.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(mint, new PublicKey(RECEIVER), 1n), lamports: 754_475 }],
  ]));
  await assert.rejects(prepareSweep(trapped, "mainnet", seed, tokenAccount.toBase58(), true), /token account, not a wallet/);
});


/* ---------------- charity checkbox ---------------- */

test("charity codec: c2mk mainnet only, c1 legacy unchanged, malformed/tampered flags refused", () => {
  const seed = newClaimSeed();
  const frag = encodeClaimFragment({ network: "mainnet", seed, charity: true }, true);
  assert.match(frag, /^c2mk[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.deepEqual(decodeClaimFragment(frag), { network: "mainnet", seed, charity: true });
  const plain = encodeClaimFragment({ network: "mainnet", seed, charity: false }, true);
  assert.match(plain, /^c1m/);
  assert.equal(decodeClaimFragment(plain)?.charity, false);
  // Stripping k makes it malformed, never a silent plain link; adding k to c1 is malformed too.
  assert.equal(decodeClaimFragment(frag.replace("c2mk", "c2m")), null);
  assert.equal(decodeClaimFragment(plain.replace("c1m", "c1mk")), null);
  for (const bad of [frag.replace("c2mk", "c2dk"), frag.replace("c2mk", "c2mn"), frag.replace("c2mk", "c3mk")]) {
    assert.equal(decodeClaimFragment(bad), null, bad.slice(0, 4));
  }
  assert.throws(() => encodeClaimFragment({ network: "devnet", seed, charity: true }), /mainnet-only/);
  assert.equal(scrubSecrets(`bad ${frag}`), "bad [redacted]");
  assert.ok(!scrubSecrets(`https://app.solportalwallet.com/claim#${frag}`).includes(frag.slice(4)));
});

test("charity funding: fixed on top both tokens, fee unchanged, guard re-derives lamports", () => {
  for (const token of ["SOL", "USDC"] as const) {
    const claim = claimKeypair(newClaimSeed()).publicKey.toBase58();
    const amountRaw = parseAmountRaw(token === "SOL" ? "0.1" : "5", token === "SOL" ? 9 : 6)!;
    const plain = fundPlan({ network: "mainnet", token, from: SENDER, claimAddress: claim, amountRaw });
    const plan = fundPlan({ network: "mainnet", token, from: SENDER, claimAddress: claim, amountRaw, charity: true });
    assert.equal(plan.charity, true);
    assert.equal(plan.lamports, plain.lamports + CLAIM_CHARITY_LAMPORTS);
    assert.equal(plan.feeRaw, plain.feeRaw);
    assert.equal(fundingReview(plan, 5_000).charityLamports, CLAIM_CHARITY_LAMPORTS);
    assert.equal(fundingReview(plan, 5_000).totalSenderSolLamports, fundingReview(plain, 5_000).totalSenderSolLamports + CLAIM_CHARITY_LAMPORTS);
    const tx = buildFundTx(plan, null, BH, 100);
    assert.doesNotThrow(() => checkFundInstructions(tx.instructions, plan, 200));
    // Charity plan with plain lamports, plain plan with charity lamports, and ±1 all fail.
    assert.throws(() => checkFundInstructions(buildFundTx({ ...plan, lamports: plain.lamports }, null, BH, 100).instructions, plan, 200), /changed since review/);
    assert.throws(() => checkFundInstructions(buildFundTx({ ...plain, lamports: plan.lamports }, null, BH, 100).instructions, plain, 200), /changed since review/);
    assert.throws(() => checkFundInstructions(buildFundTx({ ...plan, lamports: plan.lamports - 1 }, null, BH, 100).instructions, plan, 200), /changed since review/);
    assert.throws(() => checkFundInstructions(buildFundTx({ ...plan, lamports: plan.lamports + 1 }, null, BH, 100).instructions, plan, 200), /changed since review/);
    // A tampered plan copy cannot move the charity amount into the fee or drop the flag.
    assert.throws(() => checkFundInstructions(tx.instructions, { ...plan, charity: false }, 200), /changed since review/);
    assert.throws(() => checkFundInstructions(tx.instructions, { ...plan, charity: "yes" as unknown as boolean }, 200), /charity choice changed/);
  }
  assert.throws(() => fundPlan({ network: "devnet", token: "SOL", from: SENDER, claimAddress: RECEIVER, amountRaw: 100_000_000n, charity: true }), /mainnet-only/);
  assert.throws(() => fundPlan({ network: "mainnet", token: "SOL", from: CLAIM_CHARITY_POOL, claimAddress: RECEIVER, amountRaw: 100_000_000n, charity: true }), /charity pool/);
});

test("charity counts toward the 0.5 SOL placed cap at both token boundaries", () => {
  const solAt = BigInt(CLAIM_CAP_LAMPORTS - SWEEP_FEE_RESERVE_LAMPORTS - CLAIM_CHARITY_LAMPORTS);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw: solAt, solPriceUsd: null, charity: true }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw: solAt + 1n, solPriceUsd: null, charity: true }).ok, false);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "SOL", amountRaw: solAt + BigInt(CLAIM_CHARITY_LAMPORTS), solPriceUsd: null }).ok, true);
  // USDC at $200: plain boundary 99,696,210 raw; charity overhead is 300,000 lamports = 60,000 raw.
  const usdcAt = 99_696_210n - 60_000n;
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: usdcAt, solPriceUsd: 200, charity: true }).ok, true);
  assert.equal(checkClaimAmount({ network: "mainnet", token: "USDC", amountRaw: usdcAt + 1n, solPriceUsd: 200, charity: true }).ok, false);
  assert.equal(checkClaimAmount({ network: "devnet", token: "SOL", amountRaw: 100_000_000n, solPriceUsd: null, charity: true }).ok, false);
});

test("charity SOL sweep: receiver full amount, exact pool leg, account ends at zero", () => {
  const p = sweepPlan({
    charity: true,
    holdings: { lamports: 100_000_000 + SWEEP_FEE_RESERVE_LAMPORTS + CLAIM_CHARITY_LAMPORTS, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } },
  });
  const tx = buildSweepTx(p, BH, 1);
  assert.equal(sweepCharityLamports(p), CLAIM_CHARITY_LAMPORTS);
  assert.equal(sweepSolLamports(p), 100_002_000);
  assert.equal(tx.instructions.length, 4);
  const charityIx = tx.instructions[2]!;
  assert.ok(charityIx.keys[0]!.pubkey.equals(new PublicKey(p.claimAddress)));
  assert.ok(charityIx.keys[1]!.pubkey.equals(new PublicKey(CLAIM_CHARITY_POOL)));
  assert.equal(charityIx.data.readBigUInt64LE(4), BigInt(CLAIM_CHARITY_LAMPORTS));
  assert.equal(tx.instructions[3]!.data.readBigUInt64LE(4), 100_002_000n);
  assert.equal(sweepSolLamports(p) + sweepCharityLamports(p) + SWEEP_FEE_LAMPORTS, p.holdings.lamports);
  assert.doesNotThrow(() => checkSweepTx(tx, p));
  assert.deepEqual(claimSummary(p.holdings, true), {
    token: "SOL",
    amount: "0.1",
    detail: "Exactly 0.100002 SOL (100,002,000 lamports) after the network fee. Up to 0.0003 SOL goes to the charity pool when this closes through SolPortal.",
  });
  // Guard mutations: pool swap, amount ±1, missing/extra/duplicate charity leg, destination=pool.
  const poolSwap = buildSweepTx(p, BH, 1);
  poolSwap.instructions[2]!.keys[1] = { ...poolSwap.instructions[2]!.keys[1]!, pubkey: new PublicKey(SENDER) };
  assert.throws(() => checkSweepTx(poolSwap, p), /destination or account/);
  for (const delta of [-1n, 1n]) {
    const changed = buildSweepTx(p, BH, 1);
    changed.instructions[2]!.data.writeBigUInt64LE(BigInt(CLAIM_CHARITY_LAMPORTS) + delta, 4);
    assert.throws(() => checkSweepTx(changed, p), /charity amount changed/);
  }
  const missing = buildSweepTx(p, BH, 1);
  missing.instructions.splice(2, 1);
  assert.throws(() => checkSweepTx(missing, p), /Unexpected instructions/);
  const duplicate = buildSweepTx(p, BH, 1);
  duplicate.instructions.push(duplicate.instructions[2]!);
  assert.throws(() => checkSweepTx(duplicate, p), /Unexpected instructions/);
  assert.throws(() => buildSweepTx({ ...p, to: CLAIM_CHARITY_POOL }, BH, 1), /not the charity pool/);
  assert.throws(() => buildSweepTx({ ...p, network: "devnet" }, BH, 1), /mainnet-only/);
});

test("charity USDC sweep across receiver ATA states; close rent stays with destination", () => {
  const lamports = TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS + CLAIM_CHARITY_LAMPORTS;
  const absent = sweepPlan({ charity: true, holdings: usdcHoldings(lamports, 5_000_000n) });
  const tx = buildSweepTx(absent, BH, 1);
  assert.deepEqual(tx.instructions.map((ix) => `${ix.programId.toBase58().slice(0, 6)}:${ix.data[0]}`), ["Comput:2", "Comput:3", "AToken:1", "Tokenk:12", "Tokenk:9", "111111:2", "111111:2"]);
  assert.ok(tx.instructions[4]!.keys[1]!.pubkey.equals(new PublicKey(RECEIVER)), "close rent to destination");
  assert.ok(tx.instructions[5]!.keys[1]!.pubkey.equals(new PublicKey(CLAIM_CHARITY_POOL)));
  assert.equal(tx.instructions[5]!.data.readBigUInt64LE(4), BigInt(CLAIM_CHARITY_LAMPORTS));
  assert.equal(sweepSolLamports(absent), 2_000);
  assert.doesNotThrow(() => checkSweepTx(tx, absent));
  assert.match(claimSummary(absent.holdings, true)!.detail, /0\.0003 SOL goes to the charity pool.*full USDC/);

  const present = { ...absent, receiverAta: { kind: "valid", amountRaw: 0n } as const };
  const presentTx = buildSweepTx(present, BH, 1);
  assert.ok(!presentTx.instructions.some((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)));
  assert.equal(sweepCharityLamports(present), CLAIM_CHARITY_LAMPORTS);
  assert.equal(sweepSolLamports(present), lamports - SWEEP_FEE_LAMPORTS - CLAIM_CHARITY_LAMPORTS);
  assert.doesNotThrow(() => checkSweepTx(presentTx, present));

  assert.throws(() => buildSweepTx({ ...absent, receiverAta: { kind: "unusable", reason: "wrong mint" } }, BH, 1), /can't receive USDC/);
  assert.throws(() => buildSweepTx({ ...absent, receiverAta: { kind: "frozen", amountRaw: 0n } }, BH, 1), /can't receive USDC/);
  const frozenClaim = sweepPlan({ charity: true, holdings: { lamports, usdcRaw: 5_000_000n, usdcAccount: true, ata: { kind: "frozen", amountRaw: 5_000_000n } } });
  assert.throws(() => buildSweepTx(frozenClaim, BH, 1), /frozen/);
  assert.doesNotMatch(claimSummary(frozenClaim.holdings, true)!.detail, /charity pool/);
});

test("charity top-ups sweep to destination; charity stays exactly 0.0003", () => {
  const sol = sweepPlan({
    charity: true,
    holdings: { lamports: 2_000_000_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } },
  });
  assert.equal(sweepCharityLamports(sol), CLAIM_CHARITY_LAMPORTS);
  assert.equal(sweepSolLamports(sol), 2_000_000_000 - SWEEP_FEE_LAMPORTS - CLAIM_CHARITY_LAMPORTS);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(sol, BH, 1), sol));
  const usdc = sweepPlan({ charity: true, holdings: usdcHoldings(3_000_000_000, 500_000_000n), receiverAta: { kind: "valid", amountRaw: 0n } });
  const tx = buildSweepTx(usdc, BH, 1);
  assert.equal(tx.instructions[2]!.data.readBigUInt64LE(1), 500_000_000n);
  assert.equal(sweepCharityLamports(usdc), CLAIM_CHARITY_LAMPORTS);
  assert.doesNotThrow(() => checkSweepTx(tx, usdc));
});

test("charity short holdings are recovery-first with exact disclosure, never trapping funds", () => {
  const shortSol = sweepPlan({
    charity: true,
    holdings: { lamports: SWEEP_FEE_LAMPORTS + 100_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } },
  });
  assert.equal(sweepCharityLamports(shortSol), 100_000);
  assert.equal(sweepSolLamports(shortSol), 0);
  const tx = buildSweepTx(shortSol, BH, 1);
  assert.equal(tx.instructions.length, 3); // budget x2 + charity only
  assert.doesNotThrow(() => checkSweepTx(tx, shortSol));
  assert.match(claimSummary(shortSol.holdings, true)!.detail, /Exactly 0 SOL.*Up to 0\.0001 SOL goes to the charity pool/);

  // USDC still moves when only part of the charity amount is left after fee + receiver rent.
  const shortUsdc = sweepPlan({
    charity: true,
    holdings: usdcHoldings(SWEEP_FEE_LAMPORTS + TOKEN_ACCOUNT_RENT_LAMPORTS + 100_000, 5_000_000n),
  });
  assert.equal(sweepCharityLamports(shortUsdc), 100_000);
  assert.equal(sweepSolLamports(shortUsdc), 0);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(shortUsdc, BH, 1), shortUsdc));
  assert.match(claimSummary(shortUsdc.holdings, true)!.detail, /Up to 0\.0003 SOL goes to the charity pool.*pool gets what is left/);

  // No SOL left for charity, but a valid zero-USDC account still closes to the destination.
  const zeroCharity = sweepPlan({ charity: true, holdings: usdcHoldings(SWEEP_FEE_LAMPORTS, 0n) });
  assert.equal(sweepCharityLamports(zeroCharity), 0);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(zeroCharity, BH, 1), zeroCharity));
});


test("charity rent-exempt allocation: drained pool topped to minimum, brand-new destination protected", () => {
  const base = sweepPlan({
    charity: true,
    holdings: { lamports: 100_000_000 + SWEEP_FEE_RESERVE_LAMPORTS + CLAIM_CHARITY_LAMPORTS, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } },
  });
  // Seeded pool + funded destination: exact 0.0003.
  assert.equal(sweepCharityLamports({ ...base, poolLamports: 400_000, destLamports: 1_000_000 }), CLAIM_CHARITY_LAMPORTS);
  // Drained pool: charity never exceeds 300,000 and never traps; destination recovers all.
  const drained = { ...base, poolLamports: 0, destLamports: 1_000_000 };
  assert.equal(sweepCharityLamports(drained), 0);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(drained, BH, 1), drained));
  // Pool cannot reach the minimum from what is left: charity 0, destination recovers all.
  const tiny = sweepPlan({ charity: true, poolLamports: 0, destLamports: 1_000_000, holdings: { lamports: SWEEP_FEE_LAMPORTS + 100_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } } });
  assert.equal(sweepCharityLamports(tiny), 0);
  assert.equal(sweepSolLamports(tiny), 100_000);
  // Brand-new destination receiving a small leg: charity shrinks so destination hits minimum.
  const small = sweepPlan({ charity: true, poolLamports: 400_000, destLamports: 0, holdings: { lamports: SWEEP_FEE_LAMPORTS + 400_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } } });
  assert.equal(sweepSolLamports(small), 329_600);
  assert.equal(sweepCharityLamports(small), 70_400);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(small, BH, 1), small));
  // Nothing can leave a brand-new destination rent-exempt: exact refusal, pick funded wallet.
  const impossible = sweepPlan({ charity: true, poolLamports: 400_000, destLamports: 0, holdings: { lamports: SWEEP_FEE_LAMPORTS + 100_000, usdcRaw: 0n, usdcAccount: false, ata: { kind: "absent" } } });
  assert.throws(() => buildSweepTx(impossible, BH, 1), /brand new.*rent-exempt/);
  // Normal USDC to a brand-new destination: close rent makes it rent-exempt, charity exact.
  const usdcNew = sweepPlan({ charity: true, poolLamports: 400_000, destLamports: 0, holdings: usdcHoldings(TOKEN_ACCOUNT_RENT_LAMPORTS + SWEEP_FEE_RESERVE_LAMPORTS + CLAIM_CHARITY_LAMPORTS, 5_000_000n) });
  assert.equal(sweepCharityLamports(usdcNew), CLAIM_CHARITY_LAMPORTS);
  assert.doesNotThrow(() => checkSweepTx(buildSweepTx(usdcNew, BH, 1), usdcNew));
  // Short USDC below fee + receiver rent: exact top-up disclosure, never full-USDC ready promise.
  const shortUsdc = usdcHoldings(SWEEP_FEE_LAMPORTS + TOKEN_ACCOUNT_RENT_LAMPORTS - 1, 5_000_000n);
  assert.match(claimSummary(shortUsdc, true)!.detail, /needs a little SOL added before it can claim/);
  assert.throws(() => buildSweepTx(sweepPlan({ charity: true, holdings: shortUsdc }), BH, 1), /Add a little SOL/);
});
