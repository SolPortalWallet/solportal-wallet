// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { TELEGRAM_CONNECT_MAX_AGE_SEC, verifyTelegramInitData, verifyTelegramLaunchData } from "./verify-init-data.server.ts";

const TOKEN = "123456:TEST";
function sign(fields: Record<string, string>): string {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe("verifyTelegramInitData", () => {
  const now = 1_800_000_000;
  const fields = { auth_date: String(now - 10), query_id: "q", user: JSON.stringify({ id: 42, first_name: "Joe" }) };
  it("accepts a correctly signed, fresh payload", () => {
    assert.equal(verifyTelegramInitData(sign(fields), TOKEN, now)?.id, 42);
  });
  it("rejects a tampered user", () => {
    const tampered = sign(fields).replace("%22id%22%3A42", "%22id%22%3A43");
    assert.equal(verifyTelegramInitData(tampered, TOKEN, now), null);
  });
  it("rejects the wrong bot token", () => {
    assert.equal(verifyTelegramInitData(sign(fields), "999:OTHER", now), null);
  });
  it("rejects stale auth_date", () => {
    assert.equal(verifyTelegramInitData(sign({ ...fields, auth_date: String(now - 2 * 86400) }), TOKEN, now), null);
  });
  it("returns the signed start_param, and only the signed one", () => {
    const v = verifyTelegramLaunchData(sign({ ...fields, start_param: "tonconnect-v__2-id__abc" }), TOKEN, now, TELEGRAM_CONNECT_MAX_AGE_SEC);
    assert.equal(v?.startParam, "tonconnect-v__2-id__abc");
    assert.equal(v?.user.id, 42);
    assert.equal(verifyTelegramLaunchData(sign(fields), TOKEN, now)?.startParam, null);
    // Swapping the request after Telegram signed it breaks the HMAC.
    const swapped = sign({ ...fields, start_param: "tonconnect-a" }).replace("tonconnect-a", "tonconnect-b");
    assert.equal(verifyTelegramLaunchData(swapped, TOKEN, now), null);
    // A second copy of a field never gets to disagree with the first.
    assert.equal(verifyTelegramLaunchData(`${sign({ ...fields, start_param: "a" })}&start_param=b`, TOKEN, now), null);
  });
  it("TON Connect replay window is an hour, display reads keep a day", () => {
    const old = sign({ ...fields, auth_date: String(now - TELEGRAM_CONNECT_MAX_AGE_SEC - 1) });
    assert.equal(verifyTelegramLaunchData(old, TOKEN, now, TELEGRAM_CONNECT_MAX_AGE_SEC), null);
    assert.equal(verifyTelegramInitData(old, TOKEN, now)?.id, 42);
    const fresh = sign({ ...fields, auth_date: String(now - TELEGRAM_CONNECT_MAX_AGE_SEC + 60) });
    assert.equal(verifyTelegramLaunchData(fresh, TOKEN, now, TELEGRAM_CONNECT_MAX_AGE_SEC)?.user.id, 42);
  });
});
