// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Stale-zip and Node pin (2026-12-16): no built extension zip in the tree, a narrow
 * gitignore, this test (run in CI) refusing a committed one — the GitHub App cannot edit workflows, store docs that build from current
 * source, and Node 26 pinned the same way in engines, .nvmrc and CI.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");

describe("no committed extension zip", () => {
  it("the stale zip is gone and no zip sits at the extension root", () => {
    assert.equal(existsSync(new URL("extension/solportal-extension.zip", root)), false);
    assert.deepEqual(readdirSync(new URL("extension/", root)).filter((f) => f.endsWith(".zip")), []);
  });

  it("gitignore is narrow (extension root only) and this CI-run test fails on a committed zip there", () => {
    const ignore = read(".gitignore");
    assert.match(ignore, /^extension\/\*\.zip$/m);
    assert.doesNotMatch(ignore, /^\*\.zip$/m, "fixtures elsewhere stay visible");
    assert.doesNotMatch(ignore, /extension\/\*\*\/\*\.zip/);
    // The zip-absence assertion above runs in CI's test job, so a committed
    // root extension zip fails CI without a workflow edit.
  });

  it("store docs build from current source and claim no store equivalence", () => {
    const docs = read("extension/STORE_SUBMISSION.md");
    assert.match(docs, /no zip is committed/);
    assert.match(docs, /npm run package:ext/);
    assert.match(docs, /not claimed to be identical to any build already in the store/);
    assert.match(docs, /Do not load an old zip/);
    assert.doesNotMatch(docs, /unzip `solportal-extension\.zip` and load/);
    assert.doesNotMatch(docs, /kept unchanged/);
  });
});

describe("Node 26 pin", () => {
  it("engines, .nvmrc and CI all say 26", () => {
    const pkg = JSON.parse(read("package.json")) as { engines?: { node?: string } };
    assert.equal(pkg.engines?.node, "26.x");
    assert.equal(read(".nvmrc").trim(), "26");
    assert.match(read(".github/workflows/ci.yml"), /node-version: "26"/);
  });
});
