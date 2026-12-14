// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WrongPasswordError } from "../../../extension/src/shared/vault-error.ts";
import { canOfferTelegramFaceIdSetup, shouldClearUnlockPassword } from "@/lib/vela/unlock-password";
import {
  EXPORT_GUARD_KEY,
  EXPORT_LOCKOUT_MS,
  PasswordLockedError,
  readExportGuard,
  withPasswordGuard,
} from "@/lib/vela/mainnet-keyring";

const bio = {
  type: "face" as const,
  accessRequested: false,
  accessGranted: false,
  tokenSaved: false,
};
const ready = { offered: true, stage: "unlock" as const, keyring: true, tgFaceId: false, bio };

test("wrong and locked-out unlock passwords clear; non-verdict failures do not", () => {
  assert.equal(shouldClearUnlockPassword(new WrongPasswordError()), true);
  const locked = new Error("Too many wrong passwords.");
  locked.name = "PasswordLockedError";
  assert.equal(shouldClearUnlockPassword(locked), true);
  assert.equal(shouldClearUnlockPassword(new Error("chunk failed")), false);
  assert.equal(shouldClearUnlockPassword("Wrong password"), false);
});

test("TON Face ID setup is offered only when verified, available and not enabled", () => {
  assert.equal(canOfferTelegramFaceIdSetup(ready), true);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, offered: false }), false);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, bio: null }), false);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, tgFaceId: true }), false);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, keyring: false }), false);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, stage: "old" }), false);
  assert.equal(canOfferTelegramFaceIdSetup({ ...ready, stage: "set" }), false);
  assert.equal(
    canOfferTelegramFaceIdSetup({ ...ready, bio: { ...bio, accessRequested: true } }),
    false,
  );
  assert.equal(
    canOfferTelegramFaceIdSetup({
      ...ready,
      bio: { ...bio, accessRequested: true, accessGranted: true },
    }),
    true,
  );
});

test("shared unlock clears before setup and proves the password before #240 setup", () => {
  const ui = readFileSync(new URL("../../components/vela/mainnet-ui.tsx", import.meta.url), "utf8");
  assert.match(ui, /shouldClearUnlockPassword\(err\)\) setPassword\(""\)/);
  const proof = ui.indexOf(
    "const out = await m.unlockWithPassword(typed);",
    ui.indexOf("turnOnTelegramFaceId"),
  );
  const setup = ui.indexOf("await m.turnOnTelegramFaceId();", proof);
  assert.ok(proof > 0 && setup > proof);
  assert.match(ui, /data-testid="ton-turn-on-faceid"/);
  const home = readFileSync(new URL("../../components/vela/ton-home.tsx", import.meta.url), "utf8");
  assert.match(home, /offerTelegramFaceIdSetup/);
});

test("extension popup and approval unlocks clear a failed password", () => {
  for (const rel of [
    "../../../extension/src/ui/popup.tsx",
    "../../../extension/src/ui/approve.tsx",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(src, /ui:unlock[\s\S]*?catch \(err\) \{\s*setPw\(""\)/);
  }
});

test("existing guard stays five wrong tries and sixty seconds", () => {
  const keyring = readFileSync(new URL("./mainnet-keyring.ts", import.meta.url), "utf8");
  assert.match(keyring, /EXPORT_MAX_TRIES = 5/);
  assert.match(keyring, /EXPORT_LOCKOUT_MS = 60_000/);
});

function fakeStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("guard: twelve concurrent wrong passwords run only five checks, then the pause stands", async () => {
  const store = fakeStore();
  let now = 1_000_000;
  let checks = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const attempt = () =>
    withPasswordGuard(
      store,
      async () => {
        checks++;
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await tick(); // PBKDF2 is slow: without serialization every attempt overlaps here
        inFlight--;
        throw new WrongPasswordError();
      },
      () => now,
    );
  const results = await Promise.allSettled(Array.from({ length: 12 }, attempt));
  assert.equal(checks, 5, "queued attempts past the fifth never run their password check");
  assert.equal(maxInFlight, 1);
  assert.equal(
    results.filter((r) => r.status === "rejected" && r.reason instanceof PasswordLockedError)
      .length,
    8,
  );
  assert.equal(
    readExportGuard(store).lockedUntil,
    now + EXPORT_LOCKOUT_MS,
    "no late failure erased the pause",
  );
  now += EXPORT_LOCKOUT_MS + 1;
  await assert.rejects(attempt(), WrongPasswordError);
  assert.equal(checks, 6, "tries resume after the pause");
  assert.equal(readExportGuard(store).fails, 1);
});

test("guard: a fresh pause written during a check is never erased, wrong or right", async () => {
  for (const verdict of ["wrong", "right"] as const) {
    const store = fakeStore();
    const now = 2_000_000;
    const fresh = { v: 1, fails: 0, lockedUntil: now + EXPORT_LOCKOUT_MS };
    const check = async () => {
      store.setItem(EXPORT_GUARD_KEY, JSON.stringify(fresh)); // another tab, no Web Locks
      if (verdict === "wrong") throw new WrongPasswordError();
      return "ok";
    };
    if (verdict === "wrong")
      await assert.rejects(
        withPasswordGuard(store, check, () => now),
        PasswordLockedError,
      );
    else assert.equal(await withPasswordGuard(store, check, () => now), "ok");
    assert.deepEqual(readExportGuard(store), fresh, `${verdict}: pause stands`);
  }
});

test("guard: a non-verdict failure releases the queue and counts nothing", async () => {
  const store = fakeStore();
  const [a, b] = await Promise.allSettled([
    withPasswordGuard(store, async () => {
      await tick();
      throw new Error("chunk failed");
    }),
    withPasswordGuard(store, async () => "ok"),
  ]);
  assert.equal(a.status, "rejected");
  assert.deepEqual(b, { status: "fulfilled", value: "ok" });
  assert.equal(readExportGuard(store).fails, 0);
});

test("locked add-wallet clears a wrong or paused existing password only", () => {
  const page = readFileSync(
    new URL("../../components/vela/mainnet-page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    page,
    /passwordMode === "existing" && shouldClearUnlockPassword\(e\)\) setPassword\(""\)/,
  );
});

test("extension background serializes and re-reads; approval has an in-flight guard", () => {
  const bg = readFileSync(
    new URL("../../../extension/src/background/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(bg, /queueUnlockAttempt\(\(\) => unlockInner\(password\)\)/);
  assert.match(
    bg,
    /unlockGuardAfterFail\(parseUnlockGuard\(current\), now\)/,
    "failure uses a re-read, not the pre-decrypt snapshot",
  );
  const approve = readFileSync(
    new URL("../../../extension/src/ui/approve.tsx", import.meta.url),
    "utf8",
  );
  assert.match(approve, /if \(unlockingRef\.current\) return;/);
  assert.match(approve, /unlockingRef\.current = false;/);
  const popup = readFileSync(
    new URL("../../../extension/src/ui/popup.tsx", import.meta.url),
    "utf8",
  );
  assert.match(popup, /if \(unlockingRef\.current\) return;/);
});

test("no simultaneous WebAuthn and Telegram setup buttons; typed password dropped before native prompts", () => {
  const ui = readFileSync(new URL("../../components/vela/mainnet-ui.tsx", import.meta.url), "utf8");
  // WebAuthn button requires no verified Telegram biometrics; setup requires them.
  assert.match(
    ui,
    /const faceOn = Boolean\(info\?\.keyring && info\.faceId\) && !tgFaceOn && !bio;/,
  );
  const proof = ui.indexOf("const out = await m.unlockWithPassword(typed);");
  const dropped = ui.indexOf('typed = "";', proof);
  const setup = ui.indexOf("await m.turnOnTelegramFaceId();", proof);
  assert.ok(dropped > proof && dropped < setup);
  // Legacy-old-only is refused before setup.
  const legacy = ui.indexOf('out.kind === "legacy-only"', proof);
  assert.ok(legacy > proof && legacy < setup);
});
