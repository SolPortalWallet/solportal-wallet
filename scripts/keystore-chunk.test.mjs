// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createBuilder } from "vite";
import { KEYSTORE_CHUNK } from "./key-bundle.mjs";
import { projectRoot } from "./with-app-env.mjs";

/**
 * Audit M6 follow-up: the built `keystore` chunk must load on its own.
 *
 * scripts/key-bundle.test.mjs checks which modules the grouping rule matches. This test checks what the
 * bundler actually emits from it. If a package that only key code uses is left out of the group, the
 * bundler gives it its own chunk, and that chunk imports helpers back from `keystore`. The two chunks then
 * import each other, so one of them evaluates first and reads the other's bindings before they exist. With
 * @noble/curves 2.x this crashed the Mainnet screen in production with `"hash" function param is required`,
 * even though unit tests, typecheck and the build itself all passed.
 *
 * The client bundle is built in memory (`write: false`): about 2 s, nothing written to .vercel/, and no Nitro
 * server build or DB migrations. So it can run in npm test, which is where CI runs it. It checks the chunk graph
 * rather than evaluating the chunk: the keystore chunk imports the router chunk, which boots the whole React app,
 * so running it in Node would need a full DOM (jsdom/happy-dom are not dependencies). A real page load is a
 * manual preview check; the chunk graph is the cause, and it is cheap and deterministic to check.
 */
const root = projectRoot();

/** @type {import("rolldown").OutputChunk[]} */
let chunks = [];

before(async () => {
  const builder = await createBuilder({
    root,
    logLevel: "error",
    environments: { client: { build: { write: false } } },
  });
  const result = await builder.build(builder.environments.client);
  chunks = (Array.isArray(result) ? result : [result])
    .flatMap((o) => o.output)
    .filter((c) => c.type === "chunk");
});

function keystoreChunk() {
  const found = chunks.filter((c) => c.name === KEYSTORE_CHUNK);
  assert.equal(
    found.length,
    1,
    `expected exactly one "${KEYSTORE_CHUNK}" chunk, got ${found.map((c) => c.fileName)}`,
  );
  return found[0];
}

test("no chunk the keystore imports statically imports the keystore back (no import cycle)", () => {
  const keystore = keystoreChunk();
  const byFile = new Map(chunks.map((c) => [c.fileName, c]));
  for (const start of keystore.imports) {
    const seen = new Set();
    const stack = [[start]];
    while (stack.length) {
      const path = stack.pop();
      const file = path[path.length - 1];
      if (file === keystore.fileName)
        assert.fail(`import cycle: ${[keystore.fileName, ...path].join(" -> ")}`);
      if (seen.has(file)) continue;
      seen.add(file);
      for (const next of byFile.get(file)?.imports ?? []) stack.push([...path, next]);
    }
  }
});

test("the top-level @noble/curves (used only by the signer) is bundled inside the keystore chunk", () => {
  const keystore = keystoreChunk();
  const curves = chunks.filter((c) =>
    c.moduleIds.some(
      (id) => /[\\/]node_modules[\\/]@noble[\\/]curves[\\/]/.test(id) && !/web3\.js/.test(id),
    ),
  );
  assert.deepEqual(
    curves.map((c) => c.fileName),
    [keystore.fileName],
  );
});
