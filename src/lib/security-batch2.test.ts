// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FakeRateStore, setRateStore } from "./rate-store.ts";
import { RPC_GLOBAL_EXPENSIVE_LIMIT, RPC_GLOBAL_LIMIT, takeRateBudget } from "./rpc-proxy.server.ts";
import { handleDevnetFaucet } from "../routes/api/devnet-faucet.ts";
import { Keypair } from "@solana/web3.js";

describe("security batch 2", () => {
  it("bounded-body routes no longer buffer request.text() before limits", () => {
    for (const f of ["src/routes/api/devnet.ts", "src/routes/api/incinerator.ts", "src/routes/api/telegram-auth.ts", "src/routes/api/telegram-webhook.ts", "src/routes/api/telegram-support-webhook.ts", "src/lib/rpc-proxy.server.ts"]) {
      const s = readFileSync(f, "utf8");
      assert.ok(!s.includes("request.text()"), f);
      assert.ok(s.includes("readBoundedBody"), f);
    }
  });
  it("RPC global heavy sub-budget caps spoofed-origin heavy flood", async () => {
    setRateStore(new FakeRateStore());
    let ok = 0;
    for (let i = 0; i < RPC_GLOBAL_EXPENSIVE_LIMIT + 5; i++) {
      if ((await takeRateBudget(`10.1.${i >> 8}.${i & 255}`, 1, 1, 9_000_000)).ok) ok++;
    }
    assert.equal(ok, RPC_GLOBAL_EXPENSIVE_LIMIT);
    assert.ok(RPC_GLOBAL_LIMIT <= 900);
    setRateStore(null);
  });
  it("faucet refuses non-first-party before send", async () => {
    process.env.DEVNET_FAUCET_SECRET = JSON.stringify([...Keypair.generate().secretKey]);
    let sends = 0;
    const res = await handleDevnetFaucet(new Request("https://app.solportalwallet.com/api/devnet-faucet", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: Keypair.generate().publicKey.toBase58() }),
    }), { send: async () => { sends++; return "sig"; } });
    assert.equal(res.status, 403);
    assert.equal(sends, 0);
  });
  it("extension lock epoch rechecks before sign and broadcast; seed token before quota", () => {
    const bg = readFileSync("extension/src/background/index.ts", "utf8");
    assert.ok(bg.includes("lockEpoch += 1"));
    assert.ok((bg.match(/assertStillUnlocked\(epoch, kp\)/g) ?? []).length >= 4);
    const drop = readFileSync("src/lib/vela/drop-test.server.ts", "utf8");
    const seed = drop.slice(drop.indexOf("handleDropTestSeed"));
    assert.ok(seed.indexOf("sameSecret") < seed.indexOf("dropRateStore(deps).consume"));
  });
});
