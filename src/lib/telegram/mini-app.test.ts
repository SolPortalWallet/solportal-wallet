// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { telegramInitDataFromHash, telegramSigningAllowed, verifyTelegramLaunch } from "./mini-app.ts";

const reply = (status: number, body: unknown = {}) =>
  (async () => Response.json(body, { status })) as typeof fetch;

describe("verified Telegram launch gate (audit B-M1)", () => {
  it("reads signed data from the launch hash only", () => {
    assert.equal(telegramInitDataFromHash("#tgWebAppPlatform=ios"), null);
    assert.equal(telegramInitDataFromHash(`#tgWebAppData=${encodeURIComponent("user=%7B%7D&hash=abc")}&tgWebAppPlatform=ios`), "user=%7B%7D&hash=abc");
    assert.equal(telegramInitDataFromHash(`#tgWebAppData=${"x".repeat(5000)}`), null);
  });
  it("a crafted hash is invalid, an outage is not, absent never signs", async () => {
    assert.equal((await verifyTelegramLaunch("hash=fake", reply(401))).state, "invalid");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(503))).state, "unavailable");
    assert.equal((await verifyTelegramLaunch("hash=x", reply(429))).state, "unavailable");
    assert.equal((await verifyTelegramLaunch("hash=x", (async () => { throw new Error("down"); }) as typeof fetch)).state, "unavailable");
    assert.equal((await verifyTelegramLaunch(null, reply(200))).state, "absent");
    const ok = await verifyTelegramLaunch("hash=real", reply(200, { ok: true, user: { id: 1, first_name: null, username: null } }));
    assert.equal(ok.state, "verified");
    assert.equal(ok.user?.id, 1);
  });
  it("TON Connect mounts only on verified or verification-unavailable", () => {
    assert.equal(telegramSigningAllowed("verified"), true);
    assert.equal(telegramSigningAllowed("unavailable"), true);
    assert.equal(telegramSigningAllowed("invalid"), false);
    assert.equal(telegramSigningAllowed("absent"), false);
  });
});
