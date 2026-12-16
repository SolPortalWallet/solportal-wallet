// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Item 23 password reveal (source guards: this suite mounts no components, so the
 * interactive behavior — tap the eye, 10 s, background — is Joe's phone proof).
 * What is proved here: every password input in the tree is the one component, both
 * twins carry the same re-hide rules, and the value goes nowhere new.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../../../", import.meta.url).pathname;
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

function walk(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|html)$/.test(e.name) && !e.name.includes(".test.") ? [join(dir, e.name)] : [],
  );
}

const WEB = "src/components/vela/password-field.tsx";
const EXT = "extension/src/ui/password-field.tsx";

describe("password field: one component, passwords only", () => {
  it("whole tree: no raw password input outside the two components", () => {
    for (const rel of [...walk("src"), ...walk("extension/src"), ...walk("public")]) {
      if (rel === WEB || rel === EXT) continue;
      assert.doesNotMatch(read(rel), /type=["']password["']|type=\{["']password["']\}/, rel);
    }
  });

  it("every known surface uses it, autoComplete preserved (13 web + 4 extension)", () => {
    const web = ["mainnet-page.tsx", "mainnet-ui.tsx", "mainnet-recover.tsx", "mainnet-reveal.tsx"].map((f) => read(`src/components/vela/${f}`));
    const ext = ["popup.tsx", "approve.tsx"].map((f) => read(`extension/src/ui/${f}`));
    assert.equal(web.join("").match(/<PasswordField/g)?.length, 13);
    assert.equal(ext.join("").match(/<PasswordField/g)?.length, 4);
    assert.equal(web.join("").match(/autoComplete="(?:new|current)-password"/g)?.length, 13, "no autoComplete dropped");
    assert.match(web[1]!, /ref=\{passwordRef\}/, "unlock focus ref still wired");
  });

  it("both twins: hidden default, per-field, button eye, every re-hide, nothing logged or stored", () => {
    for (const rel of [WEB, EXT]) {
      const s = read(rel);
      assert.match(s, /useState\(false\)/, `${rel} hidden by default`);
      assert.match(s, /type=\{visible \? "text" : "password"\}/, rel);
      assert.match(s, /PASSWORD_REVEAL_MS = 10_000/, rel);
      assert.match(s, /setTimeout\(hide, PASSWORD_REVEAL_MS\)/, `${rel} 10s`);
      assert.match(s, /visibilitychange/, `${rel} background`);
      assert.match(s, /closest\("form"\)[\s\S]*addEventListener\("submit", hide\)/, `${rel} submit`);
      assert.match(s, /currentTarget\.contains\(e\.relatedTarget\)/, `${rel} container leave, not input blur`);
      assert.match(s, /removeEventListener\("visibilitychange"/, `${rel} unmount cleanup`);
      assert.match(s, /type="button"/, `${rel} eye can never submit`);
      assert.match(s, /aria-label=\{visible \? "Hide password" : "Show password"\}/, rel);
      assert.match(s, /aria-pressed=\{visible\}/, rel);
      assert.doesNotMatch(s, /console\.|navigator\.clipboard|localStorage|sessionStorage|title=/, `${rel} value goes nowhere`);
    }
  });
});
