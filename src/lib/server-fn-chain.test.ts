// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createServerFn } from "@tanstack/react-start";

// Guards against a TanStack Start upgrade renaming a server-function builder method (e.g.
// `.inputValidator` -> `.validator`). Vite builds such code fine and it only throws a TypeError when
// the route module loads in production, so check every chained call against the installed runtime.

const SRC = fileURLToPath(new URL("../", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.ts$/.test(e.name) && !e.name.endsWith(".d.ts")
      ? [p]
      : [];
  });
}

/** Index just past the `)` that closes the `(` at `open`. */
function skipParens(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return i + 1;
  }
  throw new Error("unbalanced parentheses");
}

/** Method names chained onto each `createServerFn(...)` call in `src`. */
function serverFnChains(src: string): string[][] {
  const chains: string[][] = [];
  for (const m of src.matchAll(/\bcreateServerFn\s*\(/g)) {
    let i = skipParens(src, m.index + m[0].length - 1);
    const chain: string[] = [];
    for (let c; (c = /^\s*\.\s*(\w+)\s*\(/.exec(src.slice(i)));) {
      chain.push(c[1]);
      i = skipParens(src, i + c[0].length - 1);
    }
    chains.push(chain);
  }
  return chains;
}

test("serverFnChains reads the methods chained onto createServerFn", () => {
  const src = `const a = createServerFn({ method: "GET" })\n  .inputValidator((x: T) => f(x))\n  .handler(async ({ data }) => g(data));`;
  assert.deepEqual(serverFnChains(src), [["inputValidator", "handler"]]);
});

test("every createServerFn builder method the app calls exists in the installed TanStack Start", () => {
  const builder = createServerFn({ method: "GET" }) as unknown as Record<string, unknown>;
  const used: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const src = readFileSync(file, "utf8");
    if (!src.includes("createServerFn")) continue;
    for (const chain of serverFnChains(src)) {
      for (const method of chain) {
        used.push(method);
        assert.equal(
          typeof builder[method],
          "function",
          `${relative(SRC, file)} calls createServerFn().${method}(), which the installed @tanstack/react-start does not provide`,
        );
      }
    }
  }
  assert.ok(
    used.includes("handler"),
    "expected to find at least one createServerFn().handler() call",
  );
});
