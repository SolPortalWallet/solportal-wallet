// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { projectRoot } from "./with-app-env.mjs";

/**
 * Audit finding M6 (part B): key-handling code ships in its own, separately loaded bundle.
 *
 * 1. Nothing the app loads at startup (the router, its route files and everything they import
 *    statically) reaches the keystore, the vault, the signer, the keyring or the in-memory mainnet
 *    session. Those load only behind a dynamic import().
 * 2. The key-handling modules themselves pull in nothing beyond the crypto packages they need, plus
 *    a short list of small, dependency-free helpers.
 * 3. The build groups exactly those modules (and the key-only crypto packages) into one `keystore`
 *    chunk, and keeps everything the app loads at startup out of it.
 *
 * The import graph comes from the TypeScript parser: type-only imports are ignored (they vanish at
 * build time) and import() calls are dynamic edges, which the startup walk does not follow.
 */
const root = projectRoot();

/** The key-handling modules: mnemonic/HD derivation, the AES-GCM vault, signing, the keyring, vault records. */
const KEY_MODULES = [
  "extension/src/shared/keys.ts",
  "extension/src/shared/vault.ts",
  "extension/src/shared/sign.ts",
  "src/lib/vela/mainnet-keyring.ts",
  "src/lib/vela/mainnet-vault.ts",
  "src/lib/vela/mainnet-multichain.ts",
  "src/lib/vela/companion-keys.ts",
];
/** Holds the decrypted keypair in memory; reached only through src/lib/vela/mainnet-lazy.ts. */
const SESSION_MODULE = "src/lib/vela/mainnet.ts";

/** What the web app loads up front. routeTree.gen.ts is followed from router.tsx. */
const APP_STARTUP_ROOTS = [
  "src/router.tsx",
  "src/routes/__root.tsx",
  "src/routes/index.tsx",
  "src/routes/xray.tsx",
];
/** Extension scripts that run in web pages or the approval window and never need key material. */
const EXT_KEYLESS_ROOTS = [
  "extension/src/inpage/index.ts",
  "extension/src/content/index.ts",
  "extension/src/ui/approve.tsx",
];

/** Packages the key-handling modules may load. */
const KEY_PACKAGES = new Set([
  "@noble/curves",
  "@noble/hashes",
  "@scure/bip39",
  "@scure/bip32",
  "@scure/base",
  "micro-ed25519-hdkey",
  "@solana/web3.js",
  "buffer",
  // PR B: TON cells, lazily loaded by the keystore signer only.
  "@ton/core",
]);
/** Small app helpers the key-handling modules may load (no UI, no network, no storage of their own). */
const KEY_HELPERS = new Set([
  "src/lib/vela/crypto.ts",
  "src/lib/vela/mainnet-core.ts",
  "src/lib/vela/mainnet-faceid.ts",
  "extension/src/shared/networks.ts",
  // Round 3: dependency-free password rules that mainnet-core.ts uses for checkPassword.
  "extension/src/shared/password-strength.ts",
  "extension/src/shared/phrase.ts",
  "extension/src/shared/vault-error.ts",
  "extension/src/shared/summary.ts",
  "extension/src/shared/tx-risk.ts",
  // Audit H1: dependency-free compute-budget reader + priority caps used by the dApp beta check.
  "src/lib/vela/priority-fee.ts",
  // Audit B-M2: import-free pinned USDT master/code + local jetton-wallet derivation.
  "src/lib/vela/ton-usdt-wallet.ts",
  // Import-free TON address codec + claim pins (fee wallet, testnet sender subwallet) read by the claim funding signer.
  "src/lib/vela/ton-address-codec.ts",
  // Import-free SIMD-0437 rent fallback constants used by mainnet-core.ts.
  "src/lib/vela/rent.ts",
  // Security doors: the shared Terms ack (version import only), used by mainnet-core.ts.
  "src/lib/vela/terms-ack.ts",
  // Telegram GRAM claim links slice 1: shared v4R2 identity (code cell, wallet_id,
  // StateInit hash) for the keystore signer and the one-time claim wallet; pure,
  // sha256 from sha256.ts.
  "src/lib/vela/ton-v4r2.ts",
  // PR3: dependency-free ETH cap/RLP/decode-check read by the keystore signer.
  "src/lib/vela/eth-send.ts",
  // BNB PancakeSwap: dependency-free cap/calldata/decode-check read by the keystore signer.
  "src/lib/vela/bnb-swap.ts",
  "src/lib/vela/btc-send.ts",
  // BTC claim PR2: import-free x1m fragment rules read by the keystore
  // claim funding/sweep signer (isBtcClaimKey) — pure, no dependencies.
  "src/lib/vela/btc-claim-link.ts",
  "src/lib/vela/sha256.ts",
]);

const EXTS = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"];

/** A local file path (repo-relative), a package name, or null for assets and virtual modules. */
function resolveSpecifier(fromRel, spec) {
  if (/\.(css|svg|png|jpe?g|webp|woff2?)(\?.*)?$/.test(spec) || spec.includes("?")) return null;
  let base;
  if (spec.startsWith("@/")) base = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(root, dirname(fromRel), spec);
  else {
    const parts = spec.split("/");
    return { pkg: spec.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0] };
  }
  for (const ext of EXTS) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return { file: relative(root, p) };
  }
  return null;
}

const cache = new Map();
/** Static value edges and dynamic edges of one file. */
function edges(rel) {
  if (cache.has(rel)) return cache.get(rel);
  const text = readFileSync(join(root, rel), "utf8");
  const sf = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out = { static: [], dynamic: [] };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const c = node.importClause;
      const typeOnly =
        c &&
        (c.isTypeOnly ||
          (!c.name &&
            c.namedBindings &&
            ts.isNamedImports(c.namedBindings) &&
            c.namedBindings.elements.length > 0 &&
            c.namedBindings.elements.every((e) => e.isTypeOnly)));
      if (!typeOnly) out.static.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const typeOnly =
        node.isTypeOnly ||
        (node.exportClause &&
          ts.isNamedExports(node.exportClause) &&
          node.exportClause.elements.length > 0 &&
          node.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) out.static.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      out.dynamic.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const res = {
    static: out.static.map((s) => resolveSpecifier(rel, s)).filter(Boolean),
    dynamic: out.dynamic.map((s) => resolveSpecifier(rel, s)).filter(Boolean),
  };
  cache.set(rel, res);
  return res;
}

/** Every file and package reachable from `roots` over static edges, with one importer chain per file. */
function staticClosure(roots) {
  const files = new Map(roots.map((r) => [r, [r]]));
  const pkgs = new Map();
  const queue = [...roots];
  while (queue.length) {
    const cur = queue.shift();
    for (const e of edges(cur).static) {
      if (e.pkg) {
        if (!pkgs.has(e.pkg)) pkgs.set(e.pkg, [...files.get(cur), e.pkg]);
      } else if (!files.has(e.file)) {
        files.set(e.file, [...files.get(cur), e.file]);
        queue.push(e.file);
      }
    }
  }
  return { files, pkgs };
}

test("every key-handling module exists", () => {
  for (const m of [...KEY_MODULES, SESSION_MODULE])
    assert.ok(existsSync(join(root, m)), `${m} is missing`);
});

test("the web app's startup graph never statically reaches key-handling code", () => {
  const { files } = staticClosure(APP_STARTUP_ROOTS);
  const leaks = [...KEY_MODULES, SESSION_MODULE]
    .filter((m) => files.has(m))
    .map((m) => files.get(m).join(" -> "));
  assert.deepEqual(leaks, [], `key-handling code loads at startup through:\n${leaks.join("\n")}`);
});

test("key-handling code is reached from the app only through import()", () => {
  const { files } = staticClosure(APP_STARTUP_ROOTS);
  const dynamicTargets = new Set();
  for (const f of files.keys())
    for (const e of edges(f).dynamic) if (e.file) dynamicTargets.add(e.file);
  // Whatever the startup graph lazy-loads, the session module must be among the lazy targets' closure.
  const lazy = staticClosure([...dynamicTargets].filter((f) => !files.has(f)));
  assert.ok(
    lazy.files.has(SESSION_MODULE),
    "the mainnet session is not reachable through any import()",
  );
  for (const m of KEY_MODULES.filter((m) => m.startsWith("src/")))
    assert.ok(lazy.files.has(m), `${m} is not reachable through any import()`);
});

test("extension page scripts and the approval window never reach key-handling code", () => {
  const { files } = staticClosure(EXT_KEYLESS_ROOTS);
  const leaks = KEY_MODULES.filter((m) => files.has(m)).map((m) => files.get(m).join(" -> "));
  assert.deepEqual(leaks, [], leaks.join("\n"));
});

test("key-handling modules load only crypto packages and small helpers", () => {
  const { files, pkgs } = staticClosure(KEY_MODULES);
  const extraPkgs = [...pkgs.keys()]
    .filter((p) => !KEY_PACKAGES.has(p))
    .map((p) => pkgs.get(p).join(" -> "));
  const extraFiles = [...files.keys()]
    .filter((f) => !KEY_MODULES.includes(f) && !KEY_HELPERS.has(f))
    .map((f) => files.get(f).join(" -> "));
  assert.deepEqual(extraPkgs, [], `unexpected packages:\n${extraPkgs.join("\n")}`);
  assert.deepEqual(extraFiles, [], `unexpected app modules:\n${extraFiles.join("\n")}`);
});

test("the build puts key-handling code in its own keystore chunk, and nothing from startup", async () => {
  let mod;
  try {
    mod = await import("./key-bundle.mjs");
  } catch (e) {
    assert.fail(`scripts/key-bundle.mjs is missing: ${e.message}`);
  }
  const { isKeystoreModule, KEYSTORE_CHUNK } = mod;
  assert.equal(KEYSTORE_CHUNK, "keystore");
  for (const m of KEY_MODULES)
    assert.ok(isKeystoreModule(join(root, m)), `${m} is not in the keystore chunk`);
  const KEY_ONLY = [
    "node_modules/micro-ed25519-hdkey/esm/index.js",
    "node_modules/micro-ed25519-hdkey/node_modules/@noble/hashes/esm/sha512.js",
    "node_modules/@noble/ed25519/lib/esm/index.js",
    "node_modules/@scure/bip39/index.js",
    // Top-level @noble/hashes (2.x): only @scure/bip39 and the top-level @noble/curves import it.
    "node_modules/@noble/hashes/pbkdf2.js",
    // Top-level @noble/curves (2.x): only the message signer (extension/src/shared/sign.ts) imports it.
    "node_modules/@noble/curves/ed25519.js",
    // Only the multichain receive-address derivation (src/lib/vela/mainnet-multichain.ts) imports these.
    "node_modules/@scure/bip32/index.js",
    "node_modules/@scure/base/index.js",
  ];
  for (const id of KEY_ONLY)
    assert.ok(isKeystoreModule(join(root, id)), `${id} is not in the keystore chunk`);
  // Shared with startup code (web3.js and its own @noble copies, the BIP39 wordlist for the backup quiz):
  // grouping them would drag the keystore chunk in at startup.
  const SHARED = [
    "node_modules/@solana/web3.js/lib/index.browser.esm.js",
    "node_modules/@solana/web3.js/node_modules/@noble/hashes/esm/sha256.js",
    "node_modules/@solana/web3.js/node_modules/@noble/curves/esm/ed25519.js",
    "node_modules/@scure/bip39/wordlists/english.js",
  ];
  for (const id of SHARED)
    assert.equal(
      isKeystoreModule(join(root, id)),
      false,
      `${id} must stay out of the keystore chunk`,
    );
  const { files } = staticClosure(APP_STARTUP_ROOTS);
  const pulled = [...files.keys()].filter((f) => isKeystoreModule(join(root, f)));
  assert.deepEqual(pulled, [], "startup modules matched by the keystore chunk");
  for (const cfg of ["vite.config.ts", "extension/build.mjs"]) {
    assert.match(
      readFileSync(join(root, cfg), "utf8"),
      /isKeystoreModule/,
      `${cfg} does not use the keystore chunk`,
    );
  }
});

// Keep the walker honest: the key modules really are parsed and have edges.
test("import graph walker sees the keystore's crypto imports", () => {
  const e = edges("extension/src/shared/keys.ts")
    .static.map((x) => x.pkg)
    .filter(Boolean);
  assert.ok(e.includes("@scure/bip39") && e.includes("micro-ed25519-hdkey"), e.join(","));
  assert.ok(readdirSync(join(root, "src/routes")).length > 0);
});

/**
 * Security round 3 adds two modules that load at startup by design: the sandbox-phrase seal (store.ts hydrates
 * through it) and the password-upgrade prompt (mainnet-ui.tsx). They must stay free of key-handling code, or
 * they would drag the keystore chunk back into startup. Checked once they exist on main.
 */
const STARTUP_KEYFREE = ["src/lib/vela/sandbox-phrase-seal.ts", "src/lib/vela/password-upgrade.ts"];
test("round-3 startup modules (sandbox phrase seal, password upgrade) stay free of key-handling code", (t) => {
  const present = STARTUP_KEYFREE.filter((m) => existsSync(join(root, m)));
  if (present.length === 0) return t.skip("not on this branch yet");
  const { files } = staticClosure(present);
  const leaks = [...KEY_MODULES, SESSION_MODULE]
    .filter((m) => files.has(m))
    .map((m) => files.get(m).join(" -> "));
  assert.deepEqual(leaks, [], leaks.join("\n"));
});

test("security doors: /burn and X-ray owner actions gate Terms without static mainnet or keystore code", () => {
  const { files } = staticClosure([
    "src/routes/burn.tsx",
    "src/routes/xray.tsx",
    "src/components/vela/xray-owner-actions.tsx",
  ]);
  assert.ok(files.has("src/lib/vela/terms-ack.ts"), "the lightweight ack module is the one the pages use");
  assert.ok(files.has("src/components/vela/external-terms-gate.tsx"));
  const leaks = [...KEY_MODULES, SESSION_MODULE]
    .filter((m) => files.has(m))
    .map((m) => files.get(m).join(" -> "));
  assert.deepEqual(leaks, [], `public pages statically reach key code through:\n${leaks.join("\n")}`);
});
