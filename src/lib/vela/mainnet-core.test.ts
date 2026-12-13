// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { base58Encode } from "@/lib/vela/crypto";
import {
  percentSendLamports,
  CAP_LAMPORTS,
  SEND_CAP_LAMPORTS,
  MAINNET_SEND_CAP_SOL,
  OVER_SEND_CAP_MESSAGE,
  MAINNET_ACK_KEY,
  MAINNET_TERMS_KEY,
  MAINNET_BETA_CAP_SOL,
  MAINNET_VAULT_KEY,
  OVER_CAP_MESSAGE,
  RENT_EXEMPT_MIN_LAMPORTS,
  QUIZ_OPTIONS,
  QUIZ_QUESTIONS,
  WrongPasswordError,
  buildPhraseQuiz,
  checkPassword,
  checkSend,
  lamportsToInput,
  leavesDust,
  remainingAfterSend,
  SWIPE_CONFIRM_AT,
  swipeConfirms,
  swipeProgress,
  overCap,
  parseSolToLamports,
  parseVaultRecord,
  quizPickCorrect,
  quizWrongMessage,
  secureRandomInt,
  removeConfirmed,
  sendAllLamports,
  validateRecipient,
} from "@/lib/vela/mainnet-core";
import { createVaultRecord, parseImport, unlockVaultRecord } from "@/lib/vela/mainnet-vault";

// Standard BIP39 test vector; m/44'/501'/0'/0' address cross-checked in extension/test/keys.test.ts.
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FAST = 1000; // PBKDF2 iterations for speed in tests; the app uses the 600k default.

test("mainnet: vault storage key is frozen (changing it would orphan users' wallets)", () => {
  assert.equal(MAINNET_VAULT_KEY, "solportal.mainnet.vault.v1");
  assert.equal(MAINNET_ACK_KEY, "solportal.mainnet.ack.v1");
  assert.equal(MAINNET_TERMS_KEY, "solportal.mainnet.terms.v1");
});

test("mainnet: vault never stores the secret in plaintext and round-trips (mnemonic)", async () => {
  const { record, keypair } = await createVaultRecord({ kind: "mnemonic", phrase: PHRASE }, "correct horse", FAST);
  const raw = JSON.stringify(record);
  assert.ok(!raw.includes("abandon"), "phrase must not appear in storage");
  assert.equal(record.v, 1);
  assert.equal(record.kind, "mnemonic");
  assert.equal(record.address, keypair.publicKey.toBase58());
  const parsed = parseVaultRecord(raw);
  assert.ok(parsed);
  const again = await unlockVaultRecord(parsed, "correct horse");
  assert.equal(again.publicKey.toBase58(), record.address);
});

test("mainnet: default vault uses the extension's 600k PBKDF2", async () => {
  const { record } = await createVaultRecord({ kind: "mnemonic", phrase: PHRASE }, "correct horse");
  assert.equal(record.blob.iterations, 600_000);
  assert.equal(record.blob.kdf, "PBKDF2-SHA256");
});

test("mainnet: wrong password is rejected; a vault whose address was swapped is refused", async () => {
  const { record } = await createVaultRecord({ kind: "mnemonic", phrase: PHRASE }, "correct horse", FAST);
  await assert.rejects(() => unlockVaultRecord(record, "wrong password"), WrongPasswordError);
  const swapped = { ...record, address: Keypair.generate().publicKey.toBase58() };
  await assert.rejects(() => unlockVaultRecord(swapped, "correct horse"), /doesn't match/);
});

test("mainnet: password rules (new passwords min 12, must match; existing 8+ still unlock)", async () => {
  assert.match(checkPassword("short", "short") ?? "", /at least 12/);
  assert.match(checkPassword("elevenchars", "elevenchars") ?? "", /at least 12/, "M4: 12+ for new passwords");
  assert.equal(checkPassword("twelve-chars", "twelve-chars"), null);
  assert.match(checkPassword("long-enough-1", "different-12") ?? "", /match/);
  assert.equal(checkPassword("long-enough-1", "long-enough-1"), null);
  await assert.rejects(() => createVaultRecord({ kind: "mnemonic", phrase: PHRASE }, "short", FAST), /at least 8/);
});

test("mainnet: import detects phrase vs base58 key and rejects junk", async () => {
  assert.deepEqual(parseImport(`  ${PHRASE.toUpperCase()}  `), { kind: "mnemonic", phrase: PHRASE });
  const kp = Keypair.generate();
  const b58 = base58Encode(kp.secretKey);
  const secret = parseImport(b58);
  assert.equal(secret.kind, "secretKey");
  const { record } = await createVaultRecord(secret, "correct horse", FAST);
  assert.equal(record.address, kp.publicKey.toBase58());
  assert.throws(() => parseImport(""), /Paste/);
  assert.throws(() => parseImport(PHRASE.replace("about", "abandon")), /isn't valid/);
  assert.throws(() => parseImport("one two three"), /12 or 24/);
  assert.throws(() => parseImport("notbase58!!"), /base58/);
});

test("mainnet: unknown stored formats are not parsed (and the caller never deletes them)", () => {
  assert.equal(parseVaultRecord(null), null);
  assert.equal(parseVaultRecord("not json"), null);
  assert.equal(parseVaultRecord(JSON.stringify({ v: 2, foo: 1 })), null);
});

test("mainnet: typed confirmation for removal", () => {
  assert.equal(removeConfirmed("REMOVE"), true);
  assert.equal(removeConfirmed(" REMOVE "), true);
  assert.equal(removeConfirmed("remove"), false);
  assert.equal(removeConfirmed(""), false);
});

test("mainnet: address validation", () => {
  const me = Keypair.generate().publicKey.toBase58();
  const other = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(validateRecipient(` ${other} `, me), { ok: true, address: other });
  assert.equal(validateRecipient("11111111111111111111111111111111").ok, true); // System Program is a valid key
  assert.equal(validateRecipient("").ok, false);
  assert.equal(validateRecipient("hello").ok, false);
  assert.equal(validateRecipient(other.slice(0, -1) + "0").ok, false); // 0 isn't base58
  assert.equal(validateRecipient(other + other).ok, false); // too long
  assert.equal(validateRecipient("0x52908400098527886E0F7030069857D2E4169EE7").ok, false); // EVM address
  const self = validateRecipient(me, me);
  assert.equal(self.ok, false);
  assert.match(self.ok ? "" : self.error, /own address/);
});

test("mainnet: amount parsing has no float drift", () => {
  assert.equal(parseSolToLamports("0.0025"), 2_500_000);
  assert.equal(parseSolToLamports("0.1"), 100_000_000);
  assert.equal(parseSolToLamports("1"), 1_000_000_000);
  assert.equal(parseSolToLamports(".5"), 500_000_000);
  assert.equal(parseSolToLamports("0.000000001"), 1);
  assert.equal(parseSolToLamports("0.0000000001"), null);
  assert.equal(parseSolToLamports(""), null);
  assert.equal(parseSolToLamports("1.2.3"), null);
  assert.equal(parseSolToLamports("-1"), null);
  assert.equal(lamportsToInput(2_500_000), "0.0025");
  assert.equal(lamportsToInput(1_000_000_000), "1");
});

test("mainnet: 1 SOL beta send cap (general / dApp cap stays 0.5)", () => {
  assert.equal(MAINNET_SEND_CAP_SOL, 1);
  assert.equal(SEND_CAP_LAMPORTS, 1_000_000_000);
  assert.equal(MAINNET_BETA_CAP_SOL, 0.5);
  assert.equal(CAP_LAMPORTS, 500_000_000);
  assert.equal(overCap(1_000_000_000), false);
  assert.equal(overCap(1_000_000_001), true);
  const base = { balanceLamports: 10_000_000_000, feeLamports: 5000, recipientExists: true, rentMinLamports: RENT_EXEMPT_MIN_LAMPORTS };
  assert.deepEqual(checkSend({ ...base, amountLamports: 1_000_000_000 }), { ok: true });
  // 0.6 SOL was over the old 0.5 cap; it is a normal send now.
  assert.deepEqual(checkSend({ ...base, amountLamports: 600_000_000 }), { ok: true });
  const over = checkSend({ ...base, amountLamports: parseSolToLamports("1.0000001") });
  assert.equal(over.ok, false);
  assert.equal(over.ok ? "" : over.reason, OVER_SEND_CAP_MESSAGE);
  assert.equal(OVER_SEND_CAP_MESSAGE, "Over the beta send limit (1 SOL)");
  assert.equal(OVER_CAP_MESSAGE, "Over the beta limit (0.5 SOL)");
  // Send all never exceeds the send cap
  assert.equal(sendAllLamports(10_000_000_000, 5000), SEND_CAP_LAMPORTS);
});

test("mainnet: rent checks for a new recipient and for what's left behind", () => {
  const rent = RENT_EXEMPT_MIN_LAMPORTS;
  const base = { balanceLamports: 2_500_000, feeLamports: 5000, rentMinLamports: rent };
  // New account below rent: blocked
  const small = checkSend({ ...base, amountLamports: rent - 1, recipientExists: false });
  assert.equal(small.ok, false);
  assert.match(small.ok ? "" : small.reason, /never held SOL/);
  // Same amount to an existing account: fine
  assert.deepEqual(checkSend({ ...base, amountLamports: 500_000, recipientExists: true }), { ok: true });
  // Exactly rent to a new account: fine
  assert.deepEqual(checkSend({ ...base, amountLamports: rent, recipientExists: false }), { ok: true });
  // Leaving dust below rent in this wallet: blocked
  const dust = checkSend({ ...base, amountLamports: 2_200_000, recipientExists: true });
  assert.equal(dust.ok, false);
  assert.match(dust.ok ? "" : dust.reason, /keep an account open/);
  // Send all (balance - fee, leaves 0): allowed
  assert.deepEqual(checkSend({ ...base, amountLamports: sendAllLamports(2_500_000, 5000), recipientExists: true }), { ok: true });
  // A partial send leaving exactly the rent minimum: allowed
  const keepRent = 2_500_000 - 5000 - rent;
  assert.deepEqual(checkSend({ ...base, amountLamports: keepRent, recipientExists: true }), { ok: true });
  // One lamport more leaves rent - 1: blocked
  assert.equal(checkSend({ ...base, amountLamports: keepRent + 1, recipientExists: true }).ok, false);
  // Not enough for amount + fee
  const broke = checkSend({ ...base, amountLamports: 2_500_000, recipientExists: true });
  assert.match(broke.ok ? "" : broke.reason, /Not enough SOL/);
  // Empty / unloaded
  assert.equal(checkSend({ ...base, amountLamports: null, recipientExists: true }).ok, false);
  assert.equal(checkSend({ ...base, balanceLamports: null, amountLamports: 1000, recipientExists: true }).ok, false);
  assert.equal(sendAllLamports(1000, 5000), 0);
});

test("mainnet: Send all empties the wallet to exactly 0 (no rent reserve)", () => {
  const rent = RENT_EXEMPT_MIN_LAMPORTS;
  // Joe's case: after Send all, 0.00065024 SOL must not stay behind.
  for (const balance of [2_500_000, 650_240 + 5000, rent + 5000, 123_456_789, 500_005_000]) {
    const amt = sendAllLamports(balance, 5000);
    assert.equal(amt, balance - 5000);
    assert.equal(remainingAfterSend(balance, amt, 5000), 0);
    assert.deepEqual(checkSend({ amountLamports: amt, balanceLamports: balance, feeLamports: 5000, recipientExists: true, rentMinLamports: rent }), { ok: true });
  }
  // Uses the real fee it is given, not a fixed one
  assert.equal(sendAllLamports(1_000_000, 10_000), 990_000);
  assert.equal(remainingAfterSend(1_000_000, 990_000, 10_000), 0);
  // Exactly 0 remaining is not dust; 1 lamport up to rent - 1 is; rent and above is fine
  assert.equal(leavesDust(0, rent), false);
  assert.equal(leavesDust(1, rent), true);
  assert.equal(leavesDust(650_240, rent), false); // above the step-3 minimum
  assert.equal(leavesDust(rent - 1, rent), true);
  assert.equal(leavesDust(rent, rent), false);
  // Partial sends still keep rent: one lamport below the current minimum is blocked
  const partial = checkSend({ amountLamports: 2_500_000 - 5000 - (rent - 1), balanceLamports: 2_500_000, feeLamports: 5000, recipientExists: true, rentMinLamports: rent });
  assert.equal(partial.ok, false);
  assert.match(partial.ok ? "" : partial.reason, /Send all to empty the wallet/);
  // Over the cap, Send all is capped and the remainder follows the rent rule
  assert.equal(sendAllLamports(1_000_005_000 + 100, 5000), SEND_CAP_LAMPORTS);
});

test("mainnet: swipe-to-send threshold", () => {
  assert.equal(SWIPE_CONFIRM_AT, 0.9);
  // 300px track, 56px thumb: 244px of travel
  assert.equal(swipeProgress(0, 300, 56), 0);
  assert.equal(swipeProgress(-40, 300, 56), 0);
  assert.equal(swipeProgress(244, 300, 56), 1);
  assert.equal(swipeProgress(999, 300, 56), 1);
  assert.equal(swipeProgress(122, 300, 56), 0.5);
  assert.equal(swipeProgress(50, 0, 56), 0);
  assert.equal(swipeProgress(Number.NaN, 300, 56), 0);
  assert.equal(swipeConfirms(swipeProgress(219, 300, 56)), false); // 89.8%
  assert.equal(swipeConfirms(swipeProgress(220, 300, 56)), true); // 90.2%
  assert.equal(swipeConfirms(0.5), false);
  assert.equal(swipeConfirms(1), true);
});

/* ---------------- recovery-phrase check ---------------- */

// Public BIP39 test vector (Trezor), never a real wallet.
const QUIZ_PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";

/** Deterministic PRNG (mulberry32) so failures reproduce. */
function seeded(seed: number) {
  let t = seed >>> 0;
  return (n: number) => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return (((r ^ (r >>> 14)) >>> 0) / 4294967296) * n | 0;
  };
}

test("quiz: 3 distinct, sorted, in-range positions whose answer is the word at that position", () => {
  const words = PHRASE.split(" ");
  for (let seed = 1; seed <= 300; seed++) {
    const quiz = buildPhraseQuiz(QUIZ_PHRASE, seeded(seed));
    assert.equal(quiz.length, QUIZ_QUESTIONS);
    const pos = quiz.map((q) => q.position);
    assert.equal(new Set(pos).size, pos.length, "positions must be distinct");
    assert.deepEqual(pos, [...pos].sort((a, b) => a - b));
    for (const q of quiz) {
      assert.ok(q.position >= 1 && q.position <= 12);
      assert.equal(q.answer, QUIZ_PHRASE.split(" ")[q.position - 1]);
    }
  }
  // repeated-word phrase still works
  const q = buildPhraseQuiz(PHRASE, seeded(7));
  for (const x of q) assert.equal(x.answer, words[x.position - 1]);
});

test("quiz: options are distinct, include the answer once, decoys differ from the answer and are BIP39 words", async () => {
  const { wordlist } = await import("@scure/bip39/wordlists/english.js");
  const bip = new Set(wordlist);
  for (let seed = 1; seed <= 300; seed++) {
    for (const phrase of [QUIZ_PHRASE, PHRASE]) {
      for (const q of buildPhraseQuiz(phrase, seeded(seed))) {
        assert.equal(q.options.length, QUIZ_OPTIONS);
        assert.equal(new Set(q.options).size, q.options.length, "options must be distinct");
        assert.equal(q.options.filter((o) => o === q.answer).length, 1);
        for (const o of q.options) assert.ok(bip.has(o), `${o} is a BIP39 word`);
        const decoys = q.options.filter((o) => o !== q.answer);
        assert.equal(decoys.length, QUIZ_OPTIONS - 1);
        assert.ok(decoys.every((d) => d !== q.answer));
      }
    }
  }
});

test("quiz: positions vary across runs and every position gets picked", () => {
  const seen = new Set<number>();
  for (let seed = 1; seed <= 200; seed++) for (const q of buildPhraseQuiz(QUIZ_PHRASE, seeded(seed))) seen.add(q.position);
  assert.equal(seen.size, 12);
  // and with the real secure RNG
  const a = buildPhraseQuiz(QUIZ_PHRASE);
  assert.equal(new Set(a.map((q) => q.position)).size, 3);
});

test("quiz: answer check and wrong-pick message", () => {
  const [q] = buildPhraseQuiz(QUIZ_PHRASE, seeded(3));
  assert.ok(quizPickCorrect(q, q.answer));
  assert.ok(!quizPickCorrect(q, q.options.find((o) => o !== q.answer)!));
  assert.equal(quizWrongMessage(4), "That's not word #4. Check your paper.");
});

test("quiz: secureRandomInt stays in range", () => {
  for (let i = 0; i < 2000; i++) {
    const v = secureRandomInt(7);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 7);
  }
  assert.throws(() => secureRandomInt(0));
});

test("percent chips: shares, rent floor, cap, 100% = send all", () => {
  const fee = 5000;
  const rent = 890_880;
  assert.equal(percentSendLamports(100_000_000, fee, rent, 25), 25_000_000);
  assert.equal(percentSendLamports(100_000_000, fee, rent, 50), 50_000_000);
  assert.equal(percentSendLamports(100_000_000, fee, rent, 75), 75_000_000);
  assert.equal(percentSendLamports(100_000_000, fee, rent, 100), 100_000_000 - fee);
  // 75% of a tiny balance would leave less than rent: clamp to keep fee + rent.
  assert.equal(percentSendLamports(2_000_000, fee, rent, 75), 2_000_000 - fee - rent);
  // balance below fee + rent: nothing partial to send
  assert.equal(percentSendLamports(500_000, fee, rent, 50), 0);
  // beta cap applies
  assert.equal(percentSendLamports(SEND_CAP_LAMPORTS * 4, fee, rent, 50), SEND_CAP_LAMPORTS);
});
