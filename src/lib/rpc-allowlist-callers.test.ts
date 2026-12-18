// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Guard: every Solana Connection method the client calls must map to an RPC method on
 * the /api/rpc proxy allowlist. getTransaction shipped in claim proof (#363) without
 * being allowlisted, so the proxy refused every lookup and Joe's phone showed
 * "Couldn't load transactions" on every claimed dispatch (2026-12-18). A new caller
 * must fail here, in CI, not silently on a phone.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Connection } from "@solana/web3.js";
import { RPC_ALLOWED_METHODS, RPC_MAX_BATCH } from "./rpc-proxy.server.ts";
import { PARSED_TX_BATCH, parsedTxBatches } from "@/lib/vela/mainnet";

/** Client Connection method -> JSON-RPC method it sends through the proxy. */
const CONNECTION_TO_RPC: Record<string, string> = {
  getAccountInfo: "getAccountInfo",
  getParsedAccountInfo: "getAccountInfo",
  getAddressLookupTable: "getAccountInfo",
  getBalance: "getBalance",
  getBlockHeight: "getBlockHeight",
  getFeeForMessage: "getFeeForMessage",
  getLatestBlockhash: "getLatestBlockhash",
  getMinimumBalanceForRentExemption: "getMinimumBalanceForRentExemption",
  getMultipleAccountsInfo: "getMultipleAccounts",
  getParsedTokenAccountsByOwner: "getTokenAccountsByOwner",
  getTokenAccountsByOwner: "getTokenAccountsByOwner",
  getRecentPrioritizationFees: "getRecentPrioritizationFees",
  getSignatureStatuses: "getSignatureStatuses",
  getSignaturesForAddress: "getSignaturesForAddress",
  getTransaction: "getTransaction",
  getParsedTransaction: "getTransaction",
  getParsedTransactions: "getTransaction",
  simulateTransaction: "simulateTransaction",
  sendRawTransaction: "sendTransaction",
  // Connection.sendTransaction/sendEncodedTransaction end in the same RPC call.
  // (The TON connector's same-named method also matches the scan; it is not Solana
  // and never reaches this proxy — the mapping is harmless either way.)
  sendTransaction: "sendTransaction",
  sendEncodedTransaction: "sendTransaction",
};

/**
 * Connection methods that never reach the mainnet proxy: the Falcon vault is
 * devnet-gated (assertDevnetGenesis) and talks to the devnet connection only.
 * They may appear only in the files named here; anywhere else is a new caller
 * that needs an allowlist decision.
 */
const DEVNET_ONLY: Record<string, string[]> = {
  getSlot: ["src/lib/vela/quantum-vault.ts"],
  getGenesisHash: ["src/lib/vela/quantum-vault.ts"],
};

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(`${ROOT}${dir}`, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(rel);
  }
  return out;
}

describe("rpc allowlist covers every client Connection caller", () => {
  it("every Connection method called in src/ and extension/src is allowlisted (or named devnet-only)", () => {
    // Enumerate from the library surface, not this file's table: a brand-new method
    // (getBlockTime, confirmTransaction, ...) must fail here until someone maps it,
    // allowlists it, or proves it never reaches the mainnet proxy. Scanning only the
    // table would miss exactly the failure class that shipped this bug.
    const methods = Object.getOwnPropertyNames(Connection.prototype).filter(
      (m) => !m.startsWith("_") && m !== "constructor" && m !== "commitment" && m !== "rpcEndpoint",
    );
    assert.ok(methods.includes("getTransaction") && methods.length > 50, "Connection surface enumeration is blind");
    const callRe = new RegExp(`\\.(${methods.join("|")})\\s*\\(`, "g");
    const seen = new Set<string>();
    for (const rel of [...sourceFiles("src"), ...sourceFiles("extension/src")]) {
      const text = readFileSync(`${ROOT}${rel}`, "utf8");
      for (const match of text.matchAll(callRe)) {
        const method = match[1];
        seen.add(method);
        const devnetFiles = DEVNET_ONLY[method];
        if (devnetFiles) {
          assert.ok(devnetFiles.includes(rel), `${method} is devnet-only but is called in ${rel} — allowlist it or prove it never reaches the mainnet proxy`);
          continue;
        }
        const rpc = CONNECTION_TO_RPC[method];
        assert.ok(rpc, `${rel} calls Connection.${method}, which is not mapped in rpc-allowlist-callers.test.ts — map it and allowlist its RPC method, or prove it never reaches the mainnet proxy`);
        assert.ok(RPC_ALLOWED_METHODS.has(rpc), `${rel} calls Connection.${method} -> ${rpc}, which /api/rpc refuses`);
      }
    }
    // The scan must actually find the callers it exists for, or it guards nothing.
    for (const method of ["getTransaction", "getParsedTransactions", "getSignaturesForAddress", "sendRawTransaction"]) {
      assert.ok(seen.has(method), `scan found no ${method} caller — the guard is blind`);
    }
  });

  it("parsed-transaction batches fit the proxy batch cap", () => {
    assert.equal(PARSED_TX_BATCH, RPC_MAX_BATCH);
    const sigs = Array.from({ length: 10 }, (_, i) => `sig${i}`);
    const batches = parsedTxBatches(sigs);
    assert.deepEqual(batches.map((b) => b.length), [5, 5]);
    assert.deepEqual(batches.flat(), sigs);
    assert.deepEqual(parsedTxBatches([]), []);
    assert.deepEqual(parsedTxBatches(["a"]), [["a"]]);
  });
});
