// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  groupSendPicker,
  sendPickerBalanceLabel,
  sendPickerNativeLogo,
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
  assert.equal(groupSendPicker(items, "Solana", "sol-usdc").sendable.length, 1, "search by exact mint/id");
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
  assert.ok(panel.includes("eth.usdc") || panel.includes("OTHER_ECOSYSTEM_COINS"), "USDC-on-Ethereum separate live row");
});

test("receive twin: picker+detail, exact-network QR/copy/share, no sample address", () => {
  const receive = readFileSync(new URL("../../components/vela/mainnet-receive.tsx", import.meta.url), "utf8");
  const sheets = readFileSync(new URL("../../components/vela/sheets.tsx", import.meta.url), "utf8");
  assert.ok(receive.includes('title="Receive"'));
  assert.ok(receive.includes("Pick a coin and network. Check both before sharing."));
  assert.ok(receive.includes("Receive on other networks"));
  assert.ok(receive.includes("OTHER_ECOSYSTEM_COINS"), "pinned registry receive rows, exact network each");
  assert.ok(receive.includes("otherEcosystemNote(coin)"), "receive rows use registry note (Binance-Peg only for BSC stables)");
  assert.ok(receive.includes('"Receive in Telegram"'), "GRAM Telegram row");
  assert.ok(receive.includes("<QrSvg value={address} />"), "QR encodes exact selected address");
  assert.ok(receive.includes("navigator.share"), "share door");
  assert.ok(receive.includes("network only"), "exact network warning");
  assert.ok(!receive.includes("SAMPLE ONLY"), "still sample address never hardcoded");
  // Practice twin (demo P0 2027-01-01): simulated burn address has no QR,
  // copy or share door at all — only a masked form and DO NOT SEND.
  assert.ok(sheets.includes("Simulated {picked.network} address. Sending real {picked.symbol} here burns it."), "Practice truthful");
  assert.ok(sheets.includes("DO NOT SEND"), "Practice do-not-send panel");
  assert.ok(sheets.includes("Copy off in Practice") && sheets.includes("Share off in Practice"), "copy/share doors closed");
});

test("other-network native logos: exact id only, copycats get nothing", () => {
  assert.equal(sendPickerNativeLogo("btc.native"), "/tokens/btc.webp");
  assert.equal(sendPickerNativeLogo("eth.native"), "/tokens/eth.webp");
  assert.equal(sendPickerNativeLogo("bnb.native"), "/tokens/bnb-v2.svg");
  assert.equal(sendPickerNativeLogo("ton.gram"), "/tokens/gram-v2.svg");
  // Same symbol, wrong identity: no inheritance.
  for (const id of ["BTC", "btc", "btc.btc", "eth.usdc", "bnb-copycat", "ton.ton", "constructor", "toString", "__proto__", ""]) {
    assert.equal(sendPickerNativeLogo(id), null, id);
  }
  // Every builder wires the exact-id logo; no native row ships image:null.
  for (const file of ["mainnet-receive.tsx", "sheets.tsx", "spl-send-panel.tsx"]) {
    const src = readFileSync(new URL(`../../components/vela/${file}`, import.meta.url), "utf8");
    for (const id of ["btc.native", "eth.native", "bnb.native", "ton.gram"]) {
      assert.ok(src.includes(`sendPickerNativeLogo("${id}")`), `${file} ${id}`);
      assert.ok(!new RegExp(`id: "${id.replace(".", "\\.")}"[^}]*image: null`).test(src), `${file} ${id} not null`);
    }
  }
  // Gated Send rows show the real logo with the lock as a badge, not a letter.
  const picker = readFileSync(new URL("../../components/vela/send-picker.tsx", import.meta.url), "utf8");
  assert.ok(picker.includes("<Medallion item={item} image={logoOf(item)} />"));
});

test("amount/review template: all sendable coins, gated never gets a form", () => {
  const tpl = readFileSync(new URL("../../components/vela/send-amount-review.tsx", import.meta.url), "utf8");
  const spl = readFileSync(new URL("../../components/vela/spl-send-panel.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../../components/vela/mainnet-page.tsx", import.meta.url), "utf8");
  const sheets = readFileSync(new URL("../../components/vela/sheets.tsx", import.meta.url), "utf8");
  for (const needle of ["SendAmountTemplate", "SendReviewTemplate", "Recipient wallet address", "Paste", "Scan QR", "MAX", "Hold and slide to confirm", "shortIdentity"]) {
    assert.ok(tpl.includes(needle), needle);
  }
  // Every sendable surface uses the one template; values stay live props.
  assert.ok(spl.includes("<SendAmountTemplate") && spl.includes("<SendReviewTemplate"), "SPL coins");
  assert.ok(page.includes("<SendAmountTemplate") && page.includes("<SendReviewTemplate"), "SOL");
  assert.ok(sheets.includes("<SendAmountTemplate"), "Practice");
  assert.ok(spl.includes("ledger.swipeLabel"), "swipe carries amount+symbol+network from ledger");
  assert.ok(page.includes("on Solana. Press Enter or Space"), "SOL swipe label");
  // No still sample values hardcoded anywhere in the template.
  for (const sample of ["85.20", "10.00 JUP", "SAMPLE ONLY", "7xKZ9"]) assert.ok(!tpl.includes(sample), sample);
  // Gated ecosystems stay in the picker explain card, no fake form.
  assert.ok(spl.includes("SPL_SEND_GATED") && spl.includes("gatedReason"), "mainnet gated Market rows");
  assert.ok(sheets.includes("SPL_SEND_REGISTRY") && sheets.includes("SPL_SEND_GATED"), "Practice picker unions registry + gated");
  assert.ok(sheets.includes("never a SOL fallback"), "preselect exact mint");
});

test("Solomon Treasury Send: held main, Market search, gated collapsed, exact-mint logos", () => {
  const picker = readFileSync(new URL("../../components/vela/send-picker.tsx", import.meta.url), "utf8");
  assert.ok(picker.includes("SolPortal Treasury") && picker.includes("/ecosystem-solomon.svg"));
  assert.ok(picker.includes("Your coins first.") && picker.includes("Market coins in search."));
  assert.ok(picker.includes('"Search Market coins"'));
  assert.ok(picker.includes('isSend ? "Your coins"'));
  assert.ok(picker.includes("(!isSend || searching)"), "unheld Market rows only behind search");
  assert.ok(picker.includes("gatedOpen") && picker.includes("sending coming"), "gated collapsed one tap-why line");
  assert.ok(picker.includes("useTokenMeta") && picker.includes("meta[item.id]?.icon"), "logo by exact mint id");
  assert.ok(picker.includes("Balance not loaded"), "unread held balance honest stamp, no dash pair");
  assert.ok(picker.includes("heldGated"), "held gated coin stays visible tap-why");
});
