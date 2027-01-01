// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { firefoxManifest } from "../scripts/firefox.mjs";

const chrome = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));

test("Firefox manifest: background.scripts, gecko id, FF140 floor, data declaration", () => {
  const ff = firefoxManifest(chrome);
  assert.deepEqual(ff.background, { scripts: ["background.js"] });
  assert.equal(ff.minimum_chrome_version, undefined);
  assert.equal(ff.browser_specific_settings.gecko.id, "wallet@solportal.app");
  assert.equal(ff.browser_specific_settings.gecko.strict_min_version, "140.0");
  assert.deepEqual(ff.browser_specific_settings.gecko.data_collection_permissions, {
    required: ["financialAndPaymentInfo"],
  });
});

test("Firefox ships the same wallet: version, permissions, hosts and content scripts unchanged", () => {
  const ff = firefoxManifest(chrome);
  assert.equal(ff.version, chrome.version);
  assert.equal(ff.manifest_version, 3);
  assert.deepEqual(ff.permissions, ["storage", "alarms"]);
  assert.deepEqual(ff.host_permissions, chrome.host_permissions);
  assert.deepEqual(ff.content_scripts, chrome.content_scripts);
  // The MAIN-world Wallet Standard script is the reason for the Firefox 140 floor.
  assert.ok(ff.content_scripts.some((c: { world?: string }) => c.world === "MAIN"));
  // Input manifest is not mutated.
  assert.equal(chrome.background.service_worker, "background.js");
  assert.equal(chrome.browser_specific_settings, undefined);
});

test("a manifest without a service worker fails the Firefox build loudly", () => {
  assert.throws(() => firefoxManifest({ background: {} }), /no background\.service_worker/);
});
