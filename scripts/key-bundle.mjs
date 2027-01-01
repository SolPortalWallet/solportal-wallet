// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit M6: key-handling code ships in its own, separately loaded `keystore` chunk.
 *
 * The web app (vite.config.ts) and the extension pages (extension/build.mjs) both pass
 * `isKeystoreModule` to the bundler, which groups the matched modules into one chunk. The app
 * reaches that chunk only through import() (see scripts/key-bundle.test.mjs), so the keystore,
 * vault, signer and keyring load on their own, after the rest of the app, together with only the
 * crypto packages they need.
 *
 * Packages the startup bundle also uses (@solana/web3.js, @noble/hashes, the BIP39 wordlist for the
 * backup quiz) are deliberately not matched: grouping them here would pull this chunk in at startup.
 */
import { realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const KEYSTORE_CHUNK = "keystore";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Key-handling app modules (repo-relative). */
export const KEY_MODULE_PATHS = [
  "extension/src/shared/keys.ts",
  "extension/src/shared/vault.ts",
  "extension/src/shared/sign.ts",
  "src/lib/vela/mainnet-keyring.ts",
  "src/lib/vela/mainnet-vault.ts",
  "src/lib/vela/mainnet-multichain.ts",
  "src/lib/vela/companion-keys.ts",
  // Telegram GRAM claim links slice 1: shared v4R2 identity the signer imports. Grouped with
  // the keystore or the bundler parks it in the mainnet chunk and the chunks import each
  // other (scripts/keystore-chunk.test.mjs). Later slices must re-check what a public
  // receiver page loads before importing ton-claim-link.ts.
  "src/lib/vela/ton-v4r2.ts",
  // PR3 ETH: dependency-free cap/RLP/decode-check the signer imports; grouped
  // with the keystore for the same cycle reason as ton-v4r2.ts.
  "src/lib/vela/eth-send.ts",
  // BNB PancakeSwap swap: dependency-free cap/calldata/decode-check the signer imports.
  "src/lib/vela/bnb-swap.ts",
  "src/lib/vela/btc-send.ts",
];
const KEY_FILES = new Set(KEY_MODULE_PATHS.map((p) => resolve(root, p)));

/**
 * Crypto packages only key-handling code uses: SLIP-0010 HD derivation (micro-ed25519-hdkey and its own
 * nested @noble copies), BIP39 (not its wordlists), the top-level @noble/hashes 2.x (imported only by
 * @scure/bip39 and @noble/curves 2.x), and the top-level @noble/curves 2.x that only the message signer
 * imports, plus @scure/bip32 and @scure/base, which only the multichain address derivation
 * (src/lib/vela/mainnet-multichain.ts) imports, @ton/core is NOT grouped here: it is
 * CommonJS and the signer loads it with import(), so it gets its own lazy chunk on first send. web3.js carries its own nested @noble/curves 1.x and @noble/hashes 1.x, which are not matched
 * (anchored at the repo's top-level node_modules). Leaving a key-only package out of this list gives it
 * a chunk of its own that imports back from the keystore chunk: a cycle that throws at load
 * (scripts/keystore-chunk.test.mjs).
 */
const KEY_ONLY_PACKAGE =
  /^node_modules\/(?:micro-ed25519-hdkey|@noble\/ed25519|@noble\/hashes|@noble\/curves|@scure\/bip32|@scure\/base|@scure\/bip39(?!\/wordlists))\//;

/** The top-level node_modules, by path and by real path (it may be a symlink, e.g. in a shared worktree). */
const NODE_MODULES = [resolve(root, "node_modules")];
try {
  NODE_MODULES.push(realpathSync(NODE_MODULES[0]));
} catch {
  /* no node_modules yet */
}

/** `id` as "node_modules/<pkg>/..." when it sits in the top-level node_modules, else repo-relative. */
function packagePath(file) {
  for (const nm of NODE_MODULES) {
    if (file.startsWith(nm + sep))
      return `node_modules/${file
        .slice(nm.length + 1)
        .split(sep)
        .join("/")}`;
  }
  return relative(root, file).split(sep).join("/");
}

/** True when the bundler should place module `id` in the keystore chunk. */
export function isKeystoreModule(id) {
  const file = resolve(id.replace(/^\0/, "").split("?")[0]);
  if (KEY_FILES.has(file)) return true;
  return KEY_ONLY_PACKAGE.test(packagePath(file));
}
