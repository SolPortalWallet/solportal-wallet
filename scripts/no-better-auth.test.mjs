// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { projectRoot } from "./with-app-env.mjs";

/**
 * Audit finding M7: the shipped app never turns sign-in on
 * (`.grok/app-env.json` pins `VITE_AUTH_ENABLED=false`), so the Better Auth
 * login library and its add-ons were dead weight that carried the last
 * critical `npm audit` alert. These checks keep it from creeping back in.
 */
const root = projectRoot();
const SCANNED = ["src", "server", "extension", "scripts", "vite.config.ts"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".output", ".tanstack", "public"]);
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const THIS_FILE = "scripts/no-better-auth.test.mjs";
/** `from "better-auth…"`, `import("better-auth…")`, `require("@better-auth/…")`. */
const BETTER_AUTH_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'](?:better-auth|@better-auth\/[^"']+)(?:\/[^"']*)?["']/;

function* codeFiles(path) {
  const stat = statSync(path);
  if (stat.isFile()) {
    if (CODE.test(path)) yield path;
    return;
  }
  for (const entry of readdirSync(path)) {
    if (SKIP_DIRS.has(entry)) continue;
    yield* codeFiles(join(path, entry));
  }
}

test("no app, server, extension or script code imports better-auth", () => {
  const offenders = [];
  for (const target of SCANNED) {
    for (const file of codeFiles(join(root, target))) {
      const rel = relative(root, file);
      if (rel === THIS_FILE) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (BETTER_AUTH_IMPORT.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  assert.deepEqual(offenders, [], `better-auth is still imported:\n${offenders.join("\n")}`);
});

test("package.json and package-lock.json carry no better-auth packages", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const declared = Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.optionalDependencies,
    ...pkg.peerDependencies,
  }).filter((name) => name === "better-auth" || name.startsWith("@better-auth/"));
  assert.deepEqual(declared, [], "package.json still declares better-auth packages");

  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const locked = Object.keys(lock.packages ?? {}).filter((path) =>
    /(?:^|\/)node_modules\/(?:better-auth|@better-auth\/[^/]+)$/.test(path),
  );
  assert.deepEqual(locked, [], "package-lock.json still installs better-auth packages");
});

test("the dev server no longer wires the Better Auth /auth/popup handler", () => {
  const viteConfig = readFileSync(join(root, "vite.config.ts"), "utf8");
  assert.ok(
    !/src\/lib\/auth\/popup\.server|authPopupPlugin/.test(viteConfig),
    "vite.config.ts still loads the Better Auth /auth/popup handler",
  );
});
