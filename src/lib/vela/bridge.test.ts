// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { advertisedChains, checkBridgeChain, ERR_CHAIN, ERR_REJECTED, ERR_UNAVAILABLE, messagePreview, originOf, parseBridgeRequest, rejectMessage } from "@/lib/vela/bridge";
import { capStatus, MAINNET_BETA_CAP_SOL } from "../../../extension/src/shared/networks.ts";

test("chain advertisement: mainnet only when the Mainnet Wallet is active; sandbox advertises nothing", () => {
  assert.deepEqual(advertisedChains("mainnet"), ["solana:mainnet"]);
  assert.deepEqual(advertisedChains("sandbox"), []);
});

test("chain check: mainnet or unspecified pass; devnet and others get 4901; sandbox gets 4900", () => {
  assert.equal(checkBridgeChain(undefined, "mainnet"), null);
  assert.equal(checkBridgeChain("solana:mainnet", "mainnet"), null);
  assert.deepEqual(checkBridgeChain("solana:devnet", "mainnet"), ERR_CHAIN);
  assert.deepEqual(checkBridgeChain("solana:mainnet", "sandbox"), ERR_UNAVAILABLE);
});

test("reject answers with code 4001", () => {
  const m = rejectMessage("abc");
  assert.equal(m.source, "vela-host");
  assert.ok("ok" in m && m.ok === false && m.error.code === 4001);
  assert.equal(ERR_REJECTED.code, 4001);
});

test("request parsing accepts well-formed requests and drops anything else", () => {
  assert.ok(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "standard:connect" }));
  assert.ok(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "solana:signMessage", payload: { message: "aGk=" } }));
  assert.ok(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "solana:signAndSendTransaction", payload: { transaction: "AQID", chain: "solana:mainnet" } }));
  assert.equal(parseBridgeRequest({ source: "other", id: "1", method: "standard:connect" }), null);
  assert.equal(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "eth_sign" }), null);
  assert.equal(parseBridgeRequest({ source: "vela-inpage", id: "x".repeat(65), method: "standard:connect" }), null);
  assert.equal(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "solana:signMessage", payload: { message: "not base64!" } }), null);
  assert.equal(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "solana:signTransaction", payload: { transactions: [] } }), null);
  assert.equal(parseBridgeRequest({ source: "vela-inpage", id: "1", method: "solana:signMessage", payload: { message: "aGk=", chain: 5 } }), null);
  assert.equal(parseBridgeRequest(null), null);
});

test("message preview: readable text as text, binary as hex", () => {
  assert.deepEqual(messagePreview(new TextEncoder().encode("Sign in")), { text: "Sign in", utf8: true });
  assert.deepEqual(messagePreview(new Uint8Array([0, 255, 1])), { text: "00ff01", utf8: false });
  assert.equal(originOf("https://jup.ag/swap?x=1"), "https://jup.ag");
  assert.equal(originOf("javascript:alert(1)"), null);
});

test("dApp outflow cap (shared with the extension): 0.5 SOL out of the wallet, fee included (audit H1)", () => {
  const under = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.5, feeSol: 0.000005 } }, "mainnet");
  assert.equal(under.overCap, false);
  const withFee = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.500005, feeSol: 0.000005 } }, "mainnet");
  assert.equal(withFee.overCap, true);
  const over = capStatus({ signerIsFeePayer: true, decodedOutSol: 0, simulation: { ok: true, solDelta: -0.6, feeSol: 0.000005 } }, "mainnet");
  assert.equal(over.overCap, true);
  const decoded = capStatus({ signerIsFeePayer: true, decodedOutSol: MAINNET_BETA_CAP_SOL + 0.1, simulation: { ok: false } }, "mainnet");
  assert.equal(decoded.overCap, true);
  assert.equal(decoded.needsSimAck, true);
});
