// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { telegramInitDataFromHash, telegramSigningAllowed, verifyTelegramLaunch } from "./mini-app.ts";

const reply = (status: number, body: unknown = {}) =>
  (async () => Response.json(body, { status })) as typeof fetch;
const user = { id: 1, first_name: null, username: null };

describe("verified Telegram launch gate (audit B-M1)", () => {
  it("reads signed data from the launch hash only", () => {
    assert.equal(telegramInitDataFromHash("#tgWebAppPlatform=ios"), null);
    assert.equal(telegramInitDataFromHash(`#tgWebAppData=${encodeURIComponent("user=%7B%7D&hash=abc")}&tgWebAppPlatform=ios`), "user=%7B%7D&hash=abc");
  });
  it("the re-audit 413 bypass is invalid, never an outage", async () => {
    // A crafted tgWebAppData within the client cap whose JSON escaping pushed
    // the body over the server cap used to come back 413 -> "unavailable" ->
    // Connect mounted. Every input refusal blocks now.
    assert.equal((await verifyTelegramLaunch('"'.repeat(4096), reply(413))).state, "invalid");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(400))).state, "invalid");
    assert.equal((await verifyTelegramLaunch("hash=fake", reply(401))).state, "invalid");
    // Oversized is judged before any round trip it could turn into a 413.
    let called = false;
    const never = (async () => { called = true; return Response.json({}); }) as typeof fetch;
    assert.equal((await verifyTelegramLaunch("x".repeat(4097), never)).state, "invalid");
    assert.equal(called, false);
  });
  it("a real outage is unavailable, and still never mounts Connect", async () => {
    assert.equal((await verifyTelegramLaunch("hash=x", reply(503))).state, "unavailable");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(429))).state, "unavailable");
    assert.equal((await verifyTelegramLaunch("hash=x", (async () => { throw new Error("down"); }) as typeof fetch)).state, "unavailable");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(200, { ok: true }))).state, "unavailable", "malformed success");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(200, { ok: true, user, startParam: 42 }))).state, "unavailable", "startParam must be string or null");
    assert.equal((await verifyTelegramLaunch(null, reply(200))).state, "absent");
  });
  it("a verified launch carries only the signed start_param", async () => {
    const ok = await verifyTelegramLaunch("hash=real", reply(200, { ok: true, user, startParam: "tonconnect-v__2" }));
    assert.equal(ok.state, "verified");
    assert.equal(ok.user?.id, 1);
    assert.equal(ok.startParam, "tonconnect-v__2");
    const plain = await verifyTelegramLaunch("hash=real", reply(200, { ok: true, user, startParam: null }));
    assert.equal(plain.state, "verified");
    assert.equal(plain.startParam, null, "normal open: sessions only, no URL request");
  });
  it("TON Connect mounts only on verified", () => {
    assert.equal(telegramSigningAllowed("verified"), true);
    assert.equal(telegramSigningAllowed("unavailable"), false);
    assert.equal(telegramSigningAllowed("invalid"), false);
    assert.equal(telegramSigningAllowed("absent"), false);
  });
});
