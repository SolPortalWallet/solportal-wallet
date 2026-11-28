import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptVault, encryptVault, PBKDF2_ITERATIONS, WrongPasswordError, fromB64, toB64 } from "../src/shared/vault.ts";

test("vault: encrypt then decrypt with the right password (default 600k PBKDF2)", async () => {
  const blob = await encryptVault('{"kind":"secretKey","secretKey":"test"}', "correct horse battery");
  assert.equal(blob.iterations, PBKDF2_ITERATIONS);
  assert.ok(PBKDF2_ITERATIONS >= 600_000);
  assert.equal(fromB64(blob.salt).length, 16);
  assert.equal(fromB64(blob.iv).length, 12);
  assert.ok(!atob(blob.ct).includes("secretKey"), "ciphertext must not contain plaintext");
  assert.equal(await decryptVault(blob, "correct horse battery"), '{"kind":"secretKey","secretKey":"test"}');
});

test("vault: wrong password throws WrongPasswordError", async () => {
  const blob = await encryptVault("hello", "password-one", 1000);
  await assert.rejects(() => decryptVault(blob, "password-two"), WrongPasswordError);
});

test("vault: tampered ciphertext is rejected (AES-GCM auth tag)", async () => {
  const blob = await encryptVault("hello world", "pw-12345678", 1000);
  const ct = fromB64(blob.ct);
  ct[0] ^= 1;
  await assert.rejects(() => decryptVault({ ...blob, ct: toB64(ct) }, "pw-12345678"), WrongPasswordError);
});

test("vault: fresh salt and IV each time", async () => {
  const a = await encryptVault("same", "pw-12345678", 1000);
  const b = await encryptVault("same", "pw-12345678", 1000);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

test("vault: empty password refused", async () => {
  await assert.rejects(() => encryptVault("x", ""));
});
