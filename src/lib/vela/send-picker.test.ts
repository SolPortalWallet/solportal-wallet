// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  groupSendPicker,
  sendPickerBalanceLabel,
  sendPickerUsdLabel,
  SEND_PICKER_TABS,
  type SendPickerItem,
} from "./send-picker.ts";

const item = (patch: Partial<SendPickerItem>): SendPickerItem => ({
  id: "mint", symbol: "USDC", name: "USD Coin", network: "Solana",
  balance: 0, usd: 0, image: null, gatedReason: null, ...patch,
});

test("held sendable coins first, richest first; gated never held", () => {
  const groups = groupSendPicker([
    item({ id: "a", symbol: "SOL", balance: 0.0016, usd: 0.1 }),
    item({ id: "b", symbol: "USDC", balance: 5, usd: 5 }),
    item({ id: "c", symbol: "BONK", balance: 0, usd: 0 }),
    item({ id: "eth.usdc", network: "Ethereum", balance: 9, usd: 9, gatedReason: "coming" }),
    item({ id: "d", symbol: "JUP", balance: null, usd: null }),
  ], "All", "");
  assert.deepEqual(groups.held.map((i) => i.id), ["b", "a"]);
  assert.deepEqual(groups.sendable.map((i) => i.id), ["c", "d"]);
  assert.deepEqual(groups.gated.map((i) => i.id), ["eth.usdc"]);
});

test("tabs filter by network words; search matches symbol, name, network", () => {
  const items = [
    item({ id: "sol-usdc" }),
    item({ id: "eth.usdc", network: "Ethereum", gatedReason: "coming" }),
    item({ id: "btc", symbol: "BTC", name: "Bitcoin", network: "Bitcoin", gatedReason: "coming" }),
  ];
  assert.deepEqual(SEND_PICKER_TABS, ["All", "Solana", "Ethereum", "BNB", "Bitcoin", "TON"]);
  assert.deepEqual(groupSendPicker(items, "Ethereum", "").gated.map((i) => i.id), ["eth.usdc"]);
  assert.deepEqual(groupSendPicker(items, "All", "bitcoin").gated.map((i) => i.id), ["btc"]);
  assert.equal(groupSendPicker(items, "Solana", "usdc").sendable.length, 1);
  assert.equal(groupSendPicker(items, "BNB", "").gated.length, 0);
});

test("unread balance/usd dash, true zero stays zero", () => {
  assert.equal(sendPickerBalanceLabel(item({ balance: null })), "—");
  assert.equal(sendPickerBalanceLabel(item({ balance: 0 })), "0");
  assert.equal(sendPickerBalanceLabel(item({ balance: 0.001624 })), "0.001624");
  assert.equal(sendPickerUsdLabel(item({ usd: null })), "—");
  assert.equal(sendPickerUsdLabel(item({ usd: 0 })), "$0.00");
});

test("picker source: no cap spam, gated explains, exact-identity logos", () => {
  const panel = readFileSync(new URL("../../components/vela/spl-send-panel.tsx", import.meta.url), "utf8");
  const picker = readFileSync(new URL("../../components/vela/send-picker.tsx", import.meta.url), "utf8");
  assert.ok(!panel.includes("cap ≈1 SOL value"), "row cap spam removed");
  assert.ok(!picker.includes("cap ≈1 SOL value"));
  assert.ok(picker.includes("Beta cap shown on review"), "cap once at bottom");
  assert.ok(picker.includes("sending coming"), "gated card wording");
  assert.ok(picker.includes("Tap why"), "gated tap-why");
  // Logo/price attach only on exact mint match in the mainnet panel.
  assert.ok(panel.includes("quote?.mint === token.mint"), "exact-mint quote gate");
  assert.ok(panel.includes("eth.usdc") || panel.includes("OTHER_ECOSYSTEM_COINS"), "USDC-on-Ethereum separate gated row");
});

test("receive twin: picker+detail, exact-network QR/copy/share, no sample address", () => {
  const receive = readFileSync(new URL("../../components/vela/mainnet-receive.tsx", import.meta.url), "utf8");
  const sheets = readFileSync(new URL("../../components/vela/sheets.tsx", import.meta.url), "utf8");
  assert.ok(receive.includes('title="Receive"'));
  assert.ok(receive.includes("Pick a coin and network. Check both before sharing."));
  assert.ok(receive.includes("Receive on other networks"));
  assert.ok(receive.includes('"Not Solana USDC"'), "USDC-on-Ethereum separate");
  assert.ok(receive.includes('"Receive in Telegram"'), "GRAM Telegram row");
  assert.ok(receive.includes("<QrSvg value={address} />"), "QR encodes exact selected address");
  assert.ok(receive.includes("navigator.share"), "share door");
  assert.ok(receive.includes("network only"), "exact network warning");
  assert.ok(!receive.includes("SAMPLE ONLY"), "still sample address never hardcoded");
  assert.ok(sheets.includes("Simulated address. Sending real SOL here burns it."), "Practice truthful");
  assert.ok(sheets.includes("Practice only simulates the Solana address"));
});
