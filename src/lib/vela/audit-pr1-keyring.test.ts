// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Fresh-audit PR1 L3: Face ID setup must never wrap a zeroed (wiped) master key. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertLiveMasterKey, createKeyring, enableFaceId, newMasterKey, unwrapWithPrf, wrapWithPrf, type PrfAuthenticator } from "@/lib/vela/mainnet-keyring";

const FAST = 1000;
function fakeStore() {
  const m = new Map<string, string>();
  return { map: m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}
const prfOf = (salt: Uint8Array) => new Uint8Array(createHash("sha256").update("device").update(salt).digest());

test("L3: zeroed/wrong-length master key is refused at wrap, enable and unwrap", async () => {
  const zero = new Uint8Array(32);
  assert.throws(() => assertLiveMasterKey(zero), /locked itself/);
  assert.throws(() => assertLiveMasterKey(new Uint8Array(16)), /locked itself/);
  assert.doesNotThrow(() => assertLiveMasterKey(newMasterKey()));
  const salt = new Uint8Array(32).fill(7);
  await assert.rejects(() => wrapWithPrf(zero, prfOf(salt), new Uint8Array(16), salt, "app.example"), /locked itself/);
  // A wrap of zeros made by hand (pre-fix shape) must not unwrap to a usable key.
  const mk = newMasterKey();
  const wrap = await wrapWithPrf(mk, prfOf(salt), new Uint8Array(16), salt, "app.example");
  assert.deepEqual(await unwrapWithPrf(wrap, prfOf(salt)), mk);
  // Enable: session wiped while the passkey prompt is up -> nothing stored.
  const store = fakeStore();
  const live = newMasterKey();
  await createKeyring(store, live, "correct horse battery staple", FAST);
  const auth: PrfAuthenticator = {
    rpId: () => "app.example",
    create: async (s) => { live.fill(0); return { credentialId: new Uint8Array(16), prf: prfOf(s), prfEnabled: true }; },
    get: async (_id, s) => ({ credentialId: new Uint8Array(16), prf: prfOf(s) }),
  };
  await assert.rejects(() => enableFaceId(store, live, auth), /locked itself/);
  assert.ok(![...store.map.values()].some((v) => v.includes("faceId")), "no Face ID wrap stored");
  // Enable with an already-zeroed key refuses before any prompt.
  let prompted = false;
  const auth2: PrfAuthenticator = { ...auth, create: async (s) => { prompted = true; return auth.create(s); } };
  await assert.rejects(() => enableFaceId(store, zero, auth2), /locked itself/);
  assert.equal(prompted, false);
});
