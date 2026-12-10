// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./partner-link-key.mjs", import.meta.url));

describe("partner-link-key script", () => {
  it("writes the raw key to the file and prints only its hash and the env entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "plk-"));
    try {
      const file = join(dir, "key.txt");
      const out = execFileSync(process.execPath, [SCRIPT, file, "Shaq"], { encoding: "utf8" });
      const key = readFileSync(file, "utf8").trim();
      assert.match(key, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const hash = createHash("sha256").update(key).digest("hex");
      assert.ok(!out.includes(key), "raw key must not be printed");
      assert.ok(out.includes(`sha256: ${hash}`));
      assert.ok(out.includes(JSON.stringify({ [hash]: "shaq" })));
      assert.throws(() => execFileSync(process.execPath, [SCRIPT, file], { stdio: "pipe" }), "refuses to overwrite");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("needs a file path", () => {
    assert.throws(() => execFileSync(process.execPath, [SCRIPT], { stdio: "pipe" }));
  });
});
