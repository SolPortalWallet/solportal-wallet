// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Audit 2026-12-11 H1 + USDT forward TON: a manifest's claimed domain is only proven
 * when the final serving host is that exact host, and a Connect USDT message cannot
 * dress a large TON payment to the recipient up as refundable gas.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TON_CONNECT_UNPROVEN_DOMAIN, buildConnectEvent, tonConnectIdentity, usdtTonSheetLines,
} from "./ton-connect.ts";
import { decodeTonConnectMessages, signTonConnectWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";

const real = { url: "https://app.example.com", name: "Example", iconUrl: "https://app.example.com/icon.png" };

describe("TON Connect proven domain (H1)", () => {
  it("same host, including our demo and a same-host redirect target, is proven", () => {
    assert.deepEqual(tonConnectIdentity(real, "https://app.example.com/tonconnect-manifest.json"),
      { manifestHost: "app.example.com", claimedHost: "app.example.com", signingDomain: "app.example.com" });
    const demo = { url: "https://app.solportalwallet.com/ton-connect-demo", name: "SolPortal Demo Game", iconUrl: "https://app.solportalwallet.com/apple-touch-icon.png" };
    assert.equal(tonConnectIdentity(demo, "https://app.solportalwallet.com/ton-connect-demo-manifest.json").signingDomain,
      "app.solportalwallet.com");
    assert.equal(tonConnectIdentity(real, "https://APP.example.com:443/m.json").signingDomain, "app.example.com");
  });

  it("a fake manifest claiming a real app, CDN/apex mismatches and pre-check sessions sign nothing", () => {
    // The attack: evil host copies the real name, icon and URL word for word.
    assert.deepEqual(tonConnectIdentity(real, "https://evil.example.net/m.json"),
      { manifestHost: "evil.example.net", claimedHost: "app.example.com", signingDomain: null });
    // Legitimate-looking but still unproven: CDN manifest, app. vs apex, subdomain.
    for (const finalUrl of ["https://cdn.example.com/m.json", "https://example.com/m.json", "https://x.app.example.com/m.json",
      "https://app.example.com./m.json", "http://app.example.com/m.json", "https://app.example.com:8443/m.json",
      "https://user@app.example.com/m.json", "not a url", undefined, null])
      assert.equal(tonConnectIdentity(real, finalUrl).signingDomain, null, String(finalUrl));
    // A claimed URL that could never be a signing domain stays unproven even same-host.
    assert.equal(tonConnectIdentity({ ...real, url: "https://app.example.com:8443" }, "https://app.example.com/m.json").signingDomain, null);
  });

  it("a refused ton_proof is a per-item 400 in the connect reply, never a signature or silence", () => {
    const event = buildConnectEvent({
      id: 0,
      account: { address: `0:${"b".repeat(64)}`, publicKey: "c".repeat(64), walletStateInit: "te6ccg==", friendly: "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY" },
      proof: null, proofError: TON_CONNECT_UNPROVEN_DOMAIN, unknownItems: [], platform: "browser",
    }) as { payload: { items: Record<string, unknown>[] } };
    assert.equal(event.payload.items[0]!.name, "ton_addr", "connect itself still works");
    assert.deepEqual(event.payload.items[1], { name: "ton_proof", error: { code: 400, message: TON_CONNECT_UNPROVEN_DOMAIN } });
  });
});

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const RECIPIENT = "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa";
const TON = 1_000_000_000n;
const codeOf = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return typeof (e as { code?: unknown })?.code === "number" ? (e as { code: number }).code : -1; }
  return 0;
};

async function fixtures() {
  const ton = await import("@ton/core");
  const account = await tonConnectAccountWithKey(KEY);
  const usdtPayload = (forward: bigint, units = 10_000_000n) => ton.beginCell()
    .storeUint(0x0f8a7ea5, 32).storeUint(7n, 64).storeCoins(units)
    .storeAddress(ton.Address.parse(RECIPIENT))
    .storeAddress(ton.Address.parse(account.friendly))
    .storeBit(0).storeCoins(forward).storeBit(0)
    .endCell().toBoc().toString("base64");
  const jettonWallet = deriveUsdtJettonWallet(ton, ton.Address.parse(account.friendly)).toString();
  return { account, usdtPayload, jettonWallet, ctx: { ownAddress: account.friendly, usdtJettonWallet: jettonWallet } };
}

describe("TON Connect USDT forward TON (hidden payment)", () => {
  it("the audit attack is refused in the decoder and the signer: 1 USDT carrying 75 GRAM", async () => {
    const { usdtPayload, ctx, jettonWallet: JETTON_WALLET } = await fixtures();
    const attack = [{ address: JETTON_WALLET, amountNano: 75n * TON, payload: usdtPayload(74n * TON, 1_000_000n) }];
    assert.equal(await codeOf(decodeTonConnectMessages(attack, ctx)), 400);
    assert.equal(await codeOf(signTonConnectWithKey(KEY, {
      messages: attack, usdtJettonWallet: JETTON_WALLET, seqno: 1,
      validUntil: Math.floor(Date.now() / 1000) + 120, deploy: false,
    })), 400, "the signer itself, whatever the sheet checked");
    // Each cap on its own: too much attached with a tiny forward, and a forward
    // over 0.2 GRAM inside an allowed attachment.
    assert.equal(await codeOf(decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: TON + 1n, payload: usdtPayload(1n) }], ctx)), 400, "attached over 1 GRAM");
    assert.equal(await codeOf(decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: TON, payload: usdtPayload(200_000_001n) }], ctx)), 400, "forward over 0.2 GRAM");
    assert.equal(await codeOf(decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: 100_000_000n, payload: usdtPayload(200_000_000n) }], ctx)), 1, "forward above attached");
  });

  it("ordinary and at-cap USDT transfers decode with the exact forward and response", async () => {
    const { account, usdtPayload, ctx, jettonWallet: JETTON_WALLET } = await fixtures();
    const [m] = await decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: 100_000_000n, payload: usdtPayload(20_000_000n) }], ctx);
    assert.deepEqual([m!.usdt?.forwardNano, m!.usdt?.response, m!.usdt?.recipient], [20_000_000n, account.friendly, RECIPIENT]);
    const [atCap] = await decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: TON, payload: usdtPayload(200_000_000n) }], ctx);
    assert.equal(atCap!.kind, "usdt");
    const [zero] = await decodeTonConnectMessages(
      [{ address: JETTON_WALLET, amountNano: 100_000_000n, payload: usdtPayload(0n) }], ctx);
    assert.equal(zero!.usdt?.forwardNano, 0n);
  });

  it("sheet copy names the forwarded payment and never promises the leftover", () => {
    const lines = usdtTonSheetLines({ attachedNano: 100_000_000n, forwardNano: 20_000_000n, response: RECIPIENT });
    assert.deepEqual(lines, [
      "0.1 GRAM attached to your USDT wallet — not all of it is gas.",
      "0.02 GRAM of it is forwarded to the USDT recipient and does not come back.",
      `0.08 GRAM remains before jetton and network fees; what is left after those fees returns to ${RECIPIENT} (your wallet).`,
    ]);
    assert.ok(!lines.join(" ").includes("leftover back to you"));
    assert.equal(usdtTonSheetLines({ attachedNano: 100_000_000n, forwardNano: 0n, response: RECIPIENT })[1],
      "0 GRAM is forwarded to the USDT recipient.");
  });
});
