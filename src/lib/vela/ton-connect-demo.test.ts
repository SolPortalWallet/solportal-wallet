// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The demo game against the real thing, with no network: the OFFICIAL @tonconnect/sdk
 * (fetch mocked to the same-origin wallets file, bridge never opened) accepts the SolPortal
 * config and makes a link the wallet's own parser reads; the wallet's ton_proof for a
 * throwaway key passes the demo's independent verifier and every tamper fails; the fixed
 * transactions are self-only, and the two refusal tests really are refused by the wallet's
 * payload policy. What this cannot prove is a phone, Telegram, or the live bridge — see
 * docs/ton-connect-demo.md.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHAIN, TonConnect } from "@tonconnect/sdk";
import {
  TON_DEMO_COMMENT, TON_DEMO_DOMAIN, TON_DEMO_MANIFEST_URL, TON_DEMO_OVER_CAP_NANO, TON_DEMO_TINY_NANO,
  TON_DEMO_UNIVERSAL_LINK, TON_DEMO_WALLETS_LIST, TON_DEMO_WALLET_SOURCE, buildTonDemoTransaction,
  newTonDemoProofPayload, tonDemoConnectorOptions, verifyTonDemoProof, type TonDemoProof,
} from "./ton-connect-demo.ts";
import { TON_CONNECT_APP_NAME, TON_CONNECT_BRIDGE, TON_CONNECT_FEATURES, tonConnectLaunchFromLocation, tonConnectLaunchStep, tonProofDomain, validateTonConnectManifest } from "./ton-connect.ts";
import { decodeTonConnectMessages, signTonProofWithKey, tonConnectAccountWithKey } from "./mainnet-multichain.ts";
import { TON_SEND_CAP_NANO } from "./mainnet-core.ts";

/** A public throwaway test key (32 fixed bytes). Never holds funds. */
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const NOW = 1_800_000_000;
const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");

describe("demo manifest, wallets list and icon", () => {
  it("the manifest is valid, https, and its domain is the proof domain", () => {
    const manifest = validateTonConnectManifest(JSON.parse(read("public/ton-connect-demo-manifest.json")));
    assert.equal(manifest.name, "SolPortal Demo Game");
    assert.equal(tonProofDomain(manifest.url), TON_DEMO_DOMAIN);
    assert.equal(new URL(manifest.iconUrl).hostname, TON_DEMO_DOMAIN);
    assert.ok(manifest.iconUrl.endsWith(".png"), "PNG, never SVG");
    assert.equal(TON_DEMO_MANIFEST_URL, `https://${TON_DEMO_DOMAIN}/ton-connect-demo-manifest.json`);
  });

  it("the icon really is a 180x180 non-transparent PNG", () => {
    const png = readFileSync(new URL("../../../public/apple-touch-icon.png", import.meta.url));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 180);
    assert.equal(png.readUInt32BE(20), 180);
    assert.equal(png[25], 2, "colour type RGB: no alpha channel");
  });

  it("the same-origin wallets list is SolPortal only, pinned to the code constants", () => {
    const list = JSON.parse(read("public/ton-connect-demo-wallets.json")) as Record<string, unknown>[];
    assert.equal(list.length, 1);
    assert.equal(list[0]!.app_name, TON_CONNECT_APP_NAME, "app_name must equal device.appName");
    assert.equal(list[0]!.universal_url, TON_DEMO_UNIVERSAL_LINK);
    assert.deepEqual(list[0]!.bridge, [{ type: "sse", url: TON_CONNECT_BRIDGE }]);
    assert.deepEqual(list[0]!.features, JSON.parse(JSON.stringify(TON_CONNECT_FEATURES)));
    assert.equal(TON_DEMO_WALLETS_LIST, "/ton-connect-demo-wallets.json");
  });

  it("analytics are off in the one options builder", () => {
    assert.deepEqual(tonDemoConnectorOptions().analytics, { mode: "off" });
  });
});

describe("the official SDK, offline", () => {
  it("accepts the config, packs a Telegram link the wallet parses, and phones nobody", async () => {
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => {
      calls.push(String(url));
      return new Response(read("public/ton-connect-demo-wallets.json"), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const store = new Map<string, string>();
      const connector = new TonConnect({
        ...tonDemoConnectorOptions(),
        storage: {
          setItem: async (k, v) => void store.set(k, v),
          getItem: async (k) => store.get(k) ?? null,
          removeItem: async (k) => void store.delete(k),
        },
      });
      connector.setConnectionNetwork(CHAIN.MAINNET);
      const wallets = await connector.getWallets();
      assert.equal(wallets.length, 1);
      assert.equal(wallets[0]!.appName, "solportal");
      assert.equal("universalLink" in wallets[0]! ? wallets[0]!.universalLink : null, TON_DEMO_UNIVERSAL_LINK);
      assert.equal("bridgeUrl" in wallets[0]! ? wallets[0]!.bridgeUrl : null, TON_CONNECT_BRIDGE);

      // Abort right after the synchronous link is made: the SDK checks the signal before it
      // opens any bridge gateway, so no SSE and no bridge message ever happens in a test.
      const abort = new AbortController();
      const payload = newTonDemoProofPayload();
      assert.ok(new TextEncoder().encode(payload).length <= 128);
      const link = connector.connect(TON_DEMO_WALLET_SOURCE, { request: { tonProof: payload }, signal: abort.signal });
      abort.abort();
      await new Promise((r) => setTimeout(r, 50));

      const url = new URL(link);
      assert.equal(`${url.origin}${url.pathname}`, TON_DEMO_UNIVERSAL_LINK);
      const startapp = url.searchParams.get("startapp")!;
      assert.ok(startapp.startsWith("tonconnect-"), startapp);
      // The real interop seam: the SDK's packing, read by the wallet's own launch parser.
      const launch = tonConnectLaunchFromLocation({ search: "", hash: `#tgWebAppStartParam=${encodeURIComponent(startapp)}&tgWebAppPlatform=ios` });
      assert.equal(launch?.kind, "connect");
      if (launch?.kind === "connect") {
        assert.match(launch.dAppId, /^[0-9a-f]{64}$/);
        assert.equal(launch.request.manifestUrl, TON_DEMO_MANIFEST_URL);
        assert.equal(launch.request.proofPayload, payload);
        assert.deepEqual(launch.request.unknownItems, []);
      }
      // How Telegram REALLY delivers it on a phone (core.telegram.org/bots/webapps):
      // tgWebAppStartParam is a GET parameter, and start_param rides inside the signed
      // init data in the hash. The first wallet build read only the hash copy, so a real
      // iPhone connect opened the Mini App and silently showed TON Home. Both real spots,
      // each alone, must give the same connect launch as the hash shape above.
      const initData = new URLSearchParams({ start_param: startapp, auth_date: "1", hash: "x" }).toString();
      const tgHash = `#tgWebAppData=${encodeURIComponent(initData)}&tgWebAppVersion=9.0&tgWebAppPlatform=ios`;
      for (const loc of [
        { search: `?tgWebAppStartParam=${encodeURIComponent(startapp)}`, hash: tgHash },
        { search: "", hash: tgHash },
      ]) {
        const real = tonConnectLaunchFromLocation(loc);
        assert.equal(real?.kind, "connect", JSON.stringify(loc).slice(0, 60));
        if (real?.kind === "connect") {
          assert.equal(real.request.manifestUrl, TON_DEMO_MANIFEST_URL);
          assert.equal(real.request.proofPayload, payload);
        }
        // Locked on arrival: the request waits, never drops; unlocked + sessions: handled.
        assert.equal(tonConnectLaunchStep(real, "locked", false), "wait");
        assert.equal(tonConnectLaunchStep(real, "loading", false), "wait");
        assert.equal(tonConnectLaunchStep(real, "ok", false), "wait");
        assert.equal(tonConnectLaunchStep(real, "ok", true), "handle");
      }
      assert.deepEqual(calls, [TON_DEMO_WALLETS_LIST], "same-origin list only: no analytics.ton.org, no config.ton.org");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("ton_proof: wallet signs, demo verifies without trusting it", () => {
  async function fixture() {
    const account = await tonConnectAccountWithKey(KEY);
    const payload = "solportal-demo-test-payload";
    const proof = signTonProofWithKey(KEY, { domain: TON_DEMO_DOMAIN, payload, timestamp: NOW }) as TonDemoProof;
    return { account, payload, proof };
  }
  const verify = async (f: Awaited<ReturnType<typeof fixture>>, over: Partial<Parameters<typeof verifyTonDemoProof>[0]> = {}) =>
    verifyTonDemoProof({
      address: f.account.address, publicKey: f.account.publicKey, walletStateInit: f.account.walletStateInit,
      proof: f.proof, expectedPayload: f.payload, usedPayloads: new Set(), nowSeconds: NOW, ...over,
    });

  it("a real SolPortal v4R2 proof verifies, address and key derived from the StateInit", async () => {
    const f = await fixture();
    const result = await verify(f);
    assert.deepEqual(result, { ok: true, address: f.account.address, friendly: f.account.friendly, publicKey: f.account.publicKey });
    // The spec text says the timestamp is a string; both shapes must work.
    assert.equal((await verify(f, { proof: { ...f.proof, timestamp: String(NOW) } })).ok, true);
  });

  it("tampered domain, payload, time, address, key and signature all fail", async () => {
    const f = await fixture();
    const bad: Partial<Parameters<typeof verifyTonDemoProof>[0]>[] = [
      { proof: { ...f.proof, domain: { lengthBytes: 11, value: "example.com" } } },
      { proof: { ...f.proof, domain: { lengthBytes: 3, value: TON_DEMO_DOMAIN } } },
      { proof: { ...f.proof, payload: "someone-elses-payload" } },
      { proof: { ...f.proof, timestamp: NOW - 301 } },
      { proof: { ...f.proof, timestamp: NOW + 301 } },
      { proof: { ...f.proof, timestamp: "soon" } },
      { address: `0:${"0".repeat(64)}` },
      { publicKey: "0".repeat(64) },
      { walletStateInit: "not a boc" },
      { proof: { ...f.proof, signature: Buffer.alloc(64, 7).toString("base64") } },
      // A genuine signature, but for another domain: domain binding, not just maths.
      { proof: signTonProofWithKey(KEY, { domain: "example.com", payload: f.payload, timestamp: NOW }) as TonDemoProof },
    ];
    for (const over of bad) assert.equal((await verify(f, over)).ok, false, JSON.stringify(over).slice(0, 120));
  });

  it("a payload verifies once, never twice", async () => {
    const f = await fixture();
    const usedPayloads = new Set<string>();
    assert.equal((await verify(f, { usedPayloads })).ok, true);
    const replay = await verify(f, { usedPayloads });
    assert.equal(replay.ok, false);
    assert.match(replay.ok ? "" : replay.reason, /replay/);
  });
});

describe("fixed transactions", () => {
  it("every test points at the connected wallet itself, at its fixed amount", async () => {
    const account = await tonConnectAccountWithKey(KEY);
    const ton = await import("@ton/core");
    for (const kind of ["tiny", "comment", "opaque", "over-cap"] as const) {
      const tx = await buildTonDemoTransaction(kind, account.address, NOW);
      assert.equal(tx.network, "-239");
      assert.equal(tx.from, account.address);
      assert.equal(tx.validUntil, NOW + 300);
      assert.equal(tx.messages.length, 1);
      assert.equal(tx.messages[0]!.address, account.friendly, `${kind}: friendly self, converted from raw`);
      assert.equal(tx.messages[0]!.amount, kind === "over-cap" ? TON_DEMO_OVER_CAP_NANO : TON_DEMO_TINY_NANO);
      assert.equal(typeof tx.messages[0]!.amount, "string", "nanotons as a string");
    }
    assert.equal(TON_DEMO_TINY_NANO, "10000000", "0.01 TON");
    assert.ok(BigInt(TON_DEMO_OVER_CAP_NANO) > TON_SEND_CAP_NANO, "the over-cap test must stay over the real cap");
    const comment = await buildTonDemoTransaction("comment", account.address, NOW);
    const slice = ton.Cell.fromBase64(comment.messages[0]!.payload!).beginParse();
    assert.equal(slice.loadUint(32), 0, "text comment opcode");
    assert.equal(slice.loadStringTail(), TON_DEMO_COMMENT);
    await assert.rejects(buildTonDemoTransaction("tiny", account.friendly, NOW), /mainnet/, "raw connect address only");
    await assert.rejects(buildTonDemoTransaction("tiny", `0:${"z".repeat(64)}`, NOW));
  });

  it("the wallet's own policy accepts tiny/comment and refuses opaque/over-cap before signing", async () => {
    const account = await tonConnectAccountWithKey(KEY);
    const decode = async (kind: "tiny" | "comment" | "opaque" | "over-cap") => {
      const tx = await buildTonDemoTransaction(kind, account.address, NOW);
      return decodeTonConnectMessages(
        tx.messages.map((m) => ({ address: m.address, amountNano: BigInt(m.amount), payload: m.payload ?? null })),
        { ownAddress: account.friendly, usdtJettonWallet: null },
      );
    };
    assert.equal((await decode("tiny"))[0]!.kind, "plain");
    assert.equal((await decode("comment"))[0]!.comment, TON_DEMO_COMMENT);
    await assert.rejects(decode("opaque"));
    await assert.rejects(decode("over-cap"));
  });
});
