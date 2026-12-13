// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encode } from "uqr";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
const receive = read("./mainnet-receive.tsx");
const swap = read("./mainnet-sol-to-gram.tsx");

describe("Telegram Receive and SOL to GRAM visual update", () => {
  it("keeps a real four-module QR quiet zone around the exact address payload", () => {
    const address = "UQAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eH0Bm";
    const qr = encode(address, { ecc: "M", border: 4 });
    for (let i = 0; i < 4; i++) {
      assert.ok(qr.data[i]!.every((on) => !on), "top quiet zone");
      assert.ok(qr.data[qr.size - 1 - i]!.every((on) => !on), "bottom quiet zone");
      assert.ok(qr.data.every((row) => !row[i] && !row[qr.size - 1 - i]), "side quiet zones");
    }
    assert.match(receive, /encode\(value, \{ ecc: "M", border: 4 \}\)/);
    assert.match(receive, /<QrSvg value=\{address\} \/>/);
    assert.match(receive, /writeText\(address\)/);
    assert.match(receive, /https:\/\/tonviewer\.com\/\$\{x\}/);
    assert.match(receive, /Only send \$\{info!\.name\} network assets/);
    assert.match(receive, /Exchanges asking for a memo/);
    assert.match(receive, /multi\?\.kind === "no-phrase"/);
    assert.match(receive, /multi\?\.kind === "locked"/);
    assert.ok(!/absolute[^"]*solportal-mark/.test(receive), "no logo overlay on the QR");
  });

  it("shows the full Telegram addresses and preserves every swap guard surface", () => {
    assert.equal(swap.match(/rows=\{2\}/g)?.length, 2, "recipient and external sender wrap instead of cutting off");
    assert.ok(!/target\.value\.replace\(\/\\s/.test(swap), "address text stays exact so spaces in a pasted phrase still fail validation");
    assert.match(swap, /Estimated, not guaranteed · live Instaswap quote/);
    assert.match(swap, /Up to \{XCHAIN_MAX_SOL\} SOL via Instaswap/);
    assert.match(swap, /GRAM is TON's new name — same coin, same address/);
    assert.match(swap, /checkExternalXchainOrder\(/);
    assert.match(swap, /const guard = checkXchainOrder\(/);
    assert.match(swap, /const reguard = checkXchainOrder\(/);
    assert.match(swap, /forwardPanelIdAllowed\(target\.id, tonOnlyRef\.current\)/);
    assert.match(swap, /Sending wallet address — refunds go here/);
    assert.match(swap, /not an exchange or game deposit address/);
    assert.match(swap, /depositOutcome: "unknown"/);
    assert.ok(swap.indexOf("const guard = checkXchainOrder(") < swap.indexOf("prepareTransfer("), "order guard stays before prepare/sign");
    assert.ok(!/amount-keypad|telegram\/keypad/.test(swap), "no forced keypad or active-lane clash");
  });

  it("uses only bundled SolPortal artwork", () => {
    assert.match(receive, /\/more-art\/wallets\.webp/);
    assert.match(swap, /\/more-art\/sol-to-ton\.webp/);
    assert.ok(!/https?:\/\/[^"']+\.(?:png|jpe?g|webp|svg)/.test(receive + swap), "no remote artwork or image IP leak");
  });
});
