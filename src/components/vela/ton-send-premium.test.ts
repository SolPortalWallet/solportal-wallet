// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const screen = readFileSync(fileURLToPath(new URL("./ton-send-screen.tsx", import.meta.url)), "utf8");

describe("premium Telegram TON Send skin", () => {
  it("uses only bundled SolPortal artwork and the exact mark", () => {
    assert.match(screen, /\/more-art\/wallets\.webp/);
    assert.match(screen, /\/solportal-mark\.jpg/);
    assert.doesNotMatch(screen, /https?:\/\/(?!tonviewer\.com)/, "no remote art or new endpoint");
  });

  it("keeps every send handler, cap surface and honesty rule", () => {
    for (const kept of [
      "prepareTonTransfer", "executeTonTransfer", "prepareUsdtTransfer", "executeUsdtTransfer",
      "runPrepare(s, from, balances, REAL_DEPS, dispatch)",
      "runSend(s, from, REAL_DEPS, dispatch, onDone)",
      "runRefresh(s, from, REAL_DEPS, dispatch, onDone)",
      "runRecover(s, from, REAL_DEPS, dispatch, onDone)",
      "TON_SEND_CAP_TON", "SEND_ASSET_CAP_LABEL", "tonSendGate", "AmountKeypad",
      "Balance unavailable here — checked fresh at review",
      "Sends on TON are final", "DUPLICATE_ACK_TEXT",
    ]) assert.ok(screen.includes(kept), kept);
    assert.doesNotMatch(screen, /\bfetch\(|localStorage\.|track\(/, "skin adds no read, storage or tracking");
  });

  it("keeps iPhone actions reachable: safe-area footer, big targets, full address", () => {
    assert.match(screen, /env\(safe-area-inset-bottom\)/);
    assert.match(screen, /min-h-14/);
    assert.match(screen, /data-testid="ton-send-review-address"/);
    assert.match(screen, /break-all select-all/);
    assert.match(screen, /motion-reduce:transition-none/);
  });
});
