// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { MemoryRateStore, resetRateStoreCache, setRateStore } from "../rate-store.ts";
import { MemoryLedger, setLedger } from "./xchain.server.ts";
import { botIdFromToken, handlePartnerConfig, handlePartnerStats, parsePartnerMap, statsForRef, verifyTelegramLogin } from "./partner-stats.server.ts";
import { NOT_A_PARTNER_TEXT, monthStatsFor, partnerLinks, partnerMessage } from "./partner-stats.ts";
import { previousMonth, summarizeMonth, trimQuote, type SwapRecord } from "./xchain.ts";
import { loginFromLocation, telegramLoginUrl } from "./partner-login.ts";
import { partnerReply } from "../../routes/api/telegram-webhook.ts";

const TOKEN = "1234567890:TEST-bot-token";
const ORIGIN = "https://app.solportalwallet.com";
const NOW = Date.UTC(2026, 11, 7, 12);
const NOW_SEC = Math.floor(NOW / 1000);
const PARTNER_ID = 111111;
const OTHER_PARTNER_ID = 222222;
const env = { TELEGRAM_BOT_TOKEN: TOKEN, XCHAIN_PARTNERS: `${PARTNER_ID}=gamea,${OTHER_PARTNER_ID}=gameb` };

function signLogin(fields: Record<string, string | number>, token = TOKEN) {
  const dcs = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const hash = createHmac("sha256", createHash("sha256").update(token).digest()).update(dcs).digest("hex");
  return { ...fields, hash };
}

function signInitData(userId: number, token = TOKEN, authDate = NOW_SEC) {
  const p = new URLSearchParams({ auth_date: String(authDate), user: JSON.stringify({ id: userId, first_name: "P" }) });
  const dcs = [...p.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  p.set("hash", createHmac("sha256", secret).update(dcs).digest("hex"));
  return p.toString();
}

const rec = (id: string, ref: string | null, state: SwapRecord["state"], createdAt: number, extra: Partial<SwapRecord> = {}): SwapRecord => ({
  id,
  ref,
  amountSol: 0.5,
  depositUsd: 31,
  feeUsd: 0.2,
  affiliateUsd: 0.01,
  subFeeUsd: 0.09,
  estimatedOut: 38,
  createdAt,
  state,
  updatedAt: createdAt,
  ownerToken: `OWNER_${id}`,
  subAffiliateId: `SUB_${ref}`,
  ...extra,
});

const post = (body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
  new Request(`${ORIGIN}/api/partner/stats`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

let ledger: MemoryLedger;
const DEC = Date.UTC(2026, 11, 3);
const NOV = Date.UTC(2026, 10, 20);

describe("partner stats", () => {
  beforeEach(async () => {
    setRateStore(new MemoryRateStore());
    ledger = new MemoryLedger();
    setLedger(ledger);
    for (const r of [
      rec("TXA1", "gamea", "complete", DEC),
      rec("TXA2", "gamea", "awaiting_deposit", DEC),
      rec("TXA3", "gamea", "complete", NOV, { depositUsd: 60, subFeeUsd: 0.2 }),
      rec("TXB1", "gameb", "complete", DEC, { depositUsd: 999, subFeeUsd: 5 }),
      rec("TXN1", null, "complete", DEC),
    ])
      await ledger.put(r);
  });
  afterEach(() => {
    setRateStore(null);
    resetRateStoreCache();
    setLedger(null);
  });

  it("parses the Telegram id -> ref map (JSON or pairs) and drops junk", () => {
    assert.deepEqual([...parsePartnerMap('{"111":"GameA","x":"y","222":"bad code"}')], [[111, "gamea"]]);
    assert.deepEqual([...parsePartnerMap("111=gamea, 222=gameb,junk")], [[111, "gamea"], [222, "gameb"]]);
    assert.equal(parsePartnerMap(undefined).size, 0);
  });

  it("counts only the partner's own ref: started, completed, completed volume USD, sub-fee earnings, this and last month", async () => {
    const s = await statsForRef("gamea", NOW);
    assert.equal(s.thisMonth.month, "2026-12");
    assert.deepEqual(s.thisMonth, { month: "2026-12", swapsStarted: 2, swapsCompleted: 1, volumeUsd: 31, earningsUsd: 0.09, claimFees: { month: "2026-12", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" } });
    assert.deepEqual(s.lastMonth, { month: "2026-11", swapsStarted: 1, swapsCompleted: 1, volumeUsd: 60, earningsUsd: 0.2, claimFees: { month: "2026-11", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" } });
    assert.deepEqual(s.links, partnerLinks("gamea"));
    assert.equal(s.links.telegram, "https://t.me/SolPortalWalletbot?start=gamea");
    const text = JSON.stringify(s);
    for (const leak of ["gameb", "TXA1", "TXB1", "OWNER_", "SUB_", "999"]) assert.ok(!text.includes(leak), leak);
  });

  it("previousMonth wraps the year; monthStatsFor ignores other refs", () => {
    assert.equal(previousMonth("2027-01"), "2026-12");
    assert.equal(previousMonth("2026-12"), "2026-11");
    const m = monthStatsFor("gamea", "2026-12", [rec("X", "gameb", "complete", DEC)]);
    assert.deepEqual(m, { month: "2026-12", swapsStarted: 0, swapsCompleted: 0, volumeUsd: 0, earningsUsd: 0, claimFees: { month: "2026-12", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" } });
  });

  it("sub-fee lines are read from the quote and totalled in the admin summary", () => {
    const q = trimQuote("0.5", { estimatedOut: 38, feeBreakdown: [{ type: "affiliate", amountUsd: 0.01 }, { type: "sub_affiliate", amountUsd: 0.09 }, { type: "subAffiliate", amountUsd: 0.01 }] })!;
    assert.ok(Math.abs(q.subFeeUsd! - 0.1) < 1e-12);
    assert.equal(q.affiliateUsd, 0.01);
    const { totals } = summarizeMonth([rec("A", "gamea", "complete", DEC), rec("B", "gamea", "failed", DEC)]);
    assert.equal(totals.subFeeUsd, 0.09);
    assert.equal(totals.completedVolumeUsd, 31);
  });

  it("verifies Telegram Login Widget data with SHA256(bot token) and a 1 h window", () => {
    const good = signLogin({ id: PARTNER_ID, first_name: "Pat", username: "pat", auth_date: NOW_SEC });
    assert.equal(verifyTelegramLogin(good, TOKEN, NOW_SEC), PARTNER_ID);
    assert.equal(verifyTelegramLogin({ ...good, id: OTHER_PARTNER_ID }, TOKEN, NOW_SEC), null, "tampered id");
    assert.equal(verifyTelegramLogin(signLogin({ id: PARTNER_ID, auth_date: NOW_SEC }, "999:other"), TOKEN, NOW_SEC), null, "other bot");
    assert.equal(verifyTelegramLogin(signLogin({ id: PARTNER_ID, auth_date: NOW_SEC - 2 * 86400 }), TOKEN, NOW_SEC), null, "stale");
    assert.equal(verifyTelegramLogin(signLogin({ id: PARTNER_ID, auth_date: NOW_SEC - 3600 }), TOKEN, NOW_SEC), PARTNER_ID, "exactly 1 h old still counts");
    assert.equal(verifyTelegramLogin(signLogin({ id: PARTNER_ID, auth_date: NOW_SEC - 3601 }), TOKEN, NOW_SEC), null, "over 1 h cannot be replayed");
    assert.equal(verifyTelegramLogin({ id: PARTNER_ID, auth_date: NOW_SEC, hash: "zz" }, TOKEN, NOW_SEC), null);
    assert.equal(verifyTelegramLogin(null, TOKEN, NOW_SEC), null);
  });

  it("POST /api/partner/stats: own stats for a mapped partner (login or Mini App initData), partner:false otherwise", async () => {
    const res = await handlePartnerStats(post({ login: signLogin({ id: PARTNER_ID, auth_date: NOW_SEC }) }), { env, now: NOW });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.partner, true);
    assert.equal(body.stats.ref, "gamea");
    assert.equal(body.stats.thisMonth.swapsStarted, 2);
    assert.ok(!JSON.stringify(body).includes(TOKEN));

    const mini = await (await handlePartnerStats(post({ initData: signInitData(OTHER_PARTNER_ID) }), { env, now: NOW })).json();
    assert.equal(mini.stats.ref, "gameb");

    const stranger = await handlePartnerStats(post({ login: signLogin({ id: 333, auth_date: NOW_SEC }) }), { env, now: NOW });
    assert.deepEqual(await stranger.json(), { partner: false });
  });

  it("POST /api/partner/stats refuses bad signatures, cross-site calls and an unset bot token", async () => {
    assert.equal((await handlePartnerStats(post({ login: { id: PARTNER_ID, auth_date: NOW_SEC, hash: "0".repeat(64) } }), { env, now: NOW })).status, 401);
    assert.equal((await handlePartnerStats(post({ initData: signInitData(PARTNER_ID, "999:other") }), { env, now: NOW })).status, 401);
    assert.equal((await handlePartnerStats(post({ login: signLogin({ id: PARTNER_ID, auth_date: NOW_SEC }) }, {}), { env, now: NOW })).status, 403);
    assert.equal((await handlePartnerStats(post({}), { env: {}, now: NOW })).status, 503);
  });

  it("config exposes only the public bot id", async () => {
    const res = handlePartnerConfig({ env });
    assert.deepEqual(await res.json(), { botId: "1234567890" });
    assert.equal(botIdFromToken("nope"), null);
    assert.equal(handlePartnerConfig({ env: {} }).status, 503);
  });

  it("bot /partner: mapped id gets its own message; anyone else gets the short refusal", async () => {
    process.env.XCHAIN_PARTNERS = env.XCHAIN_PARTNERS;
    try {
      const msg = await partnerReply(PARTNER_ID, NOW);
      assert.match(msg, /SolPortal partner: gamea/);
      assert.match(msg, /t\.me\/SolPortalWalletbot\?start=gamea/);
      assert.match(msg, /Swaps started: 2/);
      assert.match(msg, /Est\. earnings: \$0\.09/);
      for (const leak of ["gameb", "TXA1", "OWNER_", "SUB_"]) assert.ok(!msg.includes(leak), leak);
      assert.equal(await partnerReply(333, NOW), NOT_A_PARTNER_TEXT);
      assert.equal(await partnerReply(undefined, NOW), NOT_A_PARTNER_TEXT);
    } finally {
      delete process.env.XCHAIN_PARTNERS;
    }
  });

  it("partnerMessage formats both months", () => {
    const text = partnerMessage({
      ref: "x1",
      links: partnerLinks("x1"),
      thisMonth: { month: "2026-12", swapsStarted: 3, swapsCompleted: 2, volumeUsd: 1234.5, earningsUsd: 1.2, claimFees: { month: "2026-12", claims: 2, solRaw: "1250000", usdcRaw: "500000", bonkRaw: "0", pumpRaw: "0" } },
      lastMonth: { month: "2026-11", swapsStarted: 0, swapsCompleted: 0, volumeUsd: 0, earningsUsd: 0, claimFees: { month: "2026-11", claims: 0, solRaw: "0", usdcRaw: "0", bonkRaw: "0", pumpRaw: "0" } },
    });
    assert.match(text, /This month \(Dec 2026\)/);
    assert.match(text, /Last month \(Nov 2026\)/);
    assert.match(text, /\$1,234\.50/);
    assert.match(text, /Claim fees earned: 0\.00125 SOL \+ 0\.5 USDC \(2 claim links\)/);
  });

  it("page login helpers read #tgAuthResult and widget query fields, and build the login URL", () => {
    const payload = { id: PARTNER_ID, first_name: "Pat", auth_date: NOW_SEC, hash: "a".repeat(64) };
    const b64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
    assert.deepEqual(loginFromLocation({ search: "", hash: `#tgAuthResult=${b64}` }), payload);
    assert.deepEqual(loginFromLocation({ search: `?id=${PARTNER_ID}&auth_date=${NOW_SEC}&hash=${"b".repeat(64)}`, hash: "" }), { id: String(PARTNER_ID), auth_date: String(NOW_SEC), hash: "b".repeat(64) });
    assert.equal(loginFromLocation({ search: "", hash: "" }), null);
    const url = new URL(telegramLoginUrl("123", ORIGIN));
    assert.equal(url.origin, "https://oauth.telegram.org");
    assert.equal(url.searchParams.get("return_to"), `${ORIGIN}/partner`);
  });
});
