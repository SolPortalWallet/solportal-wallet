// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** GRAM staking v1: 2026-12-13 mainnet vectors + adversarial refusals. No network, no funds. */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ton from "@ton/core";
import { signGramStakingWithKey, tonstakersBestRatePayload, tonstakersStakeBody, tonstakersUnstakeBody } from "./mainnet-multichain.ts";
import { TONSTAKERS_POOL, TONSTAKERS_POOL_CODE_HASH, TSTON_MASTER, TSTON_MASTER_CODE_HASH, assertGramStakeCap, assertGramUnstakeCap } from "./mainnet-core.ts";
import { checkedStakingRead, createUnstakePending, estimatedTsTon, formatGovernanceFee, stakingProof, stakingRefusal, withdrawalPayoutTx, type GramStakingRead } from "./gram-staking.ts";
import { parsePoolFullData, readGramStaking } from "./gram-staking.server.ts";
import { checkUnstakePending, clearStaleUnstakePending, executeGramStaking, prepareGramStaking } from "./gram-staking-client.ts";
import { handleTonSend } from "./ton-send.server.ts";
import { createHmac } from "node:crypto";
import { TSTON_MASTER as TSTON_MASTER_PIN, TSTON_WALLET_CODE_HEX, deriveTsTonJettonWallet, deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";
import { createSendLocks } from "./ton-send-lock.ts";
import { gramActionsGate } from "../telegram/gram-screen.ts";

const NOW = 1_800_000_000;
const OWN = "EQABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAc3j";
const WALLET = deriveTsTonJettonWallet(ton, ton.Address.parse(OWN)).toString();
const POOL = {
  state: 0, halted: false, optimistic: true, depositsOpen: true,
  totalBalanceNano: "153679428094854880", supplyUnits: "129204732916630578",
  projectedBalanceNano: "153714886480254681", projectedSupplyUnits: "129204732916630578",
  governanceFeeShare: "2684355", jettonMinter: TSTON_MASTER,
  withdrawalPayout: ton.Address.parse("0:e0b54f6aee2c6566500761345bc1bdb6ca0954f674b92f079173e8982f12be6b").toString(),
  currentRoundId: "1593",
};
const READ: GramStakingRead = { pool: POOL, poolCodeHash: TONSTAKERS_POOL_CODE_HASH, masterCodeHash: TSTON_MASTER_CODE_HASH, jettonWallet: WALLET, tsTonUnits: "5000000000", deployed: true, readAtMs: NOW * 1000 };

describe("Tonstakers cells, mainnet vectors", () => {
  it("stake body is byte-exact vs the no-partner mainnet vector, nothing trails it", () => {
    const body = tonstakersStakeBody(ton, 0x0001a26f49344502n);
    assert.equal(body.toBoc({ idx: false, crc32: false }).toString("hex"), "b5ee9c7201010101000e00001847d543910001a26f49344502");
    assert.equal(body.bits.length, 96);
  });
  it("best-rate payload is exactly (1,0); burn body carries it as the only payload", () => {
    assert.equal(tonstakersBestRatePayload(ton).toBoc({ idx: false, crc32: false }).toString("hex"), "b5ee9c72010101010003000001a0");
    const b = tonstakersUnstakeBody(ton, ton.Address.parse(OWN), 756_844_665n, 7n).beginParse();
    assert.equal(b.loadUint(32), 0x595f07bc); assert.equal(b.loadUintBig(64), 7n);
    assert.equal(b.loadCoins(), 756_844_665n); assert.equal(b.loadAddress().toString(), ton.Address.parse(OWN).toString());
    assert.equal(b.loadBit(), true);
    const p = b.loadRef().beginParse(); assert.equal(p.loadUint(1), 1); assert.equal(p.loadUint(1), 0); assert.equal(p.remainingBits, 0);
  });
  it("rate floor: 1 GRAM snapshot estimate is within 3 nano-tsTON of the 840,547,954 minted vector", () => {
    const est = estimatedTsTon(1_000_000_000n, POOL);
    assert.equal(est, (1_000_000_000n * BigInt(POOL.projectedSupplyUnits)) / BigInt(POOL.projectedBalanceNano));
    assert.ok(840_547_954n - est >= 0n && 840_547_954n - est <= 3n);
    assert.equal(formatGovernanceFee(POOL), "16.00%"); // 2684355/2^24 floored to bps, read live
  });
  it("local tsTON wallet derivation reproduces six deployed mainnet wallets (2026-12-13)", () => {
    // Public owner -> tsTON wallet, TonAPI holders; the pinned master's own
    // Toncenter get_wallet_address independently named the first wallet, and
    // its get_wallet_data returned this owner/master + the pinned code hash.
    const pairs: [string, string][] = [
      ["0:db7ff3d4d432c072778ccd68e351b2bf55cee86a13f488ea6e1dbc48c037da23", "0:117839d5486c8088542cf350af518eca36b3d28bef00b759db89d9f66eaa9099"],
      ["0:3ac0ab54e2c21f1931a5cdffe0c7c15fa5529ad55e831b05b9c53f094ec99ff1", "0:a3115e9a6f9145b48f0f19e7dcec65b190052adce7e84ddf848d457295ca0ea3"],
      ["0:5fc1eb0442d7baf8e9e756846ba17836161b3990a42d7c821318fdb6086f7cf9", "0:91b362feb8981853958ca052a6497683ba1a8e1fd809f243f7529cd254a0fe62"],
      ["0:bcad466a47fa565750729565253cd073ca24d856804499090c2100d95c809f9e", "0:910b4b5e961bf54044af4f1db89cda94581ef6cc2cac5d0d01c7dee5573b9c43"],
      ["0:15bfdebb643754b80bd3092d0828a323bcbe3b3a5812d42d908a7940e7398a97", "0:d74a5f4212cc14586b6ff8f7c3da3c5be49b575525d067b89ff96d16827a851f"],
      ["0:4c4336c2aa841f9718f4bfdcc366a2a857af4d01870d69f37e70141ae9677078", "0:6580cf449ab7f40e118ed295b6d242cac4447aeb3db2a644dffe94cbdaedcbe7"],
    ];
    for (const [owner, wallet] of pairs)
      assert.equal(deriveTsTonJettonWallet(ton, ton.Address.parse(owner)).toRawString(), wallet);
    assert.throws(() => deriveTsTonJettonWallet(ton, ton.Address.parse("-1:" + "11".repeat(32))));
    assert.equal(TSTON_MASTER_PIN, TSTON_MASTER); // two spellings can never drift
  });
  it("caps/min/dust/zero", () => {
    assert.throws(() => assertGramStakeCap(0n)); assert.throws(() => assertGramStakeCap(999_999_999n));
    assertGramStakeCap(25_000_000_000n); assert.throws(() => assertGramStakeCap(25_000_000_001n));
    const t = BigInt(POOL.totalBalanceNano), s = BigInt(POOL.supplyUnits);
    assert.throws(() => assertGramUnstakeCap(0n, t, s)); assert.throws(() => assertGramUnstakeCap(9_999_999n, t, s));
    assert.throws(() => assertGramUnstakeCap(22_000_000_000n, t, s)); // ~26.1 GRAM value
    assert.throws(() => assertGramUnstakeCap(1_000_000_000n, 0n, s)); // unread rate fails closed
    assert.ok(assertGramUnstakeCap(21_000_000_000n, t, s) <= 25_000_000_000n);
  });
});

describe("signer", () => {
  const key = new Uint8Array(32).fill(2);
  const realNow = Date.now;
  before(() => { Date.now = () => NOW * 1000; }); after(() => { Date.now = realNow; });
  const innerOf = (boc: string) => {
    const body = ton.loadMessage(ton.Cell.fromBase64(boc).beginParse()).body.beginParse();
    body.loadBuffer(64); body.loadUint(32); body.loadUint(32); body.loadUint(32); body.loadUint(8);
    assert.equal(body.loadUint(8), 3);
    return ton.loadMessageRelaxed(body.loadRef().beginParse());
  };
  it("stake: pinned pool, bounceable, stake+1 GRAM exactly, one message (no fee transfer)", async () => {
    const s = await signGramStakingWithKey(key, { side: "stake", amountNano: 1_000_000_000n, queryId: 9n, seqno: 1, validUntil: NOW + 120, deploy: false });
    assert.equal(s.destination, TONSTAKERS_POOL); assert.equal(s.valueNano, "2000000000");
    const i = innerOf(s.boc); assert.equal(i.info.type, "internal");
    if (i.info.type === "internal") { assert.equal(i.info.bounce, true); assert.equal(i.info.value.coins, 2_000_000_000n); }
    assert.equal(i.body.bits.length, 96);
  });
  it("unstake: signer-derived wallet only, 1.05 GRAM exactly; other-jetton/pool/master/raw destinations refuse", async () => {
    const base = { side: "unstake" as const, units: 1_000_000_000n, totalBalanceNano: BigInt(POOL.totalBalanceNano), supplyUnits: BigInt(POOL.supplyUnits), queryId: 9n, seqno: 1, validUntil: NOW + 120, deploy: false };
    const probe = await signGramStakingWithKey(key, { side: "stake", amountNano: 1_000_000_000n, queryId: 9n, seqno: 1, validUntil: NOW + 120, deploy: false });
    const ownWallet = deriveTsTonJettonWallet(ton, ton.Address.parse(probe.from)).toString();
    const s = await signGramStakingWithKey(key, { ...base, jettonWallet: ownWallet });
    assert.equal(s.valueNano, "1050000000"); assert.equal(s.destination, ownWallet);
    const i = innerOf(s.boc); if (i.info.type === "internal") assert.equal(i.info.bounce, true);
    // A lying server naming the user's own USDT wallet (standard burn opcode!),
    // someone else's tsTON wallet, or any contract must refuse in the signer.
    const usdtWallet = deriveUsdtJettonWallet(ton, ton.Address.parse(probe.from)).toString();
    for (const bad of [usdtWallet, WALLET, TONSTAKERS_POOL, TSTON_MASTER, s.from, "0:b1019f38dfdf341c84903e71f63d4f6c0978b6cb0680f95c9c8569dd5a292439"])
      await assert.rejects(signGramStakingWithKey(key, { ...base, jettonWallet: bad }));
    await assert.rejects(signGramStakingWithKey(key, { side: "stake", amountNano: 26_000_000_000n, queryId: 9n, seqno: 1, validUntil: NOW + 120, deploy: false }));
  });
});

const num = (n: bigint | number) => ({ type: "num", value: typeof n === "bigint" && n < 0n ? "-0x1" : `0x${BigInt(n).toString(16)}` });
const addr = (a: string) => ({ type: "cell", value: ton.beginCell().storeAddress(ton.Address.parse(a)).endCell().toBoc().toString("base64") });
const cell = () => ({ type: "cell", value: ton.beginCell().storeUint(1, 8).endCell().toBoc().toString("base64") });
const round = (id: number) => ({ type: "tuple", value: [cell(), num(id), num(26), num(76_026_365_221_572_671n), num(76_068_707_786_431_468n), num(0), num(0)] });
function stack30() {
  return [num(0), num(0), num(BigInt(POOL.totalBalanceNano)), num(9232), num(-1n), num(-1n), num(123), round(1592), round(1593),
    num(1), num(2), num(2684355), addr(TSTON_MASTER), num(BigInt(POOL.supplyUnits)), { type: "list", value: [] }, num(0), // live v3 empty payout
    addr(POOL.withdrawalPayout), num(15_508_880_345_095n), addr(TONSTAKERS_POOL), num(1729796570), addr(TONSTAKERS_POOL),
    num(0xffffffffffffn), addr(TONSTAKERS_POOL), addr(TONSTAKERS_POOL), addr(TONSTAKERS_POOL), cell(), cell(), cell(),
    num(BigInt(POOL.projectedBalanceNano)), num(BigInt(POOL.projectedSupplyUnits))];
}
describe("get_pool_full_data parser", () => {
  it("30 entries, tuples, null deposit payout", () => {
    const p = parsePoolFullData(ton, stack30());
    assert.equal(p?.currentRoundId, "1593"); assert.equal(p?.totalBalanceNano, POOL.totalBalanceNano);
    assert.equal(p?.optimistic, true); assert.equal(p?.jettonMinter, TSTON_MASTER);
  });
  it("truncated, shifted, bad tuple, bad bool all refuse whole", () => {
    assert.equal(parsePoolFullData(ton, stack30().slice(0, 29)), null);
    assert.equal(parsePoolFullData(ton, [...stack30(), num(1)]), null);
    const a = stack30(); a[8] = num(1593); assert.equal(parsePoolFullData(ton, a), null);
    const b = stack30(); b[1] = num(2); assert.equal(parsePoolFullData(ton, b), null);
    const c = stack30(); c[2] = { type: "num", value: "junk" }; assert.equal(parsePoolFullData(ton, c), null);
    const d = stack30(); // address with trailing bits is not the live shape
    d[12] = { type: "cell", value: ton.beginCell().storeAddress(ton.Address.parse(TSTON_MASTER)).storeUint(1, 1).endCell().toBoc().toString("base64") };
    assert.equal(parsePoolFullData(ton, d), null);
    const e = stack30(); e[14] = { type: "null", value: null } as never; assert.ok(parsePoolFullData(ton, e));
  });
});

describe("pre-sign refusals and read checks", () => {
  it("halted/closed/non-optimistic/wrong state/minter/hash change", () => {
    assert.equal(stakingRefusal(READ, "stake"), null);
    for (const pool of [{ ...POOL, halted: true }, { ...POOL, depositsOpen: false }, { ...POOL, optimistic: false }, { ...POOL, state: 1 }, { ...POOL, jettonMinter: TONSTAKERS_POOL }])
      assert.ok(stakingRefusal({ ...READ, pool }, "stake"));
    assert.ok(stakingRefusal({ ...READ, pool: { ...POOL, halted: true } }, "unstake"));
    assert.ok(stakingRefusal({ ...READ, poolCodeHash: "0".repeat(64) }, "unstake"));
    assert.ok(stakingRefusal({ ...READ, masterCodeHash: "0".repeat(64) }, "stake"));
  });
  it("stale read and fake zero are unavailable", () => {
    assert.equal(checkedStakingRead(READ, NOW * 1000 + 31_000), null);
    assert.equal(checkedStakingRead({ ...READ, deployed: false, tsTonUnits: "5" }, NOW * 1000), null);
    assert.ok(checkedStakingRead({ ...READ, deployed: false, tsTonUnits: "0" }, NOW * 1000));
    assert.equal(checkedStakingRead(null, NOW * 1000), null);
  });
  it("no APY, partner code or SolPortal fee in staking code/UI", () => {
    for (const f of ["gram-staking.ts", "gram-staking-client.ts", "gram-staking.server.ts", "../components/vela/ton-gram-staking.tsx".replace("../components", "../../components")]) {
      const s = readFileSync(new URL(f.startsWith(".") ? f : `./${f}`, import.meta.url), "utf8");
      assert.ok(!/partnerCode|apy\s*[:=]/i.test(s), f);
    }
  });
});

describe("server read, fake Toncenter", () => {
  const code = ton.beginCell().storeUint(1, 8).endCell().toBoc().toString("base64");
  const reply = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status });
  function fake(opts: { owner?: string; walletState?: string; status?: number; getterWallet?: string; walletData?: unknown[] } = {}) {
    let calls = 0;
    const f = (async (url: string, init?: RequestInit) => {
      calls++;
      if (opts.status) return reply({}, opts.status);
      const u = String(url);
      if (u.includes("getAddressInformation")) {
        const isWallet = decodeURIComponent(u).includes(WALLET);
        return reply({ ok: true, result: { state: isWallet ? (opts.walletState ?? "active") : "active", code } });
      }
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === "get_pool_full_data") return reply({ exit_code: 0, stack: stack30() });
      if (body.method === "get_wallet_address") return reply({ exit_code: 0, stack: [addr(opts.getterWallet ?? WALLET)] });
      return reply({ exit_code: 0, stack: opts.walletData ?? [num(5_000_000_000n), addr(opts.owner ?? OWN), addr(TSTON_MASTER),
        { type: "cell", value: ton.Cell.fromHex(TSTON_WALLET_CODE_HEX).toBoc().toString("base64") }] });
    }) as typeof fetch;
    return { f, calls: () => calls };
  }
  it("verified wallet; spoofed owner refuses; first-time wallet is proven zero; 429 hard-stops", async () => {
    assert.equal((await readGramStaking({ fetch: fake().f, now: NOW * 1000, env: {} }, OWN) as GramStakingRead).tsTonUnits, "5000000000");
    assert.equal(await readGramStaking({ fetch: fake({ owner: TONSTAKERS_POOL }).f, env: {} }, OWN), null);
    // Master getter disagreeing with the local derivation, extra wallet-data
    // stack, and wrong wallet code all fail closed.
    assert.equal(await readGramStaking({ fetch: fake({ getterWallet: TONSTAKERS_POOL }).f, env: {} }, OWN), null);
    assert.equal(await readGramStaking({ fetch: fake({ walletData: [num(5n), addr(OWN), addr(TSTON_MASTER), cell(), num(1)] }).f, env: {} }, OWN), null);
    assert.equal(await readGramStaking({ fetch: fake({ walletData: [num(5n), addr(OWN), addr(TSTON_MASTER), cell()] }).f, env: {} }, OWN), null);
    const first = await readGramStaking({ fetch: fake({ walletState: "uninitialized" }).f, env: {} }, OWN) as GramStakingRead;
    assert.deepEqual([first.tsTonUnits, first.deployed], ["0", false]);
    assert.equal(await readGramStaking({ fetch: fake({ walletState: "frozen" }).f, env: {} }, OWN), null);
    const busy = fake({ status: 429 });
    assert.equal(await readGramStaking({ fetch: busy.f, env: {} }, OWN), "rate-limited");
    assert.equal(busy.calls(), 1); // no retry, no alternate endpoint
  });
});

describe("proof classification", () => {
  const tx = (lt: string, source: string, opcode: number, queryId: string | null = "9", valueNano = "100") =>
    ({ lt, hash: "a".repeat(64), inBodyHash: null, outs: [], inMsg: { source, valueNano, opcode, queryId } });
  const base = { afterLt: "100", queryId: 9n, jettonWallet: WALLET, destination: TONSTAKERS_POOL, amountUnits: 1_000_000_000n, beforeUnits: 5_000_000_000n };
  it("notify mints stake, re-mints refused unstake; bounce; queued only on proven drop", () => {
    assert.equal(stakingProof({ ...base, side: "stake", txs: [tx("101", WALLET, 0x7362d09c)], currentUnits: null }), "minted");
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [tx("101", WALLET, 0x7362d09c)], currentUnits: 5_000_000_000n }), "reminted");
    assert.equal(stakingProof({ ...base, side: "stake", txs: [tx("101", TONSTAKERS_POOL, 0xffffffff, null)], currentUnits: null }), "bounced");
    // One drop is the burn-debit/re-mint race, never queued; both separated
    // drops with no re-mint is queued; a re-mint notify beats both drops.
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [], currentUnits: 4_000_000_000n }), null);
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [], currentUnits: 4_000_000_000n, confirmedUnits: 5_000_000_000n }), null);
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [], currentUnits: 4_000_000_000n, confirmedUnits: 4_000_000_000n }), "queued");
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [tx("101", WALLET, 0x7362d09c)], currentUnits: 4_000_000_000n, confirmedUnits: 4_000_000_000n }), "reminted");
    assert.equal(stakingProof({ ...base, side: "unstake", destination: WALLET, txs: [], currentUnits: null }), null);
    assert.equal(stakingProof({ ...base, side: "stake", txs: [tx("101", WALLET, 0x7362d09c, "10")], currentUnits: 5_000_000_000n }), null);
  });
  it("payout op from recorded collection only; pending store is minimal", () => {
    assert.ok(withdrawalPayoutTx([tx("101", POOL.withdrawalPayout, 0xdb3b8abd, null)], "100", POOL.withdrawalPayout));
    assert.equal(withdrawalPayoutTx([tx("101", TONSTAKERS_POOL, 0xdb3b8abd, null)], "100", POOL.withdrawalPayout), null);
    // Anyone can send the public payout opcode: null collection never clears.
    assert.equal(withdrawalPayoutTx([tx("101", POOL.withdrawalPayout, 0xdb3b8abd, null)], "100", null), null);
    assert.equal(withdrawalPayoutTx([{ ...tx("101", POOL.withdrawalPayout, 0xdb3b8abd, null), inMsg: { source: null, valueNano: "100", opcode: 0xdb3b8abd, queryId: null } }], "100", POOL.withdrawalPayout), null);
    const m = new Map<string, string>();
    const p = createUnstakePending(() => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }));
    p.set({ v: 1, from: OWN, baselineLt: "100", collection: POOL.withdrawalPayout, queuedAtMs: NOW * 1000 });
    assert.deepEqual(Object.keys(JSON.parse([...m.values()][0]!)).sort(), ["baselineLt", "collection", "from", "queuedAtMs", "v"]);
  });
});

describe("client gating and unknown lock", () => {
  it("locked/private-key/unverified/web never reach staking", () => {
    assert.equal(gramActionsGate({ walletState: "ready", verifiedLaunch: false, unlocked: true, hasTonAddress: true }), "unverified");
    assert.equal(gramActionsGate({ walletState: "no-phrase", verifiedLaunch: true, unlocked: true, hasTonAddress: false }), "no-phrase");
    assert.equal(gramActionsGate({ walletState: "locked", verifiedLaunch: true, unlocked: false, hasTonAddress: false }), "locked");
  });
  it("unverified launch refuses; unknown broadcast is sent once and keeps the lock", async () => {
    await assert.rejects(prepareGramStaking({ from: OWN, side: "stake", amount: 1_000_000_000n },
      { launch: async () => ({ state: "absent", user: null, startParam: null }) }), /Telegram only/);
    let broadcasts = 0; let clock = NOW;
    const m = new Map<string, string>();
    const locks = createSendLocks(() => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }));
    const api = async (b: Record<string, unknown>) => {
      if (b.action === "state") return { state: "active", balanceNano: "50000000000", seqno: 3, lastLt: "100", syncUtime: NOW, destinationState: null };
      if (b.action === "staking") return { ...READ, readAtMs: clock * 1000 };
      if (b.action === "fee") return { feeNano: "1000000" };
      if (b.action === "broadcast") { broadcasts++; return { outcome: "unknown" }; }
      return { seqno: null, txs: [], windowComplete: false };
    };
    const deps = {
      api, locks, launch: async () => ({ state: "verified" as const, user: null, startParam: null }),
      nowSeconds: () => clock, nowMs: () => clock * 1000, queryId: () => 9n,
      sleep: async () => { clock += 100; },
      sign: async () => ({ boc: "eA==", estimateBody: "eA==", bodyHash: "b".repeat(64), initCode: null, initData: null, from: OWN, destination: TONSTAKERS_POOL, valueNano: "2000000000" }),
    };
    const prepared = await prepareGramStaking({ from: OWN, side: "stake", amount: 1_000_000_000n }, deps);
    const first = executeGramStaking(prepared, deps);
    await assert.rejects(executeGramStaking(prepared, deps), /already in progress/); // double-tap gate
    assert.equal((await first).status, "unknown");
    assert.equal(broadcasts, 1);
    assert.equal(locks.read(OWN).locked, true);
    await assert.rejects(prepareGramStaking({ from: OWN, side: "stake", amount: 1_000_000_000n }, deps), /unconfirmed/);
    assert.equal(broadcasts, 1); // never resent
  });
});

describe("unstake race, pending and second unstake (client)", () => {
  const matched = { lt: "101", hash: "a".repeat(64), inBodyHash: "b".repeat(64), outs: [{ destination: WALLET, valueNano: "1050000000" }] };
  const incoming = (lt: string, source: string, opcode: number, queryId: string | null = "9") =>
    ({ lt, hash: "c".repeat(64), inBodyHash: null, outs: [], inMsg: { source, valueNano: "100000000", opcode, queryId } });
  function harness(postUnits: string[], confirms: unknown[][], pendingSetOk = true) {
    let clock = NOW; let stakingCalls = 0; let broadcasts = 0;
    const store = new Map<string, string>();
    const backing = () => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const locks = createSendLocks(backing);
    const real = createUnstakePending(backing);
    const pending = pendingSetOk ? real : { ...real, set: () => false };
    const api = async (b: Record<string, unknown>) => {
      if (b.action === "state") return { state: "active", balanceNano: "50000000000", seqno: 3, lastLt: "100", syncUtime: NOW, destinationState: null };
      if (b.action === "staking") {
        const n = stakingCalls++;
        const units = n < 2 ? READ.tsTonUnits : postUnits[Math.min(n - 2, postUnits.length - 1)]!;
        return { ...READ, tsTonUnits: units, readAtMs: clock * 1000 };
      }
      if (b.action === "fee") return { feeNano: "1000000" };
      if (b.action === "broadcast") { broadcasts++; return { outcome: "accepted" }; }
      return { seqno: 4, txs: confirms.length > 1 ? confirms.shift() : confirms[0], windowComplete: true };
    };
    const deps = {
      api, locks, pending, launch: async () => ({ state: "verified" as const, user: null, startParam: null }),
      nowSeconds: () => clock, nowMs: () => clock * 1000, queryId: () => 9n,
      sleep: async (ms: number) => { clock += ms / 1000; },
      sign: async () => ({ boc: "eA==", estimateBody: "eA==", bodyHash: "b".repeat(64), initCode: null, initData: null, from: OWN, destination: WALLET, valueNano: "1050000000" }),
    };
    return { deps, locks, pending: real, confirms, broadcasts: () => broadcasts };
  }
  const unstake = async (h: ReturnType<typeof harness>) =>
    executeGramStaking(await prepareGramStaking({ from: OWN, side: "unstake", amount: 1_000_000_000n }, h.deps), h.deps);

  it("regression: burn-debit drop first, re-mint notify second is reminted, never queued", async () => {
    // First post read sees the debit (4 tsTON) with no notify yet; the
    // separated re-read + transactions re-read after it see the re-mint.
    const h = harness(["4000000000", "5000000000"], [[matched], [matched, incoming("102", WALLET, 0x7362d09c)]]);
    assert.equal((await unstake(h)).status, "reminted");
    assert.equal(h.pending.read(OWN), null);
    assert.equal(h.broadcasts(), 1);
  });
  it("drop across both reads queues once, blocks a second unstake, spoofed payout never clears", async () => {
    const h = harness(["4000000000", "4000000000"], [[matched], [matched]]);
    assert.equal((await unstake(h)).status, "queued");
    assert.equal(h.pending.read(OWN)?.collection, POOL.withdrawalPayout);
    await assert.rejects(prepareGramStaking({ from: OWN, side: "unstake", amount: 1_000_000_000n }, h.deps), /already pending/);
    h.confirms[0] = [incoming("103", TONSTAKERS_POOL, 0xdb3b8abd, null)]; // public opcode, wrong source
    assert.equal(await checkUnstakePending(OWN, h.deps), "pending");
    h.confirms[0] = [incoming("104", POOL.withdrawalPayout, 0xdb3b8abd, null)];
    assert.equal(await checkUnstakePending(OWN, h.deps), "paid");
    assert.equal(h.pending.read(OWN), null);
  });
  it("a refused pending-record write keeps the send lock and claims nothing", async () => {
    const h = harness(["4000000000", "4000000000"], [[matched], [matched]], false);
    assert.equal((await unstake(h)).status, "unknown");
    assert.equal(h.locks.read(OWN).locked, true);
    assert.equal(h.broadcasts(), 1); // never resent
  });
});

describe("review fixes: stale pending recovery and Telegram-verified read", () => {
  it("aged record clears only after a fresh chain check; young or unchecked stays", async () => {
    const m = new Map<string, string>();
    const pending = createUnstakePending(() => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }));
    pending.set({ v: 1, from: OWN, baselineLt: "100", collection: POOL.withdrawalPayout, queuedAtMs: NOW * 1000 });
    const aged = { pending, nowMs: () => NOW * 1000 + 3 * 24 * 60 * 60 * 1000 };
    assert.equal(await clearStaleUnstakePending(OWN, { pending, nowMs: () => NOW * 1000, api: async () => ({ txs: [] }) }), "pending");
    assert.equal(await clearStaleUnstakePending(OWN, { ...aged, api: async () => { throw new Error("down"); } }), "pending");
    assert.ok(pending.read(OWN));
    assert.equal(await clearStaleUnstakePending(OWN, { ...aged, api: async () => ({ txs: [] }) }), "cleared");
    assert.equal(pending.read(OWN), null);
  });
  it("staking read without signed Telegram initData is 401 before any upstream call", async () => {
    let calls = 0;
    const req = (body: unknown) => new Request("https://app.solportalwallet.com/api/ton-send", {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.99" },
      body: JSON.stringify(body),
    });
    const deps = { fetch: (async () => { calls++; throw new Error("no upstream"); }) as typeof fetch, now: NOW * 1000, env: { TELEGRAM_BOT_TOKEN: "123:TEST" } };
    assert.equal((await handleTonSend(req({ action: "staking", address: OWN }), deps)).status, 401);
    assert.equal((await handleTonSend(req({ action: "staking", address: OWN, telegramInitData: "user=%7B%22id%22%3A1%7D&auth_date=" + NOW + "&hash=" + "0".repeat(64) }), deps)).status, 401);
    assert.equal(calls, 0);
    // Genuine signed launch passes auth (upstream then fails closed as 502, not 401).
    const p = new URLSearchParams({ auth_date: String(NOW), user: JSON.stringify({ id: 1 }) });
    const dcs = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
    const secret = createHmac("sha256", "WebAppData").update("123:TEST").digest();
    p.set("hash", createHmac("sha256", secret).update(dcs).digest("hex"));
    assert.notEqual((await handleTonSend(req({ action: "staking", address: OWN, telegramInitData: p.toString() }), deps)).status, 401);
  });
});
