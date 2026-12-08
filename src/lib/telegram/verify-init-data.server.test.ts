// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyTelegramInitData } from "./verify-init-data.server.ts";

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
});
