// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram Claim GRAM mainnet-gate evidence harness. TESTNET ONLY, read-only:
 * no seeds, no signing, no broadcast, no mainnet. Traces the pinned testnet
 * fee wallet's inbound fee legs back to each funding transaction's claim leg,
 * then reads each claim account's state/balance and any sweep that landed
 * back at the sender, and prints the reserve verdict (worst sweep fee x1.5
 * must fit the 0.05 GRAM reserve). Anonymous Toncenter tier: paced >1s/call.
 *
 * Usage: node scripts/tg-claim-gates.mjs trace
 */
const HOST = "https://testnet.toncenter.com";
const FEE_WALLET = "0QDB0QRydaKliXRALz8h1kKA3Ghu0RVfp--ExBpPq0HWyHWm";
const RESERVE_NANO = 50_000_000n;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params) {
  await sleep(1_100);
  const u = `${HOST}/api/v2/${path}?${new URLSearchParams(params)}`;
  const res = await fetch(u);
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  const j = await res.json();
  if (!j.ok) throw new Error(`${path}: ${j.error ?? "not ok"}`);
  return j.result;
}
const txs = (address, limit = 50) => get("getTransactions", { address, limit, archival: "true" });
const info = (address) => get("getAddressInformation", { address });
const gram = (nano) => `${(Number(nano) / 1e9).toFixed(9)} GRAM`;

const sameAccount = (a, b) =>
  typeof a === "string" && typeof b === "string" && a.length === 48 && b.length === 48 && a.slice(2, 44) === b.slice(2, 44);

async function trace() {
  const feeTxs = await txs(FEE_WALLET);
  if (feeTxs.length >= 50) throw new Error("fee-wallet page full: trace truncated, refusing verdict");
  const seals = [];
  for (const t of feeTxs) {
    const fee = BigInt(t.in_msg?.value ?? "0");
    const sender = t.in_msg?.source;
    if (!sender || fee === 0n) continue;
    // 0.5% fee on top: amount = fee * 200 (exact for the observed seals).
    seals.push({ at: new Date(t.utime * 1000).toISOString(), sender, feeNano: fee, amountNano: fee * 200n });
  }
  console.log(`fee legs found: ${seals.length}`);
  const sweepFees = [];
  const senders = [...new Set(seals.map((s) => s.sender))];
  for (const sender of senders) {
    const senderTxs = await txs(sender);
    // Bind a funding exactly: leg0 = claim placed, leg1 = pinned fee wallet
    // with fee == ceil((placed - reserve) * 0.5%). Anything else is not a seal.
    const seen = new Set();
    const fundings = senderTxs.filter((t) => {
      const outs = t.out_msgs ?? [];
      if (outs.length < 2 || !sameAccount(outs[1].destination, FEE_WALLET)) return false;
      const placed = BigInt(outs[0].value);
      const amount = placed - RESERVE_NANO;
      if (amount <= 0n) return false;
      const wantFee = (amount * 50n + 9_999n) / 10_000n;
      if (BigInt(outs[1].value) !== wantFee) return false;
      if (!seals.some((x) => x.sender === sender && x.feeNano === wantFee && Math.abs(Date.parse(x.at) / 1000 - t.utime) <= 120)) return false;
      const key = `${outs[0].destination}:${t.transaction_id?.lt}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const inbound = senderTxs.filter((t) => t.in_msg?.source && BigInt(t.in_msg.value ?? "0") > 0n);
    for (const f of fundings) {
      const [claimLeg, feeLeg] = f.out_msgs;
      const placed = BigInt(claimLeg.value);
      const claim = claimLeg.destination;
      const state = await info(claim);
      const sweepBack = inbound.find((t) => t.in_msg.source === claim && BigInt(t.transaction_id.lt) > BigInt(f.transaction_id.lt));
      let sweepFee = null;
      if (sweepBack) {
        sweepFee = placed - BigInt(sweepBack.in_msg.value);
        if (sweepFee < 0n) throw new Error(`negative sweep fee for ${claim}: top-up or mismatched sweep, refusing verdict`);
        if (BigInt(state.balance) !== 0n) throw new Error(`swept claim ${claim} residual ${state.balance}, refusing verdict`);
        sweepFees.push(sweepFee);
      }
      console.log(
        [
          new Date(f.utime * 1000).toISOString(),
          `claim=${claim}`,
          `placed=${gram(placed)}`,
          `feeLeg=${gram(BigInt(feeLeg.value))}`,
          `state=${state.state}`,
          `balance=${gram(BigInt(state.balance))}`,
          sweepBack ? `sweptBack=${gram(BigInt(sweepBack.in_msg.value))} sweepFee=${gram(sweepFee)}` : "sweptBack=none",
        ].join(" "),
      );
    }
  }
  if (sweepFees.length) {
    const worst = sweepFees.reduce((a, f) => (f > a ? f : a), 0n);
    const required = worst + worst / 2n;
    console.log(
      `reserve verdict: worst sweep fee ${gram(worst)}, x1.5 = ${gram(required)}, reserve ${gram(RESERVE_NANO)} -> ${required <= RESERVE_NANO ? "PASS" : "FAIL"}`,
    );
  } else {
    console.log("reserve verdict: no swept-back claims observed yet (unproven)");
  }
}

if (process.argv[2] === "trace") {
  await trace();
} else {
  console.error("Usage: node scripts/tg-claim-gates.mjs trace   (testnet read-only)");
  process.exit(2);
}
