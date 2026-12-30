// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { MemoryRateStore, setRateStore } from "../rate-store.ts";
import type { XrayReport } from "./xray.ts";
import { CHECKUP_MIN_RESCAN_MS, CHECKUP_TEXT, CHECKUP_TOKEN_CHARS } from "./checkup.ts";
import {
  CHECKUP_KEY_PREFIX,
  MemoryCheckupStore,
  RedisCheckupStore,
  checkupNow,
  cronAuthorized,
  handleCheckupCron,
  handleCheckupToken,
  issueCheckupToken,
  newCheckupToken,
  parseSnapshot,
  runWeeklyCheckup,
  setCheckupStore,
  startCheckup,
  stopCheckup,
  type TgSend,
} from "./checkup.server.ts";
import {
  handleTelegramWebhook,
  webhookSecret,
  WEBHOOK_URL,
} from "../../routes/api/telegram-webhook.ts";
import { signedShareParams } from "./xray-share.server.ts";
import type { XrayShareSummary } from "./xray-share.ts";

const A1 = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const A2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const A3 = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const A4 = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
const T0 = 1_765_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function report(address: string, over: Partial<XrayReport> = {}): XrayReport {
  return {
    address,
    generatedAt: T0,
    kind: "wallet",
    score: {
      score: 100,
      grade: "A+",
      title: "Spotless",
      deductions: { delegates: 0, spam: 0, empty: 0 },
    },
    partial: false,
    safetyUnchecked: { spam: false, issuerControl: false },
    notes: [],
    tokenAccounts: 0,
    delegates: [],
    spam: [],
    empty: [],
    emptyRentSol: 0,
    permanentDelegates: [],
    stats: {
      scannedTxs: 0,
      feeTxs: 0,
      paidTxs: 0,
      feesSol: 0,
      oldestTxAt: null,
      oldestIsFirst: true,
      busiestDay: null,
      mostTraded: null,
    },
    disclaimer: "",
    ...over,
  };
}

const sender = () => {
  const sent: { chatId: number; text: string; url: string | null }[] = [];
  const send: TgSend = async (chatId, text, button) => {
    sent.push({ chatId, text, url: button?.url ?? null });
    return { ok: true, blocked: false };
  };
  return { sent, send };
};

let store: MemoryCheckupStore;
beforeEach(() => {
  store = new MemoryCheckupStore();
  setCheckupStore(store);
  setRateStore(new MemoryRateStore());
});
afterEach(() => {
  setCheckupStore(null);
  setRateStore(null);
});

describe("opt-in tokens", () => {
  it("are random, 22 url-safe chars", () => {
    const a = newCheckupToken();
    assert.match(a, new RegExp(`^[A-Za-z0-9_-]{${CHECKUP_TOKEN_CHARS}}$`));
    assert.notEqual(a, newCheckupToken());
  });

  it("map to the public address only, and work once within 15 minutes", async () => {
    const token = await issueCheckupToken(A1, null, T0, store);
    const saved = store.tokens.get(token)!;
    assert.deepEqual(Object.keys(saved).sort(), ["address", "baseline", "exp"]);
    assert.equal(saved.address, A1);
    assert.equal(saved.exp, T0 + 15 * 60 * 1000);
    assert.equal(await startCheckup(42, token, T0 + 60_000, store), CHECKUP_TEXT.on(A1));
    // single use
    assert.equal(await startCheckup(43, token, T0 + 61_000, store), CHECKUP_TEXT.expired);
  });

  it("expire after 15 minutes", async () => {
    const token = await issueCheckupToken(A1, null, T0, store);
    assert.equal(
      await startCheckup(42, token, T0 + 15 * 60 * 1000 + 1, store),
      CHECKUP_TEXT.expired,
    );
    assert.deepEqual(await store.getWallets(42), []);
  });

  it("rejects malformed tokens without touching the store", async () => {
    assert.equal(await startCheckup(42, "nope", T0, store), CHECKUP_TEXT.expired);
    assert.equal(store.subs.size, 0);
  });
});

describe("subscriptions", () => {
  it("caps a chat at 3 wallets and refuses duplicates", async () => {
    for (const a of [A1, A2, A3])
      assert.equal(
        await startCheckup(42, await issueCheckupToken(a, null, T0, store), T0, store),
        CHECKUP_TEXT.on(a),
      );
    assert.equal(
      await startCheckup(42, await issueCheckupToken(A1, null, T0, store), T0, store),
      CHECKUP_TEXT.already(A1),
    );
    assert.equal(
      await startCheckup(42, await issueCheckupToken(A4, null, T0, store), T0, store),
      CHECKUP_TEXT.full,
    );
    assert.deepEqual(
      (await store.getWallets(42)).map((w) => w.address),
      [A1, A2, A3],
    );
    // another chat has its own 3
    assert.equal(
      await startCheckup(7, await issueCheckupToken(A4, null, T0, store), T0, store),
      CHECKUP_TEXT.on(A4),
    );
  });

  it("/stop deletes the chat's subscription and all its data", async () => {
    await startCheckup(42, await issueCheckupToken(A1, null, T0, store), T0, store);
    await startCheckup(42, await issueCheckupToken(A2, null, T0, store), T0, store);
    assert.equal(await stopCheckup(42, store), CHECKUP_TEXT.stopped);
    assert.equal(store.subs.has(42), false);
    assert.deepEqual(await store.chats(), []);
    assert.equal(await stopCheckup(42, store), CHECKUP_TEXT.notOn);
  });

  it("/checkup shows the saved report without scanning", async () => {
    assert.equal((await checkupNow(42, store))[0]!.text, CHECKUP_TEXT.notOn);
    await startCheckup(42, await issueCheckupToken(A1, null, T0, store), T0, store);
    const [pending] = await checkupNow(42, store);
    assert.match(pending!.text, /No weekly scan yet/);
    assert.equal(pending!.button?.url, `https://app.solportalwallet.com/xray?address=${A1}`);
  });
});

describe("Redis store", () => {
  it("uses chk: keys, a 15-min TTL, GETDEL for single use, and deletes on /stop", async () => {
    const kv = new Map<string, unknown>();
    const sets = new Map<string, Set<string>>();
    const calls: string[] = [];
    const redis = {
      async set(key: string, value: string, opts?: { ex?: number; nx?: boolean }) {
        calls.push(`set ${key} ex=${opts?.ex ?? ""}`);
        if (opts?.nx && kv.has(key)) return null;
        kv.set(key, value);
        return "OK";
      },
      async get(key: string) {
        return kv.get(key) ?? null;
      },
      async getdel(key: string) {
        const v = kv.get(key) ?? null;
        kv.delete(key);
        return v;
      },
      async del(...keys: string[]) {
        for (const k of keys) kv.delete(k);
        return keys.length;
      },
      async sadd(key: string, ...members: string[]) {
        const s = sets.get(key) ?? new Set();
        for (const m of members) s.add(m);
        sets.set(key, s);
        return members.length;
      },
      async srem(key: string, ...members: string[]) {
        for (const m of members) sets.get(key)?.delete(m);
        return members.length;
      },
      async smembers(key: string) {
        return [...(sets.get(key) ?? [])];
      },
    };
    const rs = new RedisCheckupStore(redis as never);
    const token = await issueCheckupToken(A1, null, T0, rs);
    assert.ok(calls[0]!.startsWith(`set ${CHECKUP_KEY_PREFIX}tok:${token} ex=900`));
    assert.equal(await startCheckup(42, token, T0, rs), CHECKUP_TEXT.on(A1));
    assert.equal(kv.has(`${CHECKUP_KEY_PREFIX}tok:${token}`), false);
    assert.deepEqual(await rs.chats(), [42]);
    assert.equal((await rs.getWallets(42))[0]!.address, A1);
    assert.ok([...kv.keys()].every((k) => k.startsWith(CHECKUP_KEY_PREFIX)));
    await stopCheckup(42, rs);
    assert.equal(kv.has(`${CHECKUP_KEY_PREFIX}sub:42`), false);
    assert.deepEqual(await rs.chats(), []);
    assert.equal(await rs.lock(T0), true);
    assert.equal(await rs.lock(T0), false);
  });
});

describe("weekly run", () => {
  it("scans due wallets once, sends a report with an Open X-ray button, and saves the new grade", async () => {
    await store.putWallets(42, [
      {
        address: A1,
        addedAt: 0,
        lastScanAt: 0,
        last: {
          kind: "wallet",
          grade: "A+",
          score: 100,
          delegates: 0,
          spam: 0,
          empty: 0,
          emptyRentSol: 0,
          permanentDelegates: 0,
          safetyUnchecked: { spam: false, issuerControl: false },
          at: 0,
        },
      },
    ]);
    await store.putWallets(7, [{ address: A1, addedAt: 0, lastScanAt: 0, last: null }]);
    const scanned: string[] = [];
    const { sent, send } = sender();
    const changed = report(A1, {
      score: {
        score: 85,
        grade: "B",
        title: "Mostly Safe, Kinda Messy",
        deductions: { delegates: 15, spam: 0, empty: 0 },
      },
      delegates: [
        {
          account: "x",
          mint: "m",
          symbol: null,
          delegate: "d",
          delegatedAmount: 1,
          program: "token",
        },
      ],
    });
    const r = await runWeeklyCheckup({
      store,
      send,
      now: () => T0,
      scan: async (a) => (scanned.push(a), changed),
    });
    assert.deepEqual(scanned, [A1], "same address in two chats is scanned once");
    assert.equal(r.sent, 2);
    assert.match(sent.find((s) => s.chatId === 42)!.text, /Grade A\+ → B/);
    assert.equal(sent[0]!.url, `https://app.solportalwallet.com/xray?address=${A1}`);
    const saved = (await store.getWallets(42))[0]!;
    assert.equal(saved.last?.grade, "B");
    assert.equal(saved.lastScanAt, T0);
  });

  it("skips wallets scanned in the last 6 days and caps scans per run (oldest first)", async () => {
    await store.putWallets(1, [{ address: A1, addedAt: 0, lastScanAt: T0 - DAY, last: null }]);
    await store.putWallets(2, [
      { address: A2, addedAt: 0, lastScanAt: T0 - CHECKUP_MIN_RESCAN_MS - 2 * DAY, last: null },
      { address: A3, addedAt: 0, lastScanAt: T0 - CHECKUP_MIN_RESCAN_MS - 5 * DAY, last: null },
      { address: A4, addedAt: 0, lastScanAt: T0 - CHECKUP_MIN_RESCAN_MS - 1, last: null },
    ]);
    const scanned: string[] = [];
    const { send } = sender();
    const r = await runWeeklyCheckup({
      store,
      send,
      now: () => T0,
      maxScans: 2,
      scan: async (a) => (scanned.push(a), report(a)),
    });
    assert.deepEqual(scanned, [A3, A2]);
    assert.equal(r.skippedRecent, 1);
    assert.equal(r.deferred, 1);
    const w = await store.getWallets(2);
    assert.equal(
      w.find((x) => x.address === A4)!.lastScanAt,
      T0 - CHECKUP_MIN_RESCAN_MS - 1,
      "deferred wallet untouched",
    );
  });

  it("unchanged and clear → one short line", async () => {
    await store.putWallets(42, [
      {
        address: A1,
        addedAt: 0,
        lastScanAt: 0,
        last: {
          kind: "wallet",
          grade: "A+",
          score: 100,
          delegates: 0,
          spam: 0,
          empty: 0,
          emptyRentSol: 0,
          permanentDelegates: 0,
          safetyUnchecked: { spam: false, issuerControl: false },
          at: 0,
        },
      },
    ]);
    const { sent, send } = sender();
    await runWeeklyCheckup({ store, send, now: () => T0, scan: async (a) => report(a) });
    assert.equal(sent[0]!.text, "All clear this week for 7xKX…gAsU. Grade A+.");
  });

  it("removes a chat that blocked the bot, keeps the last good snapshot on an unfinished scan, and holds a lock", async () => {
    await store.putWallets(5, [{ address: A1, addedAt: 0, lastScanAt: 0, last: null }]);
    const blocked: TgSend = async () => ({ ok: false, blocked: true });
    const r = await runWeeklyCheckup({
      store,
      send: blocked,
      now: () => T0,
      scan: async (a) => report(a),
    });
    assert.equal(r.removed, 1);
    assert.equal(store.subs.has(5), false);

    const last = {
      kind: "wallet" as const,
      grade: "A" as const,
      score: 99,
      delegates: 0,
      spam: 0,
      empty: 1,
      emptyRentSol: 0.002,
      at: 0,
    };
    await store.putWallets(6, [{ address: A2, addedAt: 0, lastScanAt: 0, last }]);
    const { send } = sender();
    await runWeeklyCheckup({
      store,
      send,
      now: () => T0,
      scan: async (a) => report(a, { kind: "incomplete", score: null }),
    });
    assert.deepEqual((await store.getWallets(6))[0]!.last, last);

    assert.equal(await store.lock(T0), true);
    const locked = await runWeeklyCheckup({
      store,
      send,
      now: () => T0,
      scan: async (a) => report(a),
    });
    assert.equal(locked.locked, true);
  });
});

describe("cron route", () => {
  const cronReq = (auth?: string) =>
    new Request("https://app.solportalwallet.com/api/cron/checkup", {
      headers: auth ? { authorization: auth } : {},
    });
  const env = { CRON_SECRET: "test-cron-secret", TELEGRAM_BOT_TOKEN: "123:TEST" };

  it("rejects a missing or wrong secret, and refuses to run when CRON_SECRET isn't set", async () => {
    const { send } = sender();
    assert.equal((await handleCheckupCron(cronReq(), { env, send, store })).status, 401);
    assert.equal(
      (await handleCheckupCron(cronReq("Bearer wrong"), { env, send, store })).status,
      401,
    );
    assert.equal(
      (await handleCheckupCron(cronReq("test-cron-secret"), { env, send, store })).status,
      401,
    );
    assert.equal(
      (
        await handleCheckupCron(cronReq("Bearer test-cron-secret"), {
          env: { TELEGRAM_BOT_TOKEN: "x" },
          send,
          store,
        })
      ).status,
      503,
    );
    assert.equal(cronAuthorized(cronReq("Bearer "), { CRON_SECRET: "" }), "unconfigured");
  });

  it("runs with the right secret and never echoes it", async () => {
    const { send } = sender();
    const res = await handleCheckupCron(cronReq("Bearer test-cron-secret"), {
      env,
      send,
      store,
      scan: async (a) => report(a),
    });
    assert.equal(res.status, 200);
    const text = JSON.stringify(await res.json());
    assert.ok(!text.includes("test-cron-secret") && !text.includes("123:TEST"));
  });
});

describe("POST /api/checkup/token", () => {
  const tokenReq = (
    body: unknown,
    headers: Record<string, string> = { "sec-fetch-site": "same-origin" },
  ) =>
    new Request("https://app.solportalwallet.com/api/checkup/token", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it("returns a t.me start link for app pages only", async () => {
    const res = await handleCheckupToken(tokenReq({ address: A1 }), T0);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { url: string };
    assert.match(
      body.url,
      new RegExp(
        `^https://t\\.me/SolPortalWalletbot\\?start=chk_[A-Za-z0-9_-]{${CHECKUP_TOKEN_CHARS}}$`,
      ),
    );
    assert.equal(
      (
        await handleCheckupToken(
          tokenReq(
            { address: A1 },
            { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
          ),
          T0,
        )
      ).status,
      403,
    );
    assert.equal((await handleCheckupToken(tokenReq({ address: "nope" }), T0)).status, 400);
  });

  it("rate-limits per IP", async () => {
    let last = 200;
    for (let i = 0; i < 11; i++)
      last = (
        await handleCheckupToken(
          tokenReq(
            { address: A1 },
            { "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" },
          ),
          T0,
        )
      ).status;
    assert.equal(last, 429);
  });
});

describe("Telegram /start chk_, /checkup, /stop", () => {
  const TOKEN = "123456:TEST-token";
  let nextUpdateId = 1;
  const update = (text: string) => ({
    update_id: nextUpdateId++,
    message: { message_id: 1, chat: { id: 42, type: "private" }, text },
  });
  const req = (body: unknown) =>
    new Request(WEBHOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": webhookSecret(TOKEN),
      },
      body: JSON.stringify(body),
    });
  const recorder = () => {
    const calls: { url: string; body: any }[] = [];
    const f = (async (u: string, init: RequestInit) => {
      calls.push({ url: String(u), body: JSON.parse(String(init.body)) });
      return new Response('{"ok":true}');
    }) as unknown as typeof fetch;
    return { calls, f };
  };

  it("subscribes, reports, and deletes through the bot", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const token = await issueCheckupToken(A1, null, Date.now(), store);
    let rec = recorder();
    await handleTelegramWebhook(req(update(`/start chk_${token}`)), { fetch: rec.f });
    assert.equal(rec.calls.length, 1);
    assert.equal(
      rec.calls[0]!.body.text,
      "Weekly Checkup on for 7xKX…gAsU. Send /stop to turn it off.",
    );
    assert.equal(
      rec.calls[0]!.body.reply_markup,
      undefined,
      "no Mini App button on the checkup reply",
    );
    assert.equal((await store.getWallets(42))[0]!.address, A1);

    rec = recorder();
    await handleTelegramWebhook(req(update("/checkup")), { fetch: rec.f });
    assert.match(rec.calls[0]!.body.text, /Latest checkup · 7xKX…gAsU/);
    assert.equal(rec.calls[0]!.body.reply_markup.inline_keyboard[0][0].text, "Open X-ray");

    rec = recorder();
    await handleTelegramWebhook(req(update("/stop")), { fetch: rec.f });
    assert.equal(rec.calls[0]!.body.text, CHECKUP_TEXT.stopped);
    assert.equal(store.subs.size, 0);
  });

  it("an expired or bad chk_ link gets a clear reply, and partner /start still works", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    let rec = recorder();
    await handleTelegramWebhook(req(update("/start chk_bogus")), { fetch: rec.f });
    assert.equal(rec.calls[0]!.body.text, CHECKUP_TEXT.expired);
    rec = recorder();
    await handleTelegramWebhook(req(update("/start Partner_01")), { fetch: rec.f });
    assert.equal(
      rec.calls[0]!.body.reply_markup.inline_keyboard[0][0].web_app.url,
      "https://app.solportalwallet.com/?ref=partner_01",
    );
  });

  it("setup registers /checkup and /stop in the command list", async () => {
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    const rec = recorder();
    await handleTelegramWebhook(
      // Audit M7: setup needs the admin header (test-only secret via deps.env).
      new Request(`${WEBHOOK_URL}?setup=1`, { method: "POST", body: "{}", headers: { authorization: "Bearer test-cron-secret" } }),
      { fetch: rec.f, now: 99, env: { CRON_SECRET: "test-cron-secret" } },
    );
    const cmds = rec.calls
      .find((c) => c.url.endsWith("/setMyCommands"))!
      .body.commands.map((c: { command: string }) => c.command);
    assert.ok(cmds.includes("checkup") && cmds.includes("stop") && cmds.includes("start"));
  });
});

describe("stored snapshot honesty", () => {
  const raw = { kind: "wallet", grade: "A+", score: 100, delegates: 0, spam: 0, empty: 0, emptyRentSol: 0, at: 0 };

  it("parseSnapshot keeps only well-formed issuer / unchecked facts", () => {
    const good = parseSnapshot({ ...raw, grade: "A", permanentDelegates: 2, safetyUnchecked: { spam: true, issuerControl: false } })!;
    assert.equal(good.permanentDelegates, 2);
    assert.deepEqual(good.safetyUnchecked, { spam: true, issuerControl: false });
    for (const bad of [
      raw, // saved before the fields existed
      { ...raw, permanentDelegates: -1, safetyUnchecked: { spam: false, issuerControl: false } },
      { ...raw, permanentDelegates: 0.5, safetyUnchecked: { spam: "no", issuerControl: false } },
      { ...raw, permanentDelegates: "0", safetyUnchecked: { spam: false } },
    ]) {
      const parsed = parseSnapshot(bad)!;
      assert.ok(parsed.permanentDelegates === undefined || parsed.safetyUnchecked === undefined, JSON.stringify(bad));
    }
    assert.equal(parseSnapshot(raw)!.permanentDelegates, undefined);
    assert.equal(parseSnapshot(raw)!.safetyUnchecked, undefined);
    // Malformed counts/score/rent drop the snapshot instead of reading as a clean zero.
    for (const bad of [
      { ...raw, delegates: -1 },
      { ...raw, spam: 0.5 },
      { ...raw, empty: "0" },
      { ...raw, delegates: undefined },
      { ...raw, score: 101 },
      { ...raw, score: Number.NaN },
      { ...raw, emptyRentSol: -1 },
    ]) assert.equal(parseSnapshot(bad), null, JSON.stringify(bad));
  });

  it("/checkup never shows an old saved snapshot as an all-clear", async () => {
    await store.putWallets(42, [{ address: A1, addedAt: 0, lastScanAt: 0, last: parseSnapshot(raw) }]);
    const [out] = await checkupNow(42, store);
    assert.match(out!.text, /Grade A \(Partly Checked\)/);
    assert.match(out!.text, /couldn't be fully verified, so this is not an all-clear\./);
    assert.match(out!.text, /Scan date not recorded\./);
    assert.doesNotMatch(out!.text, /All clear|checks are clear|Clean Machine|Spotless|A\+|1970/);
  });

  it("a weekly scan with issuer control is sent and saved as a finding, not clean", async () => {
    await store.putWallets(42, [{ address: A1, addedAt: 0, lastScanAt: 0, last: null }]);
    const { sent, send } = sender();
    const issuer = report(A1, {
      score: { score: 100, grade: "A", title: "Issuer Control Found", deductions: { delegates: 0, spam: 0, empty: 0 } },
      safetyUnchecked: { spam: false, issuerControl: false },
      permanentDelegates: [{ account: "a", mint: "m", symbol: null, delegate: "d" }],
    });
    await runWeeklyCheckup({ store, send, now: () => T0, scan: async () => issuer });
    assert.match(sent[0]!.text, /Grade A \(Issuer Control Found\)[\s\S]*Issuer control found/);
    assert.doesNotMatch(sent[0]!.text, /All clear|Clean Machine|Spotless/);
    assert.equal((await store.getWallets(42))[0]!.last?.permanentDelegates, 1);
  });
});

describe("opt-in baseline dates", () => {
  const savedSecret = process.env.XRAY_SHARE_SECRET;
  beforeEach(() => {
    process.env.XRAY_SHARE_SECRET = "checkup-baseline-test-secret";
  });
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.XRAY_SHARE_SECRET;
    else process.env.XRAY_SHARE_SECRET = savedSecret;
  });

  const summary = (generatedAt: number, over: Partial<XrayShareSummary> = {}): XrayShareSummary => ({
    address: A1,
    grade: "A+",
    score: 100,
    delegates: 0,
    spam: 0,
    empty: 0,
    rentLamports: 0,
    permanentDelegates: 0,
    partial: false,
    generatedAt,
    ...over,
  });
  const subscribe = async (chatId: number, share: XrayShareSummary, now = T0) =>
    startCheckup(chatId, await issueCheckupToken(A1, signedShareParams(share), now, store), now, store);
  const runAt = async (now: number) => {
    const scanned: string[] = [];
    const { sent, send } = sender();
    const result = await runWeeklyCheckup({
      store,
      send,
      now: () => now,
      scan: async (a) => (scanned.push(a), report(a)),
    });
    return { scanned, sent, result };
  };

  it("a fresh signed scan is the baseline, dated by the scan, and counts as this week's", async () => {
    const scannedAt = T0 - 2 * DAY;
    const token = await issueCheckupToken(A1, signedShareParams(summary(scannedAt)), T0, store);
    assert.equal(store.tokens.get(token)!.baseline?.at, scannedAt, "not re-dated to the opt-in");
    assert.equal(await startCheckup(42, token, T0 + 60_000, store), CHECKUP_TEXT.on(A1));
    const [wallet] = await store.getWallets(42);
    assert.equal(wallet!.last?.at, scannedAt);
    assert.equal(wallet!.lastScanAt, scannedAt);
    // Inside 6 days of the signed scan the weekly run skips it; at 6 days from the scan
    // (not 6 days from the opt-in) it is due again.
    const recent = await runAt(T0);
    assert.deepEqual(recent.scanned, []);
    assert.equal(recent.result.skippedRecent, 1);
    const due = await runAt(scannedAt + CHECKUP_MIN_RESCAN_MS);
    assert.deepEqual(due.scanned, [A1]);
  });

  it("an old signed scan keeps its real date and is rescanned by the next weekly run", async () => {
    const scannedAt = T0 - 30 * DAY;
    assert.equal(await subscribe(42, summary(scannedAt)), CHECKUP_TEXT.on(A1));
    const [wallet] = await store.getWallets(42);
    assert.equal(wallet!.last?.at, scannedAt);
    assert.equal(wallet!.lastScanAt, scannedAt);
    const [out] = await checkupNow(42, store);
    assert.ok(out!.text.includes(`Scanned ${new Date(scannedAt).toISOString().slice(0, 10)}.`), out!.text);
    assert.ok(!out!.text.includes(new Date(T0).toISOString().slice(0, 10)), out!.text);
    const { scanned, result } = await runAt(T0);
    assert.deepEqual(scanned, [A1], "stale baseline is due, not skipped for 6 days");
    assert.equal(result.skippedRecent, 0);
    assert.equal((await store.getWallets(42))[0]!.lastScanAt, T0);
  });

  it("a legacy undated link becomes no baseline, never a fresh one", async () => {
    const legacy = summary(0, { partial: true, legacy: true });
    const token = await issueCheckupToken(A1, signedShareParams(legacy), T0, store);
    assert.equal(store.tokens.get(token)!.baseline, null);
    assert.equal(await startCheckup(42, token, T0, store), CHECKUP_TEXT.on(A1));
    const [wallet] = await store.getWallets(42);
    assert.equal(wallet!.last, null);
    assert.equal(wallet!.lastScanAt, 0);
    assert.match((await checkupNow(42, store))[0]!.text, /No weekly scan yet/);
    assert.deepEqual((await runAt(T0)).scanned, [A1]);
  });

  it("an implausibly future signed time is rejected; small clock skew keeps the signed time", async () => {
    const token = await issueCheckupToken(A1, signedShareParams(summary(T0 + 365 * DAY)), T0, store);
    assert.equal(store.tokens.get(token)!.baseline, null, "a future scan cannot defer rescans");
    assert.equal(await startCheckup(42, token, T0, store), CHECKUP_TEXT.on(A1));
    assert.equal((await store.getWallets(42))[0]!.lastScanAt, 0);
    assert.deepEqual((await runAt(T0)).scanned, [A1]);

    const skewed = T0 + 60_000;
    const fresh = await issueCheckupToken(A1, signedShareParams(summary(skewed)), T0, store);
    assert.equal(store.tokens.get(fresh)!.baseline?.at, skewed, "signed time kept, not clamped");
  });

  it("undated or future stored state is dropped or due, never skipped as recent", async () => {
    const snapshot = {
      kind: "wallet" as const,
      grade: "A+" as const,
      score: 100,
      delegates: 0,
      spam: 0,
      empty: 0,
      emptyRentSol: 0,
      permanentDelegates: 0,
      safetyUnchecked: { spam: false, issuerControl: false },
      at: 0,
    };
    // A token whose stored baseline lost its date (or predates dating) must not start fresh.
    await store.putToken("a".repeat(CHECKUP_TOKEN_CHARS), {
      address: A1,
      baseline: snapshot,
      exp: T0 + 60_000,
    });
    assert.equal(await startCheckup(42, "a".repeat(CHECKUP_TOKEN_CHARS), T0, store), CHECKUP_TEXT.on(A1));
    assert.deepEqual(
      (await store.getWallets(42)).map((w) => [w.lastScanAt, w.last]),
      [[0, null]],
    );
    // Corrupted far-future lastScanAt is due now instead of skipped indefinitely.
    await store.putWallets(7, [{ address: A2, addedAt: 0, lastScanAt: T0 + 365 * DAY, last: null }]);
    const { scanned, result } = await runAt(T0);
    assert.deepEqual([...scanned].sort(), [A1, A2].sort());
    assert.equal(result.skippedRecent, 0);
    assert.equal(parseSnapshot({ ...snapshot, at: -5 })!.at, 0);
    assert.equal(parseSnapshot({ ...snapshot, at: "today" })!.at, 0);
  });
});
