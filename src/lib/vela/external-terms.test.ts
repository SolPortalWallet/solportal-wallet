// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Security doors: an outside wallet connects and signs only under the current Terms. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TERMS_VERSION } from "../../../extension/src/shared/networks.ts";

const mem = new Map<string, string>();
let refuseWrites = false;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (refuseWrites) throw new Error("storage refused");
    mem.set(k, String(v));
  },
  removeItem: (k: string) => void mem.delete(k),
};
const ack = await import("@/lib/vela/terms-ack");
const wallets = await import("@/lib/vela/external-wallets");

const account = { address: "So11111111111111111111111111111111111111112", chains: ["solana:mainnet"] };

function mockWallet(kind: "sign" | "signAndSend" = "sign") {
  const calls = { connect: 0, sign: 0, disconnect: 0 };
  const features: Record<string, unknown> = {
    "standard:connect": {
      connect: async () => {
        calls.connect++;
        return { accounts: [account] };
      },
    },
    "standard:disconnect": {
      disconnect: async () => {
        calls.disconnect++;
      },
    },
  };
  if (kind === "sign")
    features["solana:signTransaction"] = {
      supportedTransactionVersions: ["legacy"],
      signTransaction: async () => {
        calls.sign++;
        return [{ signedTransaction: new Uint8Array([1, 2, 3]) }];
      },
    };
  else
    features["solana:signAndSendTransaction"] = {
      supportedTransactionVersions: ["legacy"],
      signAndSendTransaction: async () => {
        calls.sign++;
        return [{ signature: new Uint8Array([4, 5, 6]) }];
      },
    };
  const wallet = { name: "Mock", icon: "", chains: ["solana:mainnet"], accounts: [account], features };
  return { calls, detected: { name: "Mock", icon: "", wallet } as never, connected: { name: "Mock", icon: "", address: account.address, account, wallet } as never };
}

const BAD_ACKS = [null, JSON.stringify({ terms: "2026-12-01" }), "{corrupt", JSON.stringify({ terms: true }), JSON.stringify({ terms: 20261216 }), JSON.stringify({ terms: `${TERMS_VERSION} ` }), "true"];
function setAck(value: string | null) {
  if (value === null) mem.delete(ack.MAINNET_TERMS_KEY);
  else mem.set(ack.MAINNET_TERMS_KEY, value);
}

test("old, missing and corrupt acks refuse connect before the wallet is asked", async () => {
  for (const bad of BAD_ACKS) {
    setAck(bad);
    assert.equal(ack.hasCurrentTermsAck(), false, String(bad));
    const m = mockWallet();
    await assert.rejects(wallets.connectWallet(m.detected), /Accept the current Terms of Service first\. Nothing was connected or signed\./);
    assert.equal(m.calls.connect, 0, "the wallet was never asked");
  }
});

test("old, missing and corrupt acks refuse both signing paths, even a signer built earlier", async () => {
  setAck(JSON.stringify({ terms: TERMS_VERSION }));
  const sign = mockWallet("sign");
  const signer = wallets.walletSigner(sign.connected);
  const send = mockWallet("signAndSend");
  const sendSigner = wallets.walletSigner(send.connected);
  for (const bad of BAD_ACKS) {
    setAck(bad);
    await assert.rejects(signer.signTransaction!(new Uint8Array([0])), /current Terms/);
    await assert.rejects(sendSigner.signAndSend!(new Uint8Array([0])), /current Terms/);
  }
  assert.deepEqual([sign.calls.sign, send.calls.sign], [0, 0], "no signature was ever requested");
});

test("the exact current ack connects and signs once, with no second prompt record", async () => {
  mem.clear();
  assert.equal(ack.saveCurrentTermsAck(), true);
  assert.equal(ack.hasCurrentTermsAck(), true);
  assert.deepEqual([...mem.keys()], ["solportal.mainnet.terms.v1"], "the same record internal mainnet reads");
  const m = mockWallet();
  const connected = await wallets.connectWallet(m.detected);
  assert.equal(connected.address, account.address);
  assert.deepEqual(await wallets.walletSigner(connected).signTransaction!(new Uint8Array([0])), new Uint8Array([1, 2, 3]));
  assert.deepEqual([m.calls.connect, m.calls.sign], [1, 1]);
});

test("a refused save stays gated; disconnect is always free", async () => {
  mem.clear();
  refuseWrites = true;
  assert.equal(ack.saveCurrentTermsAck(), false);
  refuseWrites = false;
  assert.equal(ack.hasCurrentTermsAck(), false);
  const m = mockWallet();
  await wallets.disconnectWallet(m.connected);
  assert.equal(m.calls.disconnect, 1, "no Terms needed to walk away");
});

test("wiring: read-only stays free, auto-connect waits for Agree and keeps its one try (source guard)", () => {
  const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  const burn = read("src/components/vela/external-incinerator-view.tsx");
  const effect = burn.slice(burn.indexOf("const autoTried"), burn.indexOf("async function connect("));
  assert.ok(effect.indexOf('terms.acked !== true') < effect.indexOf("autoTried.current = true"), "gate before the one try is spent");
  assert.match(effect, /\[wallets, connected, terms\.acked\]/, "Agree resumes the auto-connect");
  assert.ok(burn.indexOf("Check rent first, read-only") < burn.indexOf("<ExternalTermsGate"), "the read-only door is above the gate");
  const xray = read("src/components/vela/xray-owner-actions.tsx");
  assert.ok(xray.indexOf("<ExternalTermsGate") < xray.indexOf("wallets.map"), "no wallet list before Terms");
  const gate = read("src/components/vela/external-terms-gate.tsx");
  assert.match(gate, /18 or older \(SolPortal is 18\+ only, with no parent-or-guardian exception\)/);
  assert.match(gate, /TERMS_URL/);
  assert.match(gate, /Read-only scans still work/);
  assert.match(gate, /Review Terms/);
  assert.match(gate, /disabled=\{!checked\}/);
  // The lightweight module really is lightweight.
  const mod = read("src/lib/vela/terms-ack.ts");
  assert.deepEqual([...mod.matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]), ["../../../extension/src/shared/networks.ts"]);
  // Internal and external doors read the same record through the same module.
  assert.match(read("src/lib/vela/mainnet.ts"), /hasCurrentTermsAck\(\)/);
  assert.match(read("src/lib/vela/external-wallets.ts"), /assertExternalTerms\(\)/);
});
