// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Unwired TON Connect explainer. These tests do not sign, broadcast, or change caps.
 * The same cells the explainer names are still refused by decodeTonConnectMessages.
 * Provenance: cells built with dedustSwapBody / stonfiSwapBody / payload builders
 * are in-repo round-trips only, not independent SDK or mainnet vectors. The
 * hard-coded comment/TEP-74/TEP-62 BoCs below are in-repo fixtures; no external
 * source or hash is claimed for them here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ton from "@ton/core";
import {
  TON_CONNECT_EXPLAIN_MAX_MESSAGES,
  TON_CONNECT_EXPLAIN_MESSAGE_CAP,
  USDT_ATTACH_NOTE_NANO,
  USDT_FORWARD_NOTE_NANO,
  explainTonConnectMessages,
  type ExplainMessage,
} from "./ton-connect-explain.ts";
import {
  TON_CONNECT_USDT_ATTACHED_CAP_NANO,
  TON_CONNECT_USDT_FORWARD_CAP_NANO,
  decodeTonConnectMessages,
  dedustSwapBody,
  stonfiPtonBodyCell,
  stonfiSwapBody,
  stonfiSwapPayloadCell,
} from "./mainnet-multichain.ts";
import {
  DEDUST_JETTON_ATTACH_NANO,
  DEDUST_NATIVE_GAS_NANO,
  DEDUST_NATIVE_VAULT,
  TON_SEND_CAP_NANO,
  TON_SEND_CAP_TON,
  USDT_SEND_CAP,
  USDT_SEND_CAP_UNITS,
  dedustJetton,
  stonfiJetton,
} from "./mainnet-core.ts";
import { derivePinnedJettonWallet, deriveUsdtJettonWallet } from "./ton-usdt-wallet.ts";

const OWN = "UQAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-RKY";
const RECIPIENT = "UQAEumNikj21IkDvgbqy-BOEmtzF-_FSdifbjqso1feSUMMa";
const COMMENT_BOC = "te6cckEBAQEACwAAEgAAAABoZWxsb5oNank=";
const TEP74_BOC =
  "te6cckEBAgEAYQABqA+KfqUAAAAAAAAABzmJaAgACXTGxSR7akSB3wN1ZfAnCTW5i/fipOxPtx1WUavvJKEADNZlrqczmYl6/3XAZztUJJ8GgixhGoomlXvw3wB1335CAwEAEAAAAAByZW50nssZtA==";
const TEP62_BOC =
  "te6cckEBAQEAVgAAp1/MPRQAAAAAAAAACYAAl0xsUke2pEgd8DdWXwJwk1uYv34qTsT7cdVlGr7yShAAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9+SAX14QCIlvdKE=";

const own = ton.Address.parse(OWN);
const ctx = { ownAddress: OWN };
const usdtWallet = deriveUsdtJettonWallet(ton, own).toString({ bounceable: true, testOnly: false });
const not = dedustJetton("not");
const major = stonfiJetton("major");
if (!not || !major) throw new Error("Pinned NOT or MAJOR entry missing.");
const notWallet = derivePinnedJettonWallet(ton, not, own).toString({
  bounceable: true,
  testOnly: false,
});
const majorWallet = derivePinnedJettonWallet(ton, major, own).toString({
  bounceable: true,
  testOnly: false,
});

const boc = (cell: ton.Cell) => cell.toBoc().toString("base64");
const text = (lines: string[]) => lines.join("\n");
const explain = (messages: ExplainMessage[]) => explainTonConnectMessages(messages, ctx);
const msg = (
  address: string,
  amountNano: bigint,
  payload?: string | null,
  extra: Partial<ExplainMessage> = {},
): ExplainMessage => ({
  address,
  amountNano,
  ...(payload !== undefined ? { payload } : {}),
  ...extra,
});

function assertNeverSigns(batch: ReturnType<typeof explain>): void {
  assert.equal(batch.signable, false);
  assert.equal(batch.unwired, true);
  for (const message of batch.messages) {
    assert.equal(message.signable, false);
    if (message.facts) {
      for (const value of Object.values(message.facts)) assert.equal(typeof value, "string");
    }
  }
}

async function signerRefusal(
  messages: { address: string; amountNano: bigint; payload: string | null }[],
) {
  try {
    await decodeTonConnectMessages(messages, { ownAddress: OWN, usdtJettonWallet: usdtWallet });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

function dedustParams(fulfill = 0, reject = 0, referral: ton.Address | null = null) {
  return ton
    .beginCell()
    .storeUint(1_700_000_000, 32)
    .storeAddress(own)
    .storeAddress(referral)
    .storeBit(fulfill)
    .storeBit(reject)
    .endCell();
}

function nativeSwap(
  pool: string,
  givenBit = 0,
  nextBit = 0,
  fulfill = 0,
  reject = 0,
  referral: ton.Address | null = null,
) {
  return ton
    .beginCell()
    .storeUint(0xea06185d, 32)
    .storeUint(42n, 64)
    .storeCoins(1_000_000_000n)
    .storeAddress(ton.Address.parse(pool))
    .storeUint(givenBit, 1)
    .storeCoins(1n)
    .storeUint(nextBit, 1)
    .storeRef(dedustParams(fulfill, reject, referral))
    .endCell();
}

function jettonTransfer(opts: {
  units: bigint;
  destination: ton.Address;
  response?: ton.Address | null;
  custom?: ton.Cell | null;
  forwardNano?: bigint;
  forward?: ton.Cell | null;
  queryId?: bigint;
}) {
  const b = ton
    .beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(opts.queryId ?? 7n, 64)
    .storeCoins(opts.units)
    .storeAddress(opts.destination);
  if (opts.response) b.storeAddress(opts.response);
  else b.storeUint(0, 2);
  if (opts.custom) b.storeBit(1).storeRef(opts.custom);
  else b.storeBit(0);
  b.storeCoins(opts.forwardNano ?? 1n);
  if (opts.forward) b.storeBit(1).storeRef(opts.forward);
  else b.storeBit(0);
  return b.endCell();
}

describe("TON Connect explainer stays unwired and cap-locked", () => {
  it("pins the signer caps and is imported by no production file", () => {
    assert.equal(TON_SEND_CAP_TON, 75);
    assert.equal(TON_SEND_CAP_NANO, 75_000_000_000n);
    assert.equal(USDT_SEND_CAP, 50);
    assert.equal(USDT_SEND_CAP_UNITS, 50_000_000n);
    assert.equal(TON_CONNECT_EXPLAIN_MESSAGE_CAP, 4);
    assert.equal(TON_CONNECT_EXPLAIN_MAX_MESSAGES, 8);
    assert.equal(USDT_FORWARD_NOTE_NANO, 200_000_000n);
    assert.equal(USDT_ATTACH_NOTE_NANO, 1_000_000_000n);
    assert.equal(USDT_FORWARD_NOTE_NANO, TON_CONNECT_USDT_FORWARD_CAP_NANO);
    assert.equal(USDT_ATTACH_NOTE_NANO, TON_CONNECT_USDT_ATTACHED_CAP_NANO);
    const here = fileURLToPath(new URL(".", import.meta.url));
    const signer = readFileSync(join(here, "mainnet-multichain.ts"), "utf8");
    assert.match(signer, /messages\.length > 4/);
    assert.doesNotMatch(signer, /ton-connect-explain|explainTonConnectMessages/);
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist" || name === ".git" || name === ".output")
          continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }
        if (!/\.(ts|tsx|mjs|js|jsx)$/.test(name)) continue;
        if (name === "ton-connect-explain.ts" || name === "ton-connect-explain.test.ts") continue;
        if (readFileSync(path, "utf8").includes("ton-connect-explain")) hits.push(path);
      }
    };
    walk(root);
    assert.deepEqual(hits, []);
    const self = readFileSync(join(here, "ton-connect-explain.ts"), "utf8");
    assert.doesNotMatch(self, /from ["'][^"']*mainnet-multichain/);
    assert.doesNotMatch(self, /\b(signTonConnect|decodeTonConnectMessages)\b/);
  });

  it("explains the pinned comment and official USDT fixtures, and the signer still accepts them", async () => {
    const batch = explain([
      msg(RECIPIENT, 1_500_000_000n, COMMENT_BOC),
      msg(usdtWallet, 100_000_000n, TEP74_BOC),
    ]);
    assertNeverSigns(batch);
    assert.equal(batch.messages[0]!.kind, "comment");
    assert.equal(batch.messages[0]!.verdict, "explained");
    assert.equal(batch.messages[0]!.facts?.comment, "hello");
    assert.match(text(batch.messages[0]!.lines), /1\.5 GRAM \(1500000000 nanotons\)/);
    assert.equal(batch.messages[1]!.kind, "jetton-transfer");
    assert.equal(batch.messages[1]!.facts?.symbol, "USDT");
    assert.equal(batch.messages[1]!.facts?.units, "10000000");
    assert.equal(batch.messages[1]!.facts?.comment, "rent");
    assert.match(text(batch.messages[1]!.lines), /10 USDT \(10000000 units\)/);
    assert.match(text(batch.messages[1]!.lines), /matches the copied per-message checks/);
    assert.doesNotMatch(text(batch.messages[1]!.lines), /fails the copied per-message checks/);
    assert.match(text(batch.messages[1]!.lines), /USDT wallet read.*does not have.*not proven/);
    await assert.rejects(
      decodeTonConnectMessages(
        [{ address: usdtWallet, amountNano: 100_000_000n, payload: TEP74_BOC }],
        { ownAddress: OWN, usdtJettonWallet: null },
      ),
    );
    assert.equal(batch.totalNano, "1600000000");
    assert.equal(batch.totalUsdtUnits, "10000000");
    assert.equal(batch.overGramCap, false);
    assert.equal(batch.overUsdtCap, false);
    const signed = await decodeTonConnectMessages(
      [
        { address: RECIPIENT, amountNano: 1_500_000_000n, payload: COMMENT_BOC },
        { address: usdtWallet, amountNano: 100_000_000n, payload: TEP74_BOC },
      ],
      { ownAddress: OWN, usdtJettonWallet: usdtWallet },
    );
    assert.equal(signed[0]!.comment, "hello");
    assert.equal(signed[1]!.kind, "usdt");
    assert.equal(signed[1]!.usdt?.units, 10_000_000n);
  });
});

describe("pinned DeDust and STON.fi bodies", () => {
  it("names a DeDust native given-in swap from the signer body, and the signer still refuses it", async () => {
    const built = dedustSwapBody(ton, own, not, {
      direction: "TON_TO_JETTON",
      amountIn: 1_000_000_000n,
      minimumOut: 80_000_000_000_000n,
      queryId: 42n,
      deadline: 1_700_000_000,
    });
    const attached = 1_000_000_000n + DEDUST_NATIVE_GAS_NANO;
    const payload = boc(built.body);
    const batch = explain([msg(DEDUST_NATIVE_VAULT, attached, payload)]);
    assertNeverSigns(batch);
    const row = batch.messages[0]!;
    assert.equal(row.kind, "dedust-native-swap");
    assert.equal(row.verdict, "explained");
    assert.equal(row.facts?.symbol, "NOT");
    assert.equal(row.facts?.bodyNano, "1000000000");
    assert.equal(row.facts?.minimumOut, "80000000000000");
    assert.equal(row.facts?.queryId, "42");
    assert.equal(row.facts?.referral, "none");
    assert.equal(row.facts?.opcode, "0xea06185d");
    assert.match(text(row.lines), /80000 NOT \(80000000000000 units\)/);
    assert.match(text(row.lines), /floor, not a quote/);
    assert.match(text(row.lines), /this wallet/);
    assert.match(text(row.lines), /0\.25 GRAM \(250000000 nanotons\)/);
    assert.match(text(row.lines), /still refuses DEX swaps/);
    assert.match(
      await signerRefusal([{ address: DEDUST_NATIVE_VAULT, amountNano: attached, payload }]),
      /DEX swaps/,
    );
  });

  it("names a DeDust jetton swap only on the derived wallet, vault, and pool", async () => {
    const built = dedustSwapBody(ton, own, not, {
      direction: "JETTON_TO_TON",
      amountIn: 1_000_000_000n,
      minimumOut: 500_000_000n,
      queryId: 9n,
      deadline: 1_700_000_000,
    });
    const payload = boc(built.body);
    const batch = explain([msg(notWallet, DEDUST_JETTON_ATTACH_NANO, payload)]);
    assertNeverSigns(batch);
    const row = batch.messages[0]!;
    assert.equal(row.kind, "dedust-jetton-swap");
    assert.equal(row.facts?.direction, "JETTON_TO_TON");
    assert.equal(row.facts?.units, "1000000000");
    assert.equal(row.facts?.minimumOut, "500000000");
    assert.match(text(row.lines), /0\.5 GRAM \(500000000 nanotons\)/);
    assert.match(text(row.lines), /any return is not proven/);
    const spoofed = explain([msg(RECIPIENT, DEDUST_JETTON_ATTACH_NANO, payload)]);
    assert.equal(spoofed.messages[0]!.kind, "unknown");
    assert.notEqual(spoofed.messages[0]!.kind, "dedust-jetton-swap");
    assert.match(
      text(spoofed.messages[0]!.lines),
      /not to the pinned contract|not a jetton transfer|Not identified/,
    );
    assert.match(
      await signerRefusal([{ address: notWallet, amountNano: DEDUST_JETTON_ATTACH_NANO, payload }]),
      /DEX swaps|no other jettons/,
    );
  });

  it("names STON.fi v2 buy and sell from the signer cells, and the signer still refuses both", async () => {
    const buyBody = stonfiSwapBody(ton, own, major, {
      direction: "TON_TO_JETTON",
      amountIn: 2_000_000_000n,
      minimumOut: 1_100_000_000_000n,
      queryId: 7n,
      deadline: 1_700_000_100,
    });
    const buyPayload = boc(buyBody);
    const buy = explain([msg(major.routerPtonWallet, 2_310_000_000n, buyPayload)]);
    assertNeverSigns(buy);
    assert.equal(buy.messages[0]!.kind, "stonfi-buy");
    assert.equal(buy.messages[0]!.facts?.refFeeBps, "50");
    assert.equal(buy.messages[0]!.facts?.bodyNano, "2000000000");
    assert.equal(buy.messages[0]!.facts?.minimumOut, "1100000000000");
    assert.equal(buy.messages[0]!.facts?.opcode, "0x01f3835d");
    assert.match(text(buy.messages[0]!.lines), /1100 MAJOR/);
    assert.match(text(buy.messages[0]!.lines), /does not multiply that into tokens/);
    assert.match(
      await signerRefusal([
        { address: major.routerPtonWallet, amountNano: 2_310_000_000n, payload: buyPayload },
      ]),
      /DEX swaps|doesn't sign contract calls/,
    );

    const sellBody = stonfiSwapBody(ton, own, major, {
      direction: "JETTON_TO_TON",
      amountIn: 1_000_000_000n,
      minimumOut: 900_000_000n,
      queryId: 8n,
      deadline: 1_700_000_100,
    });
    const sellPayload = boc(sellBody);
    const sell = explain([msg(majorWallet, 300_000_000n, sellPayload)]);
    assert.equal(sell.messages[0]!.kind, "stonfi-sell");
    assert.equal(sell.messages[0]!.facts?.direction, "JETTON_TO_TON");
    assert.equal(sell.messages[0]!.facts?.minimumOut, "900000000");
    assert.match(text(sell.messages[0]!.lines), /proxy-TON/);
    assert.match(text(sell.messages[0]!.lines), /not proof of GRAM received/);
    assert.match(
      await signerRefusal([
        { address: majorWallet, amountNano: 300_000_000n, payload: sellPayload },
      ]),
      /DEX swaps|no other jettons/,
    );
  });

  it("refuses a DeDust opcode on the wrong contract, the wrong pool, another hop, and a fulfill payload", () => {
    const attached = 1_250_000_000n;
    const onVault = nativeSwap(not.pool);
    const ok = explain([msg(DEDUST_NATIVE_VAULT, attached, boc(onVault))]);
    assert.equal(ok.messages[0]!.kind, "dedust-native-swap");

    const spoof = explain([msg(RECIPIENT, attached, boc(onVault))]);
    assert.equal(spoof.messages[0]!.verdict, "unknown");
    assert.match(text(spoof.messages[0]!.lines), /0xea06185d/);
    assert.match(text(spoof.messages[0]!.lines), /not to the pinned contract/);

    const wrongPool = explain([msg(DEDUST_NATIVE_VAULT, attached, boc(nativeSwap(RECIPIENT)))]);
    assert.equal(wrongPool.messages[0]!.verdict, "unknown");
    assert.match(text(wrongPool.messages[0]!.lines), /not one SolPortal has pinned/);

    const hop = explain([msg(DEDUST_NATIVE_VAULT, attached, boc(nativeSwap(not.pool, 0, 1)))]);
    assert.match(text(hop.messages[0]!.lines), /another hop/);
    const givenOut = explain([msg(DEDUST_NATIVE_VAULT, attached, boc(nativeSwap(not.pool, 1, 0)))]);
    assert.match(text(givenOut.messages[0]!.lines), /not given-in/);
    const fulfill = explain([
      msg(DEDUST_NATIVE_VAULT, attached, boc(nativeSwap(not.pool, 0, 0, 1, 0))),
    ]);
    assert.match(text(fulfill.messages[0]!.lines), /fulfill or reject/);

    const referred = explain([
      msg(
        DEDUST_NATIVE_VAULT,
        attached,
        boc(nativeSwap(not.pool, 0, 0, 0, 0, ton.Address.parse(RECIPIENT))),
      ),
    ]);
    assert.equal(referred.messages[0]!.kind, "dedust-native-swap");
    assert.notEqual(referred.messages[0]!.facts?.referral, "none");
    assert.match(text(referred.messages[0]!.lines), /Referral address/);
    for (const batch of [spoof, wrongPool, hop, givenOut, fulfill, referred])
      assertNeverSigns(batch);
  });

  it("refuses a STON.fi referral fee above 100 bps and a custom swap payload", () => {
    const high = stonfiSwapPayloadCell(ton, {
      tokenWallet1: ton.Address.parse(major.routerJettonWallet),
      refund: own,
      excesses: own,
      deadline: 1_700_000_100,
      minimumOut: 1n,
      receiver: own,
      refFeeBps: 101,
      refAddress: own,
    });
    const highBody = stonfiPtonBodyCell(ton, {
      queryId: 7n,
      amountIn: 1_000_000_000n,
      refund: own,
      payload: high,
    });
    const highBatch = explain([msg(major.routerPtonWallet, 1_310_000_000n, boc(highBody))]);
    assert.equal(highBatch.messages[0]!.verdict, "unknown");
    assert.match(text(highBatch.messages[0]!.lines), /101 bps/);
    assert.notEqual(highBatch.messages[0]!.kind, "stonfi-buy");

    const extra = ton
      .beginCell()
      .storeCoins(1n)
      .storeAddress(own)
      .storeCoins(0)
      .storeBit(1)
      .storeRef(ton.beginCell().storeUint(1, 8).endCell())
      .storeCoins(0)
      .storeBit(0)
      .storeUint(50, 16)
      .storeAddress(own)
      .endCell();
    const swap = ton
      .beginCell()
      .storeUint(0x6664de2a, 32)
      .storeAddress(ton.Address.parse(major.routerJettonWallet))
      .storeAddress(own)
      .storeAddress(own)
      .storeUint(1_700_000_100, 64)
      .storeRef(extra)
      .endCell();
    const body = ton
      .beginCell()
      .storeUint(0x01f3835d, 32)
      .storeUint(7n, 64)
      .storeCoins(1_000_000_000n)
      .storeAddress(own)
      .storeBit(1)
      .storeRef(swap)
      .endCell();
    const custom = explain([msg(major.routerPtonWallet, 1_310_000_000n, boc(body))]);
    assert.equal(custom.messages[0]!.verdict, "unknown");
    assert.match(text(custom.messages[0]!.lines), /custom payload/);
    assertNeverSigns(highBatch);
    assertNeverSigns(custom);
  });
});

describe("jetton, NFT, and game-shaped calls", () => {
  it("shows a hidden jetton drain instead of calling it a plain transfer", () => {
    const hidden = jettonTransfer({
      units: 1_000_000n,
      destination: ton.Address.parse(RECIPIENT),
      response: own,
      custom: ton.beginCell().storeUint(0xdeadbeef, 32).endCell(),
      forwardNano: 5_000_000_000n,
      forward: ton.beginCell().storeUint(0xe3a0d482, 32).endCell(),
    });
    const batch = explain([msg(usdtWallet, 2_000_000_000n, boc(hidden))]);
    assertNeverSigns(batch);
    const row = batch.messages[0]!;
    assert.equal(row.verdict, "unknown");
    assert.notEqual(row.kind, "jetton-transfer");
    assert.notEqual(row.kind, "dedust-jetton-swap");
    assert.equal(row.facts?.units, "1000000");
    assert.equal(row.facts?.forwardNano, "5000000000");
    assert.match(text(row.lines), /Custom payload/);
    assert.match(text(row.lines), /published DEX opcode/);
    assert.match(text(row.lines), /any return is not proven/);
    assert.match(text(row.lines), /above 0\.2 GRAM/);
    assert.match(text(row.lines), /above 1 GRAM/);
    assert.equal(batch.totalUsdtUnits, "1000000");
    assert.equal(batch.overUsdtCap, false);
  });

  it("sends jettons to a pinned vault with no swap and does not call that a transfer or a swap", () => {
    const bare = jettonTransfer({
      units: 1_000_000_000n,
      destination: ton.Address.parse(not.jettonVault),
      response: own,
    });
    const batch = explain([msg(notWallet, DEDUST_JETTON_ATTACH_NANO, boc(bare))]);
    assert.equal(batch.messages[0]!.verdict, "unknown");
    assert.match(text(batch.messages[0]!.lines), /not the reviewed swap/);
    assert.notEqual(batch.messages[0]!.kind, "jetton-transfer");
    assertNeverSigns(batch);
  });

  it("keeps a huge USDT amount in integer text and over the 50 cap, including a split", () => {
    const units = 2n ** 112n;
    const huge = jettonTransfer({
      units,
      destination: ton.Address.parse(RECIPIENT),
      response: own,
    });
    const one = explain([msg(usdtWallet, 100_000_000n, boc(huge))]);
    assertNeverSigns(one);
    assert.equal(one.messages[0]!.kind, "jetton-transfer");
    assert.equal(one.messages[0]!.facts?.units, units.toString());
    assert.equal(one.totalUsdtUnits, units.toString());
    assert.equal(one.overUsdtCap, true);
    const shown = text(one.messages[0]!.lines);
    const base = 10n ** 6n;
    const whole = (units / base).toString();
    const frac = (units % base).toString().padStart(6, "0").replace(/0+$/, "");
    assert.match(shown, new RegExp(`${whole}\\.${frac} USDT \\(${units.toString()} units\\)`));
    assert.doesNotMatch(one.messages[0]!.facts?.units ?? "", /e\+|\\./);
    assert.match(shown, /over the 50 USDT signer cap/);

    const half = jettonTransfer({
      units: 30_000_000n,
      destination: ton.Address.parse(RECIPIENT),
      response: own,
    });
    const split = explain([
      msg(usdtWallet, 100_000_000n, boc(half)),
      msg(usdtWallet, 100_000_000n, boc(half)),
    ]);
    assert.equal(split.totalUsdtUnits, "60000000");
    assert.equal(split.overUsdtCap, true);
    assert.match(text(split.lines), /Splitting it across messages does not raise the cap/);
    assert.equal(split.overGramCap, false);
  });

  it("reads an NFT transfer shape and still does not identify a collection", async () => {
    const batch = explain([msg(RECIPIENT, 100_000_000n, TEP62_BOC)]);
    assertNeverSigns(batch);
    const row = batch.messages[0]!;
    assert.equal(row.kind, "nft-shape");
    assert.equal(row.verdict, "unknown");
    assert.equal(row.facts?.opcode, "0x5fcc3d14");
    assert.match(text(row.lines), /New owner/);
    assert.match(text(row.lines), /any return is not proven/);
    assert.match(text(row.lines), /No NFT collection is pinned/);
    assert.match(text(row.lines), /still refuses NFT transfers/);
    assert.match(
      await signerRefusal([{ address: RECIPIENT, amountNano: 100_000_000n, payload: TEP62_BOC }]),
      /NFT transfers/,
    );

    const onUsdt = explain([msg(usdtWallet, 100_000_000n, TEP62_BOC)]);
    assert.equal(onUsdt.messages[0]!.kind, "unknown");
    assert.notEqual(onUsdt.messages[0]!.kind, "nft-shape");
    assert.match(text(onUsdt.messages[0]!.lines), /not a jetton transfer/);
    assert.equal(onUsdt.totalUsdtUnits, null);
    assert.equal(onUsdt.overUsdtCap, true);
  });

  it("does not identify a game, stake, or unknown opcode from the opcode alone", () => {
    for (const op of [0x47d54391, 0x37c096df]) {
      const body = boc(ton.beginCell().storeUint(op, 32).storeUint(1n, 64).endCell());
      const row = explain([msg(RECIPIENT, 1_000_000_000n, body)]).messages[0]!;
      assert.equal(row.verdict, "unknown");
      assert.match(text(row.lines), /Unknown contract call/);
      assert.doesNotMatch(
        text(row.lines),
        /Tonstakers|liquidity deposit|not to the pinned contract/,
      );
    }
    const named = explain([
      msg(RECIPIENT, 1_000_000_000n, boc(ton.beginCell().storeUint(0x47d54391, 32).endCell())),
    ]);
    for (const [op, name] of [
      [0x595f07bc, "jetton burn"],
      [0x25938561, "STON.fi v1"],
    ] as const) {
      const body = boc(ton.beginCell().storeUint(op, 32).storeUint(1n, 64).endCell());
      const row = explain([msg(RECIPIENT, 1_000_000_000n, body)]).messages[0]!;
      assert.equal(row.verdict, "unknown");
      assert.match(text(row.lines), new RegExp(name));
      assert.match(text(row.lines), /does not review that action/);
      assert.doesNotMatch(text(row.lines), /not to the pinned contract/);
    }
    const burnOnUsdt = explain([
      msg(usdtWallet, 100_000_000n, boc(ton.beginCell().storeUint(0x595f07bc, 32).endCell())),
    ]);
    assert.equal(burnOnUsdt.messages[0]!.kind, "unknown");
    assert.match(text(burnOnUsdt.messages[0]!.lines), /jetton burn/);
    assert.equal(burnOnUsdt.totalUsdtUnits, null);

    const game = boc(ton.beginCell().storeUint(0x12345678, 32).storeUint(1n, 64).endCell());
    const unknown = explain([msg(RECIPIENT, 1_000_000_000n, game)]);
    assert.match(text(unknown.messages[0]!.lines), /No game contract is pinned/);
    assert.equal(unknown.messages[0]!.facts, null);
    assertNeverSigns(named);
    assertNeverSigns(unknown);
  });
});

it("classifies every pinned jetton recipient instead of calling it unpinned", () => {
  const cases = [
    [DEDUST_NATIVE_VAULT, /pinned DeDust native vault/],
    [major.routerPtonWallet, /proxy-TON \(pTON\) wallet/],
    [not.pool, /pinned NOT pool/],
    [not.master, /pinned NOT jetton master/],
    [majorWallet, /derived MAJOR jetton wallet/],
    [major.router, /pinned STON\.fi MAJOR router/],
    [major.routerJettonWallet, /router jetton wallet/],
    [not.jettonVault, /DeDust NOT jetton vault/],
  ] as const;
  for (const [destination, label] of cases) {
    const body = jettonTransfer({
      units: 1n,
      destination: ton.Address.parse(destination),
      response: own,
    });
    const batch = explain([msg(notWallet, 100_000_000n, boc(body))]);
    const row = batch.messages[0]!;
    assert.equal(row.verdict, "unknown", destination);
    assert.match(text(row.lines), label);
    assert.doesNotMatch(text(row.lines), /not in this decoder's pinned address set/);
    assertNeverSigns(batch);
  }
});

it("flags dangerous terms in explained DeDust and STON.fi swaps", () => {
  const attacker = ton.Address.parse(RECIPIENT);
  const params = ton
    .beginCell()
    .storeUint(1, 32)
    .storeAddress(attacker)
    .storeAddress(attacker)
    .storeBit(0)
    .storeBit(0)
    .endCell();
  const dedust = ton
    .beginCell()
    .storeUint(0xea06185d, 32)
    .storeUint(42n, 64)
    .storeCoins(0n)
    .storeAddress(ton.Address.parse(not.pool))
    .storeUint(0, 1)
    .storeCoins(0n)
    .storeBit(0)
    .storeRef(params)
    .endCell();
  const unbounceVault = ton.Address.parse(DEDUST_NATIVE_VAULT).toString({
    bounceable: false,
    testOnly: false,
  });
  const dedustRow = explain([msg(unbounceVault, 250_000_000n, boc(dedust))]).messages[0]!;
  assert.equal(dedustRow.verdict, "explained");
  for (const pattern of [
    /Danger: the swap amount field is zero/,
    /Danger: the minimum-out field is zero/,
    /Danger: the output recipient address field is not this wallet/,
    /Danger: the referral address field is not this wallet/,
    /Danger: bounce is off/,
    /no clock, so whether it has expired is not proven/,
    /No quote or slippage proof/,
  ])
    assert.match(text(dedustRow.lines), pattern);

  const stonSwap = (tokenWallet: string) =>
    ton
      .beginCell()
      .storeUint(0x6664de2a, 32)
      .storeAddress(ton.Address.parse(tokenWallet))
      .storeAddress(attacker)
      .storeAddress(attacker)
      .storeUint(1n, 64)
      .storeRef(
        ton
          .beginCell()
          .storeCoins(0n)
          .storeAddress(attacker)
          .storeCoins(1_000_000_000n)
          .storeBit(0)
          .storeCoins(2_000_000_000n)
          .storeBit(0)
          .storeUint(50, 16)
          .storeAddress(attacker)
          .endCell(),
      )
      .endCell();
  const sell = jettonTransfer({
    units: 0n,
    destination: ton.Address.parse(major.router),
    response: attacker,
    forwardNano: 1n,
    forward: stonSwap(major.routerPtonWallet),
  });
  const unbounceWallet = ton.Address.parse(majorWallet).toString({
    bounceable: false,
    testOnly: false,
  });
  const sellRow = explain([msg(unbounceWallet, 300_000_000n, boc(sell))]).messages[0]!;
  assert.equal(sellRow.kind, "stonfi-sell");
  for (const pattern of [
    /Danger: the swap amount field is zero/,
    /Danger: the minimum-out field is zero/,
    /Danger: the output receiver address field is not this wallet/,
    /Danger: the swap refund address field is not this wallet/,
    /Danger: the excesses address field is not this wallet/,
    /Danger: the response address field is not this wallet/,
    /Danger: the referral address field is not this wallet/,
    /Danger: bounce is off/,
    /Danger: the swap forward-gas field.*more than/,
    /Danger: the refund forward-gas field.*more than/,
    /no clock, so whether it has expired is not proven/,
  ])
    assert.match(text(sellRow.lines), pattern);

  const buy = ton
    .beginCell()
    .storeUint(0x01f3835d, 32)
    .storeUint(7n, 64)
    .storeCoins(0n)
    .storeAddress(attacker)
    .storeBit(1)
    .storeRef(stonSwap(major.routerJettonWallet))
    .endCell();
  const buyRow = explain([msg(major.routerPtonWallet, 300_000_000n, boc(buy))]).messages[0]!;
  assert.equal(buyRow.kind, "stonfi-buy");
  assert.match(
    text(buyRow.lines),
    /Danger: the proxy-transfer refund address field is not this wallet/,
  );
  assert.match(text(buyRow.lines), /Danger: the swap forward-gas field.*more than/);
});

describe("adversarial cells, caps, and refusal", () => {
  it("flags a split over the 75 GRAM cap without raising it, including the exact boundary", () => {
    const under = explain([msg(RECIPIENT, TON_SEND_CAP_NANO)]);
    assert.equal(under.overGramCap, false);
    assert.match(text(under.lines), /within the 75 GRAM cap/);
    assert.match(text(under.messages[0]!.lines), /Bounce is off/);
    const over = explain([msg(RECIPIENT, TON_SEND_CAP_NANO + 1n)]);
    assert.equal(over.overGramCap, true);
    const part = 20_000_000_000n;
    const split = explain([
      msg(RECIPIENT, part),
      msg(RECIPIENT, part),
      msg(RECIPIENT, part),
      msg(RECIPIENT, part),
    ]);
    assert.equal(split.messages.length, 4);
    assert.equal(split.totalNano, (part * 4n).toString());
    assert.equal(split.overGramCap, true);
    assert.equal(split.overMessageCap, false);
    assert.match(text(split.lines), /Splitting it across messages does not raise the cap/);
    assertNeverSigns(split);
  });

  it("does not decode a huge message count, and reports more than the signer accepts", () => {
    const eight = explain(Array.from({ length: 8 }, () => msg(RECIPIENT, 1n)));
    assert.equal(eight.messages.length, 8);
    assert.equal(eight.totalNano, "8");
    assert.equal(eight.overMessageCap, true);
    assert.match(text(eight.lines), /more than the 4 the signer accepts/);
    const nine = explain(Array.from({ length: 9 }, () => msg(RECIPIENT, 50_000_000_000n)));
    assert.equal(nine.messages.length, 0);
    assert.equal(nine.totalNano, null);
    assert.equal(nine.totalUsdtUnits, null);
    assert.equal(nine.overGramCap, true);
    assert.equal(nine.overUsdtCap, true);
    assert.equal(nine.overMessageCap, true);
    assert.match(text(nine.lines), /were not decoded/);
    assertNeverSigns(nine);
  });

  it("stops on stateInit before the body, and on extra currency or a supplied jetton wallet", () => {
    const payload = ton.comment("steal").toBoc().toString("base64");
    const deployed = explain([msg(RECIPIENT, 1_000_000_000n, payload, { stateInit: payload })]);
    assert.equal(deployed.messages[0]!.verdict, "unknown");
    assert.equal(deployed.messages[0]!.facts, null);
    assert.match(text(deployed.messages[0]!.lines), /stateInit/);
    assert.doesNotMatch(text(deployed.messages[0]!.lines), /steal/);
    const emptyInit = explain([msg(RECIPIENT, 1_000_000_000n, payload, { stateInit: "" })]);
    assert.match(text(emptyInit.messages[0]!.lines), /stateInit/);
    assert.doesNotMatch(text(emptyInit.messages[0]!.lines), /steal/);
    const extra = explain([msg(RECIPIENT, 1_000_000_000n, payload, { extraCurrency: { 1: "5" } })]);
    assert.match(text(extra.messages[0]!.lines), /extra currency/);
    assert.equal(extra.messages[0]!.facts, null);
    const supplied = explainTonConnectMessages([msg(RECIPIENT, 1n)], {
      ownAddress: OWN,
      usdtJettonWallet: usdtWallet,
    } as { ownAddress: string });
    assert.equal(supplied.messages.length, 0);
    assert.match(text(supplied.lines), /supplied jetton wallet is not accepted/);
    assert.equal(supplied.signable, false);
    const field = explain([msg(RECIPIENT, 1n, null, { payload: null } as ExplainMessage)]);
    // payload null is a plain send; an unknown key is not.
    const sneaky = explainTonConnectMessages(
      [
        {
          address: RECIPIENT,
          amountNano: 1n,
          jettonWallet: usdtWallet,
        } as unknown as ExplainMessage,
      ],
      ctx,
    );
    assert.match(text(sneaky.messages[0]!.lines), /field this decoder does not read/);
    assert.equal(sneaky.totalUsdtUnits, null);
    assertNeverSigns(deployed);
    assert.equal(field.messages[0]!.kind, "plain");
  });

  it("rejects bad cells, truncated bodies, anycast, non-canonical coins, and the wrong opcode", async () => {
    const bad = explain([msg(RECIPIENT, 1n, "!!!!")]);
    assert.equal(bad.messages[0]!.verdict, "malformed");
    assert.equal(bad.totalNano, "1");
    const zero = explain([msg(RECIPIENT, 0n)]);
    assert.equal(zero.messages[0]!.verdict, "malformed");
    assert.equal(zero.totalNano, null);
    assert.equal(zero.totalUsdtUnits, null);
    assert.equal(zero.overGramCap, true);
    assert.equal(zero.overUsdtCap, true);
    const trailing = Buffer.concat([
      ton.comment("hi").toBoc({ crc32: false }),
      Buffer.from([0]),
    ]).toString("base64");
    const trailed = explain([msg(RECIPIENT, 1n, trailing)]);
    assert.equal(trailed.messages[0]!.verdict, "malformed");
    const short = explain([
      msg(usdtWallet, 1n, boc(ton.beginCell().storeUint(0x0f8a7ea5, 32).endCell())),
    ]);
    assert.equal(short.messages[0]!.verdict, "malformed");
    assert.equal(short.totalUsdtUnits, null);
    assert.equal(short.overUsdtCap, true);
    const truncatedNft = explain([
      msg(RECIPIENT, 1n, boc(ton.beginCell().storeUint(0x5fcc3d14, 32).endCell())),
    ]);
    assert.equal(truncatedNft.messages[0]!.verdict, "malformed");

    const anycast = ton
      .beginCell()
      .storeUint(0x0f8a7ea5, 32)
      .storeUint(7n, 64)
      .storeCoins(10_000_000n)
      .storeUint(2, 2)
      .storeBit(1)
      .storeUint(1, 5)
      .storeBit(1)
      .storeInt(0, 8)
      .storeBuffer(Buffer.alloc(32, 7))
      .storeAddress(own)
      .storeBit(0)
      .storeCoins(1n)
      .storeBit(0);
    const anycastBatch = explain([msg(usdtWallet, 100_000_000n, boc(anycast.endCell()))]);
    assert.equal(anycastBatch.messages[0]!.verdict, "unknown");
    assert.equal(anycastBatch.messages[0]!.facts, null);
    assert.match(text(anycastBatch.messages[0]!.lines), /anycast/);
    assert.equal(anycastBatch.totalUsdtUnits, null);

    const nonCanonical = ton
      .beginCell()
      .storeUint(0x0f8a7ea5, 32)
      .storeUint(7n, 64)
      .storeUint(2, 4)
      .storeUint(1, 16)
      .storeAddress(ton.Address.parse(RECIPIENT))
      .storeAddress(own)
      .storeBit(0)
      .storeCoins(1n)
      .storeBit(0);
    const coins = explain([msg(usdtWallet, 100_000_000n, boc(nonCanonical.endCell()))]);
    assert.equal(coins.messages[0]!.verdict, "malformed");
    assert.match(text(coins.messages[0]!.lines), /non-canonical/);
    assert.equal(coins.totalUsdtUnits, null);

    const wrong = explain([
      msg(
        DEDUST_NATIVE_VAULT,
        1n,
        boc(ton.beginCell().storeUint(0x01f3835d, 32).storeUint(1n, 64).endCell()),
      ),
    ]);
    assert.equal(wrong.messages[0]!.verdict, "unknown");
    assert.match(text(wrong.messages[0]!.lines), /not the native swap/);
    assert.notEqual(wrong.messages[0]!.kind, "stonfi-buy");

    let chain = ton.beginCell().endCell();
    for (let i = 0; i < 10; i++) chain = ton.beginCell().storeRef(chain).endCell();
    const deep = explain([
      msg(RECIPIENT, 1n, boc(ton.beginCell().storeUint(0, 32).storeRef(chain).endCell())),
    ]);
    assert.equal(deep.messages[0]!.verdict, "unknown");
    assert.match(text(deep.messages[0]!.lines), /too deep/);

    const bidi = ton
      .beginCell()
      .storeUint(0, 32)
      .storeBuffer(Buffer.from("\u202ehidden", "utf8"))
      .endCell();
    const hiddenText = explain([msg(RECIPIENT, 1n, boc(bidi))]);
    assert.equal(hiddenText.messages[0]!.verdict, "unknown");
    assert.doesNotMatch(text(hiddenText.messages[0]!.lines), /hidden/);

    const other = new ton.Address(-1, Buffer.alloc(32, 9));
    const foreign = jettonTransfer({ units: 1n, destination: other, response: own });
    const wc = explain([msg(usdtWallet, 100_000_000n, boc(foreign))]);
    assert.match(text(wc.messages[0]!.lines), /workchain 0/);
    assert.equal(wc.totalUsdtUnits, null);
    assert.match(
      await signerRefusal([
        {
          address: RECIPIENT,
          amountNano: 1n,
          payload: boc(ton.beginCell().storeUint(0x12345678, 32).endCell()),
        },
      ]),
      /doesn't sign|contract calls|unknown/,
    );

    const shortAddr = ton
      .beginCell()
      .storeUint(0x0f8a7ea5, 32)
      .storeUint(7n, 64)
      .storeCoins(1n)
      .storeUint(2, 2);
    const shortAddress = explain([msg(usdtWallet, 100_000_000n, boc(shortAddr.endCell()))]);
    assert.equal(shortAddress.messages[0]!.verdict, "malformed");
    assert.doesNotMatch(text(shortAddress.messages[0]!.lines), /anycast/);
    assert.equal(shortAddress.totalUsdtUnits, null);
  });

  it("USDT notes agree with the signer, including the exact caps and a split", async () => {
    const plain = (units: bigint, forwardNano = 1n, destination = ton.Address.parse(RECIPIENT)) =>
      boc(
        jettonTransfer({
          units,
          destination,
          response: own,
          forwardNano,
        }),
      );
    const one = async (address: string, amountNano: bigint, payload: string): Promise<boolean> => {
      const shown = text(explain([msg(address, amountNano, payload)]).messages[0]!.lines);
      const refused = await signerRefusal([{ address, amountNano, payload }]);
      if (refused === "") {
        assert.match(shown, /matches the copied per-message checks/);
        assert.doesNotMatch(shown, /fails the copied per-message checks/);
        return true;
      }
      assert.doesNotMatch(shown, /matches the copied per-message checks/);
      return false;
    };

    assert.equal(await one(usdtWallet, 100_000_000n, TEP74_BOC), true);
    assert.equal(
      await one(usdtWallet, USDT_ATTACH_NOTE_NANO, plain(1_000_000n, USDT_FORWARD_NOTE_NANO)),
      true,
      "1 GRAM attached and 0.2 GRAM forwarded are still inside",
    );
    assert.equal(await one(usdtWallet, 100_000_000n, plain(USDT_SEND_CAP_UNITS)), true);

    const overUnit = plain(USDT_SEND_CAP_UNITS + 1n);
    assert.equal(await one(usdtWallet, 100_000_000n, overUnit), false);
    assert.match(
      text(explain([msg(usdtWallet, 100_000_000n, overUnit)]).messages[0]!.lines),
      /fails the copied per-message checks/,
    );

    const toSelf = plain(1_000_000n, 1n, own);
    assert.equal(await one(usdtWallet, 100_000_000n, toSelf), false);
    assert.match(
      text(explain([msg(usdtWallet, 100_000_000n, toSelf)]).messages[0]!.lines),
      /destination field is this wallet/,
    );

    const noResponse = boc(
      jettonTransfer({
        units: 1_000_000n,
        destination: ton.Address.parse(RECIPIENT),
        forwardNano: 1n,
      }),
    );
    assert.equal(await one(usdtWallet, 100_000_000n, noResponse), false);

    const unbounce = ton.Address.parse(usdtWallet).toString({ bounceable: false, testOnly: false });
    assert.equal(await one(unbounce, 100_000_000n, plain(1_000_000n)), false);
    assert.match(
      text(explain([msg(unbounce, 100_000_000n, plain(1_000_000n))]).messages[0]!.lines),
      /not bounceable/,
    );

    const overAttach = plain(1_000_000n);
    assert.equal(await one(usdtWallet, USDT_ATTACH_NOTE_NANO + 1n, overAttach), false);
    const overForward = plain(1_000_000n, USDT_FORWARD_NOTE_NANO + 1n);
    assert.equal(await one(usdtWallet, USDT_ATTACH_NOTE_NANO, overForward), false);
    const forwardTooBig = plain(1_000_000n, 200_000_000n);
    assert.equal(await one(usdtWallet, 100_000_000n, forwardTooBig), false);
    assert.match(
      text(explain([msg(usdtWallet, 100_000_000n, forwardTooBig)]).messages[0]!.lines),
      /more than the/,
    );

    const zero = plain(0n);
    assert.equal(await one(usdtWallet, 100_000_000n, zero), false);

    const half = plain(30_000_000n);
    assert.equal(await one(usdtWallet, 100_000_000n, half), true);
    const split = explain([
      msg(usdtWallet, 100_000_000n, half),
      msg(usdtWallet, 100_000_000n, half),
    ]);
    assert.match(text(split.messages[0]!.lines), /matches the copied per-message checks/);
    assert.equal(split.overUsdtCap, true);
    assert.notEqual(
      await signerRefusal([
        { address: usdtWallet, amountNano: 100_000_000n, payload: half },
        { address: usdtWallet, amountNano: 100_000_000n, payload: half },
      ]),
      "",
    );

    const custom = boc(
      jettonTransfer({
        units: 1_000_000n,
        destination: ton.Address.parse(RECIPIENT),
        response: own,
        custom: ton.beginCell().storeUint(1, 8).endCell(),
      }),
    );
    assert.equal(await one(usdtWallet, 100_000_000n, custom), false);
    const dexForward = boc(
      jettonTransfer({
        units: 1_000_000n,
        destination: ton.Address.parse(RECIPIENT),
        response: own,
        forwardNano: 1n,
        forward: ton.beginCell().storeUint(0xe3a0d482, 32).endCell(),
      }),
    );
    assert.equal(await one(usdtWallet, 100_000_000n, dexForward), false);
  });
});
