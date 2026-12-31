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
    assert.match(receive, /Only send \$\{selected\.name\} network assets/);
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
    assert.ok(!/https?:\/\/[^"']+\.(?:png|jpe?g|webp|svg)/.test(receive), "receive uses no remote artwork"); // Design 2: medallion + QR card, no banner art
    assert.match(swap, /\/more-art\/sol-to-ton\.webp/);
    assert.ok(!/https?:\/\/[^"']+\.(?:png|jpe?g|webp|svg)/.test(receive + swap), "no remote artwork or image IP leak");
  });

  it("keeps the Telegram actions opaque, flush and last so nothing hides underneath", () => {
    const footer = swap.slice(swap.indexOf('data-testid="sol-gram-actions"'), swap.indexOf("{tonOnly ? null : recentList}"));
    // No transparent gradient for cards or addresses to peek through, and the negative
    // margins undo the sheet px-5/pb-6 so the footer meets the sheet edges (a sticky
    // bottom-0 alone leaves the sheet's 24px bottom padding as a see-through gap).
    assert.match(footer, /sticky -bottom-6 z-20 -mx-5/);
    assert.match(footer, /bg-\[#0E0E10\]/);
    assert.ok(!/transparent/.test(footer), "footer stays opaque");
    assert.match(footer, /env\(safe-area-inset-bottom\)/);
    // Telegram Recent swaps render before the footer, in flow, so they scroll above it;
    // the web panel keeps its old order and non-sticky buttons.
    assert.ok(swap.indexOf("{tonOnly ? recentList : null}") < swap.indexOf('data-testid="sol-gram-actions"'));
    assert.match(footer, /: "mt-4 grid grid-cols-2 gap-2"/);
    // Keyboard: amount, recipient and external sender fields scroll clear of the footer.
    assert.equal(swap.match(/scroll-mb-36/g)?.length, 3);
    // Actions unchanged.
    assert.match(footer, /<GhostButton plain disabled=\{stage\.kind === "creating"\} onClick=\{onClose\}>Cancel<\/GhostButton>/, "Cancel disabled while an order is being created");
    assert.match(footer, /disabled=\{!canReview\} onClick=\{\(\) => void review\(\)\}/);
    assert.match(footer, /Get deposit address/);
  });
});
