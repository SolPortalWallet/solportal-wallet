// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { base58Decode } from "./crypto.ts";
import {
  MARINADE_PROGRAM_ID,
  MARINADE_STATE_ADDRESS,
  MARINADE_TICKET_DISCRIMINATOR,
  XRAY_STAKE_PROGRAM_ID,
  classifyStakeState,
  claimableTicketSol,
  gradeWallet,
  marinadeTicketClaimable,
  parseClockSysvar,
  parseMarinadeTicketData,
  parseMarinadeTickets,
  parsePermanentDelegates,
  parseStakeAccountData,
  parseStakeProgramAccounts,
  permanentDelegateRows,
  withdrawableStakeSol,
  type XrayReport,
  type XrayStakeAccount,
} from "./xray.ts";
import {
  MARINADE_CLAIM_DISCRIMINATOR,
  STAKE_DEACTIVATE_TAG,
  STAKE_WITHDRAW_TAG,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  TOKEN_REVOKE_TAG,
  actionMode,
  buildActionTx,
  buildMarinadeClaimInstruction,
  buildRevokeInstruction,
  buildWithdrawStakeInstruction,
  checkActionTx,
  claimActionFor,
  marinadeReservePda,
  ownerActions,
  permanentDelegateAction,
  planActionBatches,
  revokeActionFor,
  withdrawActionFor,
  type XrayAction,
} from "./xray-actions.ts";

const U64_MAX = 18_446_744_073_709_551_615n;
const OWNER = Keypair.generate().publicKey;
const OWNER_B58 = OWNER.toBase58();
const OTHER = Keypair.generate().publicKey.toBase58();
const VOTER = Keypair.generate().publicKey.toBase58();
const CLOCK = { epoch: 800, unixTimestamp: 1_765_000_000 };
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

function stakeBytes(o: {
  tag?: number;
  staker?: string;
  withdrawer?: string;
  lockTs?: bigint;
  lockEpoch?: bigint;
  activation?: bigint;
  deactivation?: bigint;
  stake?: bigint;
}): Uint8Array {
  const data = new Uint8Array(200);
  const view = new DataView(data.buffer);
  view.setUint32(0, o.tag ?? 2, true);
  view.setBigUint64(4, 2_282_880n, true);
  data.set(base58Decode(o.staker ?? OWNER_B58), 12);
  data.set(base58Decode(o.withdrawer ?? OWNER_B58), 44);
  view.setBigInt64(76, o.lockTs ?? 0n, true);
  view.setBigUint64(84, o.lockEpoch ?? 0n, true);
  if ((o.tag ?? 2) === 2) {
    data.set(base58Decode(VOTER), 124);
    view.setBigUint64(156, o.stake ?? 1_000_000_000n, true);
    view.setBigUint64(164, o.activation ?? 700n, true);
    view.setBigUint64(172, o.deactivation ?? U64_MAX, true);
  }
  return data;
}

function stakeRow(o: Parameters<typeof stakeBytes>[0], lamports = 1_002_282_880): XrayStakeAccount {
  const row = parseStakeAccountData(Keypair.generate().publicKey.toBase58(), stakeBytes(o), lamports, OWNER_B58, CLOCK);
  assert.ok(row);
  return row;
}

function report(over: Partial<XrayReport> = {}): XrayReport {
  return {
    address: OWNER_B58,
    generatedAt: 0,
    kind: "wallet",
    score: gradeWallet({ delegates: 0, spam: 0, empty: 0 }),
    partial: false,
    notes: [],
    tokenAccounts: 0,
    delegates: [],
    spam: [],
    empty: [],
    emptyRentSol: 0,
    stats: { scannedTxs: 0, feeTxs: 0, paidTxs: 0, feesSol: 0, oldestTxAt: null, oldestIsFirst: true, busiestDay: null, mostTraded: null },
    disclaimer: "",
    ...over,
  };
}

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

describe("stake state classification", () => {
  it("classifies active, activating, deactivating and inactive", () => {
    assert.equal(classifyStakeState(2, 700n, U64_MAX, 800), "active");
    assert.equal(classifyStakeState(2, 800n, U64_MAX, 800), "activating");
    assert.equal(classifyStakeState(2, 700n, 800n, 800), "deactivating");
    assert.equal(classifyStakeState(2, 700n, 799n, 800), "inactive");
    assert.equal(classifyStakeState(2, 800n, 800n, 800), "inactive", "deactivated in its activation epoch: never effective");
    assert.equal(classifyStakeState(1, 0n, U64_MAX, 800), "inactive", "initialized, never delegated");
  });

  it("parses rows with voter, ready epoch and withdrawable flag", () => {
    const active = stakeRow({});
    assert.equal(active.state, "active");
    assert.equal(active.voter, VOTER);
    assert.equal(active.withdrawable, false);

    const cooling = stakeRow({ deactivation: 800n });
    assert.equal(cooling.state, "deactivating");
    assert.equal(cooling.epochReadyAt, 801);
    assert.equal(cooling.withdrawable, false);

    const inactive = stakeRow({ deactivation: 790n });
    assert.equal(inactive.state, "inactive");
    assert.equal(inactive.withdrawable, true);

    const initialized = stakeRow({ tag: 1 }, 2_282_880);
    assert.equal(initialized.state, "inactive");
    assert.equal(initialized.voter, undefined);
    assert.equal(initialized.withdrawable, true);
  });

  it("lockup in force (by time or epoch) blocks withdraw", () => {
    const byTime = stakeRow({ deactivation: 790n, lockTs: BigInt(CLOCK.unixTimestamp + 3600) });
    assert.equal(byTime.state, "inactive");
    assert.equal(byTime.lockup, true);
    assert.equal(byTime.lockupUntil, CLOCK.unixTimestamp + 3600);
    assert.equal(byTime.withdrawable, false);

    const byEpoch = stakeRow({ deactivation: 790n, lockEpoch: 900n });
    assert.equal(byEpoch.lockup, true);
    assert.equal(byEpoch.epochReadyAt, 900);
    assert.equal(byEpoch.withdrawable, false);

    const expired = stakeRow({ deactivation: 790n, lockTs: BigInt(CLOCK.unixTimestamp - 10), lockEpoch: 799n });
    assert.equal(expired.lockup, false);
    assert.equal(expired.withdrawable, true);
  });

  it("is not withdrawable when another wallet is the withdraw authority", () => {
    const row = stakeRow({ deactivation: 790n, withdrawer: OTHER });
    assert.equal(row.state, "inactive");
    assert.equal(row.withdrawable, false);
  });

  it("dedupes the staker and withdrawer queries and totals withdrawable SOL", () => {
    const pubkey = Keypair.generate().publicKey.toBase58();
    const entry = (bytes: Uint8Array, lamports: number, key = pubkey) => ({ pubkey: key, account: { owner: XRAY_STAKE_PROGRAM_ID, lamports, data: [b64(bytes), "base64"] } });
    const inactive = entry(stakeBytes({ deactivation: 700n }), 2_000_000_000);
    const active = entry(stakeBytes({}), 5_000_000_000, Keypair.generate().publicKey.toBase58());
    const rows = parseStakeProgramAccounts([{ result: [inactive, active] }, { result: [inactive] }], OWNER_B58, CLOCK);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.withdrawable, true, "withdrawable first");
    assert.equal(withdrawableStakeSol(rows), 2);
  });

  it("reads the Clock sysvar", () => {
    const data = new Uint8Array(40);
    const view = new DataView(data.buffer);
    view.setBigUint64(0, 123n, true);
    view.setBigInt64(8, 1_765_000_000n, true);
    view.setBigUint64(16, 800n, true);
    view.setBigUint64(24, 801n, true);
    view.setBigInt64(32, 1_765_003_600n, true);
    assert.deepEqual(parseClockSysvar(data), { epoch: 800, epochStartTimestamp: 1_765_000_000, unixTimestamp: 1_765_003_600 });
  });
});

describe("withdraw builder: only inactive, never Deactivate", () => {
  const r = report();

  it("offers Withdraw only for inactive, unlocked stake this wallet withdraws", () => {
    assert.ok(withdrawActionFor(stakeRow({ deactivation: 790n }), r, OWNER_B58));
    assert.equal(withdrawActionFor(stakeRow({}), r, OWNER_B58), null, "active");
    assert.equal(withdrawActionFor(stakeRow({ activation: 800n }), r, OWNER_B58), null, "activating");
    assert.equal(withdrawActionFor(stakeRow({ deactivation: 800n }), r, OWNER_B58), null, "deactivating");
    assert.equal(withdrawActionFor(stakeRow({ deactivation: 790n, lockEpoch: 900n }), r, OWNER_B58), null, "lockup");
    assert.equal(withdrawActionFor(stakeRow({ deactivation: 790n, withdrawer: OTHER }), r, OWNER_B58), null, "other withdrawer");
    // Forged row claiming active-but-withdrawable must still be refused.
    assert.equal(withdrawActionFor({ ...stakeRow({}), withdrawable: true }, r, OWNER_B58), null);
  });

  it("builds Withdraw(lamports) to the owner, with the owner as authority", () => {
    const ix = buildWithdrawStakeInstruction(Keypair.generate().publicKey.toBase58(), OWNER, 1_234);
    assert.equal(ix.programId.toBase58(), XRAY_STAKE_PROGRAM_ID);
    const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
    assert.equal(view.getUint32(0, true), STAKE_WITHDRAW_TAG);
    assert.equal(view.getBigUint64(4, true), 1_234n);
    assert.ok(ix.keys[1]!.pubkey.equals(OWNER));
    assert.ok(ix.keys[4]!.pubkey.equals(OWNER) && ix.keys[4]!.isSigner);
    assert.equal(ix.keys.length, 5, "no lockup custodian");
  });

  it("never produces a Deactivate instruction from any report", () => {
    const rows = [
      stakeRow({}),
      stakeRow({ activation: 800n }),
      stakeRow({ deactivation: 800n }),
      stakeRow({ deactivation: 790n }),
      stakeRow({ tag: 1 }, 2_282_880),
      stakeRow({ deactivation: 790n, lockTs: BigInt(CLOCK.unixTimestamp + 99) }),
    ];
    const { withdraws } = ownerActions(report({ stakeAccounts: rows }), OWNER_B58);
    assert.equal(withdraws.length, 2);
    const tx = buildActionTx(OWNER, withdraws, BLOCKHASH, 1);
    for (const ix of tx.instructions) {
      if (ix.programId.toBase58() !== XRAY_STAKE_PROGRAM_ID) continue;
      const tag = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getUint32(0, true);
      assert.notEqual(tag, STAKE_DEACTIVATE_TAG);
      assert.equal(tag, STAKE_WITHDRAW_TAG);
    }
    checkActionTx(tx, OWNER, withdraws);
  });

  it("checkActionTx refuses a Deactivate, a redirected withdraw and a stray transfer", () => {
    const action: XrayAction = { kind: "withdraw-stake", account: Keypair.generate().publicKey.toBase58(), lamports: 5_000, label: "Stake account" };
    const base = () => buildActionTx(OWNER, [action], BLOCKHASH, 1);

    const deactivate = base();
    const data = Buffer.alloc(4);
    data.writeUInt32LE(STAKE_DEACTIVATE_TAG, 0);
    deactivate.instructions[2] = new TransactionInstruction({ programId: new PublicKey(XRAY_STAKE_PROGRAM_ID), keys: deactivate.instructions[2]!.keys, data });
    assert.throws(() => checkActionTx(deactivate, OWNER, [action]), /never deactivates/);

    const redirected = base();
    redirected.instructions[2] = buildWithdrawStakeInstruction(action.account, OWNER, 5_000);
    redirected.instructions[2].keys[1] = { pubkey: new PublicKey(OTHER), isSigner: false, isWritable: true };
    assert.throws(() => checkActionTx(redirected, OWNER, [action]), /elsewhere/);

    const wrongAmount = base();
    wrongAmount.instructions[2] = buildWithdrawStakeInstruction(action.account, OWNER, 4_999);
    assert.throws(() => checkActionTx(wrongAmount, OWNER, [action]), /amount/);

    const stray = base();
    stray.add(new TransactionInstruction({ programId: new PublicKey("11111111111111111111111111111111"), keys: [], data: Buffer.from([2, 0, 0, 0]) }));
    assert.throws(() => checkActionTx(stray, OWNER, [action]), /SOL transfer/);
  });
});

describe("revoke builder", () => {
  const account = Keypair.generate().publicKey.toBase58();

  it("picks the right token program and only clears the delegate", () => {
    const legacy = buildRevokeInstruction(account, OWNER, "token");
    assert.equal(legacy.programId.toBase58(), TOKEN_PROGRAM);
    assert.deepEqual([...legacy.data], [TOKEN_REVOKE_TAG]);
    assert.equal(legacy.keys.length, 2);
    assert.ok(legacy.keys[1]!.pubkey.equals(OWNER) && legacy.keys[1]!.isSigner);

    const t22 = buildRevokeInstruction(account, OWNER, "token-2022");
    assert.equal(t22.programId.toBase58(), TOKEN_2022_PROGRAM);
    assert.deepEqual([...t22.data], [TOKEN_REVOKE_TAG]);
  });

  it("checkActionTx refuses a revoke sent to the wrong program or anything but Revoke", () => {
    const action: XrayAction = { kind: "revoke", account, mint: OTHER, program: "token-2022", label: "T22" };
    const ok = buildActionTx(OWNER, [action], BLOCKHASH, 1);
    checkActionTx(ok, OWNER, [action]);

    const wrongProgram = buildActionTx(OWNER, [action], BLOCKHASH, 1);
    wrongProgram.instructions[2] = buildRevokeInstruction(account, OWNER, "token");
    assert.throws(() => checkActionTx(wrongProgram, OWNER, [action]), /Unexpected token account/);

    const close = buildActionTx(OWNER, [action], BLOCKHASH, 1);
    close.instructions[2] = new TransactionInstruction({ programId: new PublicKey(TOKEN_2022_PROGRAM), keys: close.instructions[2]!.keys, data: Buffer.from([9]) });
    assert.throws(() => checkActionTx(close, OWNER, [action]), /Unexpected token instruction/);
  });

  it("packs many revokes into size-safe batches", () => {
    const actions: XrayAction[] = Array.from({ length: 25 }, () => ({ kind: "revoke", account: Keypair.generate().publicKey.toBase58(), mint: OTHER, program: "token", label: "X" }));
    const batches = planActionBatches(OWNER, actions);
    assert.ok(batches.length >= 4);
    assert.equal(batches.flat().length, 25);
    for (const batch of batches) {
      const tx = buildActionTx(OWNER, batch, BLOCKHASH, 1);
      assert.ok(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length <= 1232);
      checkActionTx(tx, OWNER, batch);
    }
  });

  it("permanent-delegate rows have no action", () => {
    const mint = Keypair.generate().publicKey.toBase58();
    const issuer = Keypair.generate().publicKey.toBase58();
    const map = parsePermanentDelegates(
      { result: { value: [{ data: { parsed: { info: { extensions: [{ extension: "permanentDelegate", state: { delegate: issuer } }] } } } }] } },
      [mint],
    )!;
    assert.equal(map.get(mint), issuer);
    const rows = permanentDelegateRows(
      [{ pubkey: account, mint, program: "token-2022", amount: 1, rawAmount: "1", decimals: 0, lamports: 0, delegate: null, delegatedAmount: 0, state: "initialized" }],
      map,
      new Map(),
    );
    assert.equal(rows.length, 1);
    assert.equal(permanentDelegateAction(rows[0]!), null);
    // A report with only permanent delegates gives the owner nothing to revoke.
    assert.equal(ownerActions(report({ permanentDelegates: rows }), OWNER_B58).revokes.length, 0);
  });
});

describe("pasted-address mode", () => {
  const delegateRow = { account: Keypair.generate().publicKey.toBase58(), mint: OTHER, symbol: "ABC", delegate: OTHER, delegatedAmount: 5, program: "token" as const };
  const ticket = { address: Keypair.generate().publicKey.toBase58(), protocol: "marinade" as const, lamports: 1_000, createdEpoch: 700, readyEpoch: 701, claimable: true };
  const r = report({ delegates: [delegateRow], stakeAccounts: [stakeRow({ deactivation: 790n })], unstakeTickets: [ticket] });

  it("has no actions with no wallet or a different wallet connected", () => {
    for (const connected of [null, OTHER]) {
      assert.equal(actionMode(r.address, connected), "read-only");
      const all = ownerActions(r, connected);
      assert.deepEqual(all, { revokes: [], withdraws: [], claims: [] });
      assert.equal(revokeActionFor(delegateRow, r, connected), null);
      assert.equal(withdrawActionFor(r.stakeAccounts![0]!, r, connected), null);
      assert.equal(claimActionFor(ticket, r, connected), null);
    }
  });

  it("has actions only when the connected wallet is the scanned address", () => {
    const all = ownerActions(r, OWNER_B58);
    assert.equal(actionMode(r.address, OWNER_B58), "owner");
    assert.equal(all.revokes.length, 1);
    assert.equal(all.withdraws.length, 1);
    assert.equal(all.claims.length, 1);
  });
});

describe("Marinade tickets", () => {
  function ticketBytes(o: { state?: string; beneficiary?: string; lamports?: bigint; created?: bigint }): Uint8Array {
    const data = new Uint8Array(88);
    data.set(MARINADE_TICKET_DISCRIMINATOR, 0);
    data.set(base58Decode(o.state ?? MARINADE_STATE_ADDRESS), 8);
    data.set(base58Decode(o.beneficiary ?? OWNER_B58), 40);
    const view = new DataView(data.buffer);
    view.setBigUint64(72, o.lamports ?? 3_000_000_000n, true);
    view.setBigUint64(80, o.created ?? 798n, true);
    return data;
  }

  it("applies Marinade's due rules (1 epoch + 30 minutes)", () => {
    const t = { lamports: 1, createdEpoch: 799 };
    assert.equal(marinadeTicketClaimable(t, 799, 99_999), false);
    assert.equal(marinadeTicketClaimable(t, 800, 60), false);
    assert.equal(marinadeTicketClaimable(t, 800, null), false);
    assert.equal(marinadeTicketClaimable(t, 800, 1_800), true);
    assert.equal(marinadeTicketClaimable(t, 801, 0), true);
    assert.equal(marinadeTicketClaimable({ lamports: 0, createdEpoch: 1 }, 900, 9_999), false);
  });

  it("parses tickets and ignores other states, other beneficiaries and used tickets", () => {
    const key = Keypair.generate().publicKey.toBase58();
    assert.equal(parseMarinadeTicketData(key, ticketBytes({}), OWNER_B58, 800, 0)?.claimable, true);
    assert.equal(parseMarinadeTicketData(key, ticketBytes({ state: OTHER }), OWNER_B58, 800, 0), null);
    assert.equal(parseMarinadeTicketData(key, ticketBytes({ beneficiary: OTHER }), OWNER_B58, 800, 0), null);
    assert.equal(parseMarinadeTicketData(key, ticketBytes({ lamports: 0n }), OWNER_B58, 800, 0), null);
    const rows = parseMarinadeTickets(
      { result: [{ pubkey: key, account: { owner: MARINADE_PROGRAM_ID, lamports: 1_500_000, data: [b64(ticketBytes({ created: 800n })), "base64"] } }] },
      OWNER_B58,
      800,
      0,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.claimable, false);
    assert.equal(claimableTicketSol(rows), 0);
  });

  it("builds claim to the owner only, with Marinade's state and reserve", () => {
    const ticket = Keypair.generate().publicKey.toBase58();
    const ix = buildMarinadeClaimInstruction(ticket, OWNER);
    assert.equal(ix.programId.toBase58(), MARINADE_PROGRAM_ID);
    assert.deepEqual([...ix.data], [...MARINADE_CLAIM_DISCRIMINATOR]);
    assert.equal(ix.keys[0]!.pubkey.toBase58(), MARINADE_STATE_ADDRESS);
    assert.ok(ix.keys[1]!.pubkey.equals(marinadeReservePda()));
    assert.ok(ix.keys[3]!.pubkey.equals(OWNER));
    const action: XrayAction = { kind: "claim-ticket", account: ticket, lamports: 1, label: "Marinade ticket" };
    const tx = buildActionTx(OWNER, [action], BLOCKHASH, 1);
    checkActionTx(tx, OWNER, [action]);
    const redirected = new Transaction({ feePayer: OWNER, blockhash: BLOCKHASH, lastValidBlockHeight: 1 });
    const bad = buildMarinadeClaimInstruction(ticket, new PublicKey(OTHER));
    redirected.add(bad);
    assert.throws(() => checkActionTx(redirected, OWNER, [action]), /elsewhere/);
  });

  it("claim only for claimable tickets", () => {
    const r = report();
    const base = { address: OTHER, protocol: "marinade" as const, lamports: 10, createdEpoch: 1, readyEpoch: 2 };
    assert.ok(claimActionFor({ ...base, claimable: true }, r, OWNER_B58));
    assert.equal(claimActionFor({ ...base, claimable: false }, r, OWNER_B58), null);
  });
});

describe("score", () => {
  it("found money never lowers the safety score", () => {
    assert.equal(gradeWallet({ delegates: 0, spam: 0, empty: 0 }).score, 100);
  });
});
