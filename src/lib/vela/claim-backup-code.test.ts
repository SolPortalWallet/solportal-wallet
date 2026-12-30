// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Per-claim take-back backup code: round-trip binds network + claim address + full
 * 32-byte seed; every tamper, typo, truncation, extra-data and mismatch shape fails
 * closed to null. Fixture seeds are fixed low-entropy patterns built at runtime — no
 * real code or secret ever appears in this file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "@noble/hashes/sha2.js";
import { claimKeypair, encodeClaimFragment } from "./claim-link.ts";
import { claimBackupCodeFromFragment, encodeClaimBackupCode, parseClaimBackupCode, restoredClaimRecord } from "./claim-backup-code.ts";
import { addClaimLink, addClaimLinksBatch, readClaimLinks, validClaimLink } from "./claim-store.ts";

const seedOf = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => (first + i * 7) & 0xff);
const codeFor = (network: "mainnet" | "devnet", seed: Uint8Array) =>
  encodeClaimBackupCode({ network, seed, claimAddress: claimKeypair(seed).publicKey.toBase58() });

/** Crafts a body with a valid checksum over arbitrary payload bytes (adversarial fixtures). */
function craft(payload: Uint8Array): string {
  const domain = new TextEncoder().encode("solportal.claim-backup-code.v1");
  const input = new Uint8Array(domain.length + payload.length);
  input.set(domain);
  input.set(payload, domain.length);
  const body = new Uint8Array(payload.length + 4);
  body.set(payload);
  body.set(sha256(input).slice(0, 4), payload.length);
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of body) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(acc >>> bits) & 31];
    }
  }
  return `SPB1-${out.replace(/(.{4})(?=.)/g, "$1-")}`;
}

function payloadFor(networkByte: number, seed: Uint8Array, addressSeed: Uint8Array, version = 1): Uint8Array {
  const payload = new Uint8Array(66);
  payload[0] = version;
  payload[1] = networkByte;
  payload.set(seed, 2);
  payload.set(claimKeypair(addressSeed).publicKey.toBytes(), 34);
  return payload;
}

test("round-trips network, claim address and the full 32-byte seed, grouped", () => {
  for (const network of ["mainnet", "devnet"] as const) {
    const seed = seedOf(3);
    const code = codeFor(network, seed);
    assert.match(code, /^SPB1(-[0-9A-HJKMNP-TV-Z]{4}){28}$/, "SPB1 prefix, 28 groups of four");
    const parsed = parseClaimBackupCode(code);
    assert.ok(parsed);
    assert.equal(parsed.network, network);
    assert.deepEqual(parsed.seed, seed, "seed is never truncated");
    assert.equal(parsed.claimAddress, claimKeypair(seed).publicKey.toBase58());
  }
  // Last seed byte matters: no entropy is dropped for prettiness.
  const a = seedOf(3);
  const b = seedOf(3);
  b[31] ^= 1;
  assert.notEqual(codeFor("mainnet", a), codeFor("mainnet", b));
});

test("round-trip holds across many seeds (base32 accumulator edge cases)", () => {
  for (let i = 0; i < 200; i++) {
    const seed = Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j * 17 + ((i >> (j % 5)) & 0xff)) & 0xff);
    const parsed = parseClaimBackupCode(codeFor(i % 2 ? "devnet" : "mainnet", seed));
    assert.ok(parsed, `seed ${i}`);
    assert.deepEqual(parsed.seed, seed);
    assert.equal(parsed.claimAddress, claimKeypair(seed).publicKey.toBase58());
  }
  assert.equal(parseClaimBackupCode("SPB1-" + "2".repeat(600)), null, "oversized paste refused before parsing");
});

test("paste shapes: lowercase, ungrouped, spaced and Crockford aliases still read", () => {
  let seed = seedOf(1);
  let code = codeFor("mainnet", seed);
  for (let i = 2; !(code.includes("0") && code.includes("1")) && i < 64; i++) {
    seed = seedOf(i);
    code = codeFor("mainnet", seed);
  }
  assert.ok(code.includes("0") && code.includes("1"), "fixture carries both aliasable digits");
  const want = claimKeypair(seed).publicKey.toBase58();
  assert.equal(parseClaimBackupCode(code.toLowerCase())?.claimAddress, want);
  assert.equal(parseClaimBackupCode(code.replaceAll("-", ""))?.claimAddress, want);
  assert.equal(parseClaimBackupCode(`  ${code.replaceAll("-", " ")}\n`)?.claimAddress, want);
  assert.equal(parseClaimBackupCode(code.replaceAll("0", "O").replaceAll("1", "l"))?.claimAddress, want);
});

test("tamper and typo fail closed at every position class", () => {
  const code = codeFor("mainnet", seedOf(9));
  const flip = (at: number) => {
    const chars = code.split("");
    chars[at] = chars[at] === "2" ? "3" : "2";
    return chars.join("");
  };
  // Prefix, version/network area, seed area, address area, checksum area.
  for (const at of [0, 3, 5, 6, 20, 60, 100, code.length - 1]) assert.equal(parseClaimBackupCode(flip(at)), null, `flip at ${at}`);
  // Swapping two neighbouring body characters (a classic copy typo) also fails.
  const chars = code.split("");
  [chars[10], chars[11]] = [chars[11]!, chars[10]!];
  if (chars.join("") !== code) assert.equal(parseClaimBackupCode(chars.join("")), null);
});

test("truncated, extra data, garbage and wrong shapes are null", () => {
  const code = codeFor("mainnet", seedOf(9));
  assert.equal(parseClaimBackupCode(code.slice(0, -1)), null, "truncated");
  assert.equal(parseClaimBackupCode(code.slice(0, 40)), null, "half a code");
  assert.equal(parseClaimBackupCode(`${code}2`), null, "extra character");
  assert.equal(parseClaimBackupCode(`${code} extra`), null, "extra word");
  assert.equal(parseClaimBackupCode(`prefix ${code}`), null, "leading junk");
  assert.equal(parseClaimBackupCode(code.replace("SPB1", "SPB2")), null, "unknown version prefix");
  assert.equal(parseClaimBackupCode(code.replace("SPB1-", "")), null, "no prefix");
  assert.equal(parseClaimBackupCode(""), null);
  assert.equal(parseClaimBackupCode(null), null);
  assert.equal(parseClaimBackupCode(undefined), null);
  assert.equal(parseClaimBackupCode("SPB1-UUUU-UUUU"), null, "U is not in the alphabet");
  assert.equal(parseClaimBackupCode(`https://app.solportalwallet.com/claim#${encodeClaimFragment({ network: "mainnet", seed: seedOf(9) }, true)}`), null, "a claim link is not a code");
});

test("valid checksum but wrong version, network byte or seed/address binding is null", () => {
  const seed = seedOf(9);
  assert.equal(parseClaimBackupCode(craft(payloadFor(1, seed, seed, 2))), null, "version 2");
  assert.equal(parseClaimBackupCode(craft(payloadFor(3, seed, seed))), null, "network byte 3");
  assert.equal(parseClaimBackupCode(craft(payloadFor(0, seed, seed))), null, "network byte 0");
  assert.equal(parseClaimBackupCode(craft(payloadFor(1, seed, seedOf(40)))), null, "seed does not derive the encoded address");
  // The same crafted shapes with everything right do parse, proving the refusals above
  // are the binding checks and not a broken fixture builder.
  assert.equal(parseClaimBackupCode(craft(payloadFor(2, seed, seed)))?.network, "devnet");
});

test("encode refuses a seed/address mismatch and a short seed", () => {
  const seed = seedOf(9);
  assert.throws(() => encodeClaimBackupCode({ network: "mainnet", seed, claimAddress: claimKeypair(seedOf(40)).publicKey.toBase58() }));
  assert.throws(() => encodeClaimBackupCode({ network: "mainnet", seed: seed.slice(0, 31), claimAddress: claimKeypair(seed).publicKey.toBase58() }));
  const fragment = encodeClaimFragment({ network: "devnet", seed }, true);
  assert.equal(claimBackupCodeFromFragment(fragment, claimKeypair(seedOf(40)).publicKey.toBase58()), null);
  assert.equal(parseClaimBackupCode(claimBackupCodeFromFragment(fragment, claimKeypair(seed).publicKey.toBase58())!)?.network, "devnet");
});

test("restored record: valid, duplicate restore adds nothing, mainnet plain refused", () => {
  const seed = seedOf(9);
  const parsed = parseClaimBackupCode(codeFor("mainnet", seed))!;
  const sealed = { kind: "device", blob: { iv: "aXY=", ct: "Y3Q=" } } as const;
  const rec = restoredClaimRecord(parsed, sealed, 1700000000000);
  assert.ok(validClaimLink(rec), "restored record passes strict store validation");
  assert.equal(rec.amount, "0", "amount is an explicit unknown, not an invented figure");
  // A made (non-restored) record may never carry the zero unknown.
  assert.ok(!validClaimLink({ ...rec, restored: undefined }));
  assert.ok(!validClaimLink({ ...rec, restored: "yes" }));

  const backing = new Map<string, string>();
  const store = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => void backing.set(k, v),
  };
  assert.equal(addClaimLinksBatch(store, [rec]), 1);
  assert.equal(addClaimLinksBatch(store, [rec]), 0, "duplicate restore changes nothing");
  assert.equal(readClaimLinks(store).length, 1);
  assert.throws(
    () => addClaimLink(store, restoredClaimRecord(parsed, { kind: "plain", fragment: encodeClaimFragment({ network: "mainnet", seed }, true) }, 1700000000000)),
    /must be sealed/,
    "mainnet restored secret is never plain in localStorage",
  );
});

test("UI guards: code shown with warning, sensitive copy, restore re-seals, file backup advanced", () => {
  const page = readFileSync(fileURLToPath(new URL("../../components/vela/claim-links-page.tsx", import.meta.url)), "utf8");
  assert.match(page, /Save your take-back code/);
  assert.match(page, /Keep this code private\. Anyone with it can take back or claim this link\. If you lose it and clear browser data, take-back is gone\./);
  assert.match(page, /copy\(made\.backupCode, "Your take-back code", "Take-back code copied", \{ sensitive: true \}\)/);
  assert.ok(!/made\.backupCode[^)]*share/i.test(page), "code is never handed to a share surface");
  // Restore: parse, seal locally, batch-add (duplicate-safe), never plain mainnet.
  const restore = page.slice(page.indexOf("async function restoreBackupCode"), page.indexOf("async function takeBack"));
  assert.match(restore, /parseClaimBackupCode\(restoreCode\)/);
  assert.match(restore, /sealSecret\(parsed\.network, fragment, parsed\.claimAddress\)/);
  assert.match(restore, /addClaimLinksBatch\(localStorage, \[rec\]\)/);
  assert.ok(!/console\.|fetch\(|postClaim/.test(restore), "restore sends nothing anywhere");
  // Re-show only behind an explicit tap in the detail sheet, never auto-displayed.
  assert.match(page, /Show take-back code/);
  assert.ok(!page.includes("{detailCode}") || page.includes("detailCode ? ("), "code renders only after the tap sets it");
  assert.match(page, /Advanced: backup all links/);
  assert.match(page, /aria-expanded=\{showAdvancedBackup\}/, "all-links backup stays collapsed behind the Advanced tap");
  assert.ok(page.indexOf("Restore take-back") < page.indexOf("Advanced: backup all links"), "code restore sits above the advanced file backup");
});

test("M1 race guard: a late detail-code open cannot render in another sheet", () => {
  const page = readFileSync(fileURLToPath(new URL("../../components/vela/claim-links-page.tsx", import.meta.url)), "utf8");
  const show = page.slice(page.indexOf("async function showDetailCode"), page.indexOf("async function takeBack"));
  // Identity is captured before the await, not read after it.
  assert.match(show, /const seq = detailSeq\.current;/);
  assert.match(show, /const id = r\.id;/);
  assert.ok(show.indexOf("const seq") < show.indexOf("await openSecret"), "seq captured before await");
  assert.ok(show.indexOf("const id") < show.indexOf("await openSecret"), "record id captured before await");
  // The stale-result guard sits between the await and the only setDetailCode call:
  // removing either condition (or the guard) fails this test.
  const guard = "if (detailSeq.current !== seq || detailIdRef.current !== id) return;";
  assert.ok(show.includes(guard), "late result discarded unless seq and open record id still match");
  assert.ok(show.indexOf("await openSecret") < show.indexOf(guard), "guard runs after the await");
  assert.ok(show.indexOf(guard) < show.indexOf("setDetailCode(code)"), "guard runs before the code is set");
  assert.equal(show.match(/setDetailCode\(/g)?.length, 1, "no unconditional setDetailCode path");
  // Opening binds the ref the guard checks; closing clears code + id and bumps the seq.
  const open = page.slice(page.indexOf("async function openDetail"), page.indexOf("async function connectExternal"));
  assert.match(open, /detailIdRef\.current = r\.id;/);
  const close = page.slice(page.indexOf("function closeDetail"), page.indexOf("async function showDetailCode"));
  assert.match(close, /detailSeq\.current\+\+;/);
  assert.match(close, /detailIdRef\.current = null;/);
  assert.match(close, /setDetail\(null\);/);
  assert.match(close, /setDetailCode\(null\);/);
  assert.equal(page.match(/onClick=\{closeDetail\}/g)?.length, 2, "backdrop and close button both use closeDetail");
  assert.ok(!page.includes("setDetail(null); setDetailCode(null);"), "no close path bypasses closeDetail");
});
