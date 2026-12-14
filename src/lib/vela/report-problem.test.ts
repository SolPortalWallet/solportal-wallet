// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearSafeError, coarseDevice, formatProblemReport, lastSafeError, recordSafeError, safeBuild, safeRoute } from "./report-problem.ts";

const NOW = new Date("2026-12-13T20:52:00.000Z");
const SECRET = "abandon ability able about above absent absorb abstract absurd abuse access accident";
const ADDRESS = "GD5z4HJRrG6MTwrtceeu3W7mtHwZp7vBtQGkCHJrjJ2c";

describe("Report a problem is allowlist-only", () => {
  it("formats only enums and known shapes", () => {
    clearSafeError();
    const report = formatProblemReport({
      version: "0.2.2 beta",
      build: "390135425501dfbba494d2b5b1575d1d7b2f2043",
      surface: "telegram",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      pathname: "/",
      online: true,
      now: NOW,
    });
    assert.match(report, /Version: 0\.2\.2 beta · build 390135425501/);
    assert.match(report, /Surface: Telegram · iOS · Safari/);
    assert.match(report, /Screen: More \(\/\)/);
    assert.match(report, /Last uncaught app error \(this page load\): none captured/);
  });

  it("secrets, addresses, queries, stacks and raw messages cannot enter", () => {
    clearSafeError();
    recordSafeError(`Error: ${SECRET}`, `/xray?address=${ADDRESS}`, NOW);
    assert.equal(lastSafeError(), null);
    const report = formatProblemReport({
      version: SECRET,
      build: SECRET,
      surface: ADDRESS,
      userAgent: `Evil/${SECRET} ${ADDRESS}`,
      pathname: `/xray/${ADDRESS}?address=${ADDRESS}#${SECRET}`,
      online: "yes",
      now: NOW,
      error: { category: "uncaught-error", service: "app", route: `/${ADDRESS}`, at: NOW.toISOString(), message: SECRET, stack: SECRET } as never,
    });
    for (const leak of [SECRET, ADDRESS, "abandon", "address=", "Evil"]) assert.ok(!report.includes(leak), leak);
    assert.match(report, /Version: unknown · build unknown/);
    assert.match(report, /Screen: More \(other\)/);
  });

  it("records only the two uncaught categories, route allowlisted, in memory", () => {
    clearSafeError();
    recordSafeError("unhandled-rejection", `/token-check?mint=${ADDRESS}`, NOW);
    assert.deepEqual(lastSafeError(), { category: "unhandled-rejection", service: "app", route: "/token-check", at: NOW.toISOString() });
    recordSafeError("api-500-with-detail", "/", NOW);
    assert.equal(lastSafeError()?.category, "unhandled-rejection");
    clearSafeError();
  });

  it("route, build and device helpers fail closed", () => {
    assert.equal(safeRoute("/xray/"), "/xray");
    assert.equal(safeRoute("/api/wallet"), "other");
    assert.equal(safeRoute(null), "other");
    assert.equal(safeBuild("dev"), "dev");
    assert.equal(safeBuild("dpl_abc123"), "dpl_abc123");
    assert.equal(safeBuild("sk-live-secret-token"), "unknown");
    assert.deepEqual(coarseDevice("Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Safari/537.36"), { device: "Android", browser: "Chrome" });
    assert.deepEqual(coarseDevice(undefined), { device: "unknown", browser: "unknown" });
  });

  it("the module and button send and store nothing", () => {
    const lib = readFileSync(new URL("./report-problem.ts", import.meta.url), "utf8");
    const ui = readFileSync(new URL("../../components/vela/report-problem.tsx", import.meta.url), "utf8");
    for (const source of [lib, ui]) {
      assert.doesNotMatch(source, /fetch\(|sendBeacon|localStorage|sessionStorage|initData|location\.search|location\.hash|location\.href/);
    }
    assert.match(ui, /Nothing is sent\. Review before sharing\. Never add your recovery phrase\./);
    assert.match(ui, /<textarea/);
    assert.match(ui, /readOnly/);
  });
});
