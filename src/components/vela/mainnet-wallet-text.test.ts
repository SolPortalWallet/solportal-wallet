// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mainnetWalletNotes, receivePhraseNote, solanaReceiveChains } from "./mainnet-wallet-text.ts";

const CAPS = { sendCapSol: 1, swapCapSol: 2, dappCapSol: 0.5 };
const notes = (telegram: boolean, phraseWallet: boolean) => mainnetWalletNotes({ telegram, phraseWallet, ...CAPS });

describe("Solana wallet Receive and notes, by mode", () => {
  it("Telegram Receive is Solana only; outside Telegram the panel's default (every chain) is unchanged", () => {
    assert.deepEqual(solanaReceiveChains(true), ["sol"]);
    assert.equal(solanaReceiveChains(false), undefined);
  });

  it("Telegram, private-key wallet: no hidden-feature copy, and the backup is the key, not a phrase it doesn't have", () => {
    const n = notes(true, false);
    assert.equal(
      n.backup,
      "This wallet was imported from a private key, so it has no recovery phrase. Keep that private key backed up somewhere safe. If this device's SolPortal data is cleared, this wallet is removed from this device.",
    );
    assert.equal(n.beta, "Beta: up to 1 SOL per send and 2 SOL per swap. Swap, SOL → GRAM and Incinerator use this wallet.");
    for (const hidden of ["in-app browser", "site approval", "Practice", "sandbox", "demo", "dApp", "Safari", "TON Home"]) {
      assert.ok(!`${n.backup} ${n.beta}`.includes(hidden), hidden);
    }
  });

  it("Telegram, phrase wallet: the phrase is the backup, TON receive points at TON Home, still no hidden-feature copy", () => {
    const n = notes(true, true);
    assert.equal(n.backup, "Your recovery phrase is your backup. If this device's SolPortal data is cleared, this wallet is removed from this device.");
    assert.equal(n.beta, "Beta: up to 1 SOL per send and 2 SOL per swap. Swap, SOL → GRAM and Incinerator use this wallet. Your TON address is on TON Home.");
    for (const hidden of ["in-app browser", "site approval", "Practice", "sandbox", "demo", "dApp", "Safari", "Ethereum", "BNB", "Bitcoin"]) {
      assert.ok(!`${n.backup} ${n.beta}`.includes(hidden), hidden);
    }
  });

  it("web, phrase wallet: both notes are word for word what they were", () => {
    const n = notes(false, true);
    assert.equal(n.backup, "Your recovery phrase is your backup. Deleting the Home Screen app or clearing Safari data removes this wallet from this device.");
    assert.equal(
      n.beta,
      "Beta: up to 1 SOL per send, 2 SOL per swap and 0.5 SOL per site approval. Swap, Incinerator and the in-app browser use this wallet. Card buy is not live yet (Coinbase staging is in review). To practice with practice funds, turn on Practice mode in More › Settings & security.",
    );
  });

  it("web, private-key wallet: the beta note is unchanged; only the backup note stops naming a phrase", () => {
    const n = notes(false, false);
    assert.equal(n.beta, notes(false, true).beta);
    assert.equal(
      n.backup,
      "This wallet was imported from a private key, so it has no recovery phrase. Keep that private key backed up somewhere safe. Deleting the Home Screen app or clearing Safari data removes this wallet from this device.",
    );
  });

  it("TON Home Receive doesn't call shipped TON sending 'coming soon'; the web note is unchanged", () => {
    assert.equal(receivePhraseNote(true, "ton", "TON"), "Made from your recovery phrase on this device.");
    assert.equal(
      receivePhraseNote(false, "ton", "TON"),
      "Made from your recovery phrase on this device. Sending from TON in SolPortal is coming soon; your phrase also opens this address in other wallets.",
    );
    assert.ok(receivePhraseNote(false, "eth", "Ethereum").includes("Sending from Ethereum in SolPortal is coming soon"));
  });

  it("caps come from the caller, never a copy of the numbers", () => {
    const n = mainnetWalletNotes({ telegram: true, phraseWallet: true, sendCapSol: 3, swapCapSol: 4, dappCapSol: 9 });
    assert.ok(n.beta.includes("up to 3 SOL per send and 4 SOL per swap"));
    assert.ok(!n.beta.includes("9"));
  });
});
