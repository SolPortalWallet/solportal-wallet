// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { getRateStore, type RateStore } from "@/lib/rate-store";
import { looksLikePhrase, redactPhrases } from "@/lib/vela/support-kb";
import { cronAuthorized } from "@/lib/vela/checkup.server";
import { validateTonAddress } from "@/lib/vela/xchain";

/**
 * Separate SolPortal support bot. Disabled until Joe sets, in Vercel only:
 * TELEGRAM_SUPPORT_BOT_TOKEN and TELEGRAM_SUPPORT_OWNER_ID.
 * Optional: TELEGRAM_SUPPORT_GROUP_ID (the one group it may answer in) and
 * TELEGRAM_SUPPORT_BOT_USERNAME (for @mention gating). No token is logged,
 * returned or stored here. Canned answers only; unknown questions and likely
 * scams are alerted to the owner. No message archive or user tracking: only
 * short-lived rate/dedupe counters and the alert itself.
 */
export const SUPPORT_WEBHOOK_URL = "https://app.solportalwallet.com/api/telegram-support-webhook";

export function supportWebhookSecret(token: string): string {
  return createHmac("sha256", token).update("solportal-telegram-support-v1").digest("hex");
}
function sameSecret(given: string | null, expected: string): boolean {
  if (!given) return false;
  return timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());
}
function intEnv(v: string | undefined, positive = false): number | null {
  if (!v || !/^-?\d+$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isSafeInteger(n) && n !== 0 && (!positive || n > 0) ? n : null;
}

export const SUPPORT_ANSWERS = {
  hello: "Hi, I'm the SolPortal support bot — a bot, not a person. Ask about the wallet, beta caps, fees, tools or listing a coin. SolPortal will never DM you first or ask for your recovery phrase or private key.",
  what: "SolPortal is a Solana-first wallet with cleanup and free read-only tools. Inside Telegram only, it is GRAM/TON-first, with Solana built in. Open beta, not independently audited. Start small: https://t.me/SolPortalWalletbot",
  audit: "SolPortal is in open beta and is not independently audited. Beta caps stay on until an independent review. Start small and never share your recovery phrase or private key.",
  caps: "Beta caps: in Telegram, 75 GRAM send/TON Connect, 50 USDT, 25 GRAM Market buys, and sells up to 25 GRAM estimated receive plus a fixed per-coin cap. On Solana, 1 SOL sends, 2 SOL swaps, 1 SOL cross-chain, 0.5 SOL staking and 0.5 SOL dApp approvals.",
  fees: "Fees are shown before you confirm. Regular Solana SOL/USDC/USDT swaps are typically 0.85%. The Incinerator keeps 2% of reclaimed SOL. Telegram trade fees depend on the route and are shown in the quote.",
  tools: "Free read-only tools: Wallet X-ray https://app.solportalwallet.com/xray and Token Check https://app.solportalwallet.com/token-check . The Incinerator can close junk token accounts and return locked SOL; review the list first.",
  listing: "Coin listing is free only after exact official contract and real pool checks, any needed build, and a tiny test buy by Joe before any announcement. No buyers, volume or price are promised, and a coin can be removed if liquidity dies. Send the exact official contract here and Joe can check it.",
  safety: "Never share your recovery phrase or private key with anyone. SolPortal support will never ask for them or DM you first. Only use https://t.me/SolPortalWalletbot and app.solportalwallet.com.",
  advice: "I'm a bot and can't give financial advice or price predictions. SolPortal is open beta, not independently audited, and no profit is promised. Check the exact contract and start small.",
} as const;

export function cannedAnswer(text: string): string | null {
  const t = text.trim().toLowerCase();
  const cmd = t.split(/\s+/)[0]?.split("@")[0];
  if (cmd === "/start" || cmd === "/help") return SUPPORT_ANSWERS.hello;
  if (/\b(should i (buy|sell)|price prediction|will .* (moon|pump|go up)|guaranteed profit|financial advice)\b/.test(t)) return SUPPORT_ANSWERS.advice;
  if (/\b(audit|audited|safe|security review)\b/.test(t)) return SUPPORT_ANSWERS.audit;
  if (/\b(cap|caps|limit|limits|maximum|max)\b/.test(t)) return SUPPORT_ANSWERS.caps;
  if (/\b(fee|fees|cost|charge)\b/.test(t)) return SUPPORT_ANSWERS.fees;
  if (/\b(list|listing|add my coin|partner|partnership)\b/.test(t)) return SUPPORT_ANSWERS.listing;
  if (/\b(x-?ray|token check|jetton check|incinerator|tools?)\b/.test(t)) return SUPPORT_ANSWERS.tools;
  if (/\b(recovery phrase|seed phrase|private key|scam|impersonator)\b/.test(t)) return SUPPORT_ANSWERS.safety;
  if (/\b(what is solportal|open (the )?wallet|wallet link|how do i start)\b/.test(t)) return SUPPORT_ANSWERS.what;
  return null;
}

/**
 * Key-shaped secrets, labelled or not. Fail closed: a 32-byte key in hex,
 * base58 or base64 cannot be told from some public values, so long runs in a
 * secret alphabet are refused rather than forwarded. Whitespace is not a
 * secret boundary: every shape is scanned as a substring, so punctuation
 * (key:<hex>, JSON, a URL host or path, brackets) cannot hide one, and hex
 * grouped with any punctuation separator still counts as one key. The one
 * exception is a 48-character TON address that passes the real tag,
 * workchain and CRC16 check, which listing questions need.
 */
export function looksLikeSecret(text: string): boolean {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  if (/(?<![0-9])\d{6,}:[A-Za-z0-9_-]{30,}/.test(text)) return true; // bot-token shape
  if (/\[\s*\d{1,3}(?:\s*[,;]\s*\d{1,3}){31,}\s*\]/.test(text)) return true; // raw key byte array
  // Drop only CRC-valid TON addresses, bounded outside their own alphabet so
  // an address glued inside a longer secret cannot carve a hole in it.
  const scanned = text.replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{48}(?![A-Za-z0-9_-])/g,
    (c) => (validateTonAddress(c).ok ? " " : c));
  // Hex, whole or grouped with any punctuation/space separator.
  for (const run of scanned.match(/[0-9a-fA-F]+(?:[^A-Za-z0-9]+[0-9a-fA-F]+)*/g) ?? [])
    if (run.replace(/[^0-9a-fA-F]/g, "").length >= 64) return true;
  // Base58/base64url/WIF runs and standard-base64 runs, wherever they sit.
  if (/[A-Za-z0-9_-]{43,}/.test(scanned)) return true;
  if (/[A-Za-z0-9+/]{43,}={0,2}/.test(scanned)) return true;
  // A labelled value, however it is punctuated: password=…, {"privateKey":"…"}.
  const label = "(?:private|secret|signing|api|access|auth|session)[\\s_-]?(?:key|token|secret)|password|passwd|keypair|mnemonic|seed|key";
  if (new RegExp(`\\b(?:${label})["']?\\s*[:=]\\s*["']?[^\\s"',}]{6,}`, "i").test(scanned)) return true;
  if (new RegExp(`\\b(?:${label})\\b`, "i").test(scanned))
    for (const c of scanned.match(/[A-Za-z0-9+/_-]+/g) ?? [])
      if (c.length >= 6 && /\d/.test(c)) return true;
  return false;
}

export function likelyScam(text: string): boolean {
  const t = text.toLowerCase();
  return /\b(send|share|enter|type|give).{0,40}\b(seed|recovery phrase|private key|mnemonic)\b/.test(t)
    || /\b(i am|i'm|official) (an? )?(admin|support)\b.{0,80}\b(dm|message me|connect|claim|validate)\b/.test(t)
    || /\b(connect|validate|sync|claim).{0,30}\b(wallet|airdrop|reward)\b.{0,80}https?:\/\//.test(t)
    || /https?:\/\/\S+.{0,80}\b(connect|validate|sync) (your )?wallet\b/.test(t);
}

type Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string>; rateStore?: RateStore };
async function tg(token: string, method: string, body: unknown, f: typeof fetch): Promise<boolean> {
  try {
    const r = await f(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5_000),
    });
    if (!r.ok) return false;
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean };
    return j.ok === true;
  } catch { return false; }
}

export async function handleTelegramSupportWebhook(request: Request, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const token = env.TELEGRAM_SUPPORT_BOT_TOKEN?.trim();
  const ownerId = intEnv(env.TELEGRAM_SUPPORT_OWNER_ID, true);
  if (!token || ownerId === null) return Response.json({ ok: false, error: "support bot not configured" }, { status: 503 });
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now();
  const store = deps.rateStore ?? getRateStore();
  const url = new URL(request.url);

  if (url.searchParams.get("setup") === "1") {
    const auth = cronAuthorized(request, env);
    if (auth === "unconfigured") return Response.json({ ok: false, error: "setup not configured" }, { status: 503 });
    if (!auth) return Response.json({ ok: false }, { status: 401 });
    if (!(await store.consume(now, [{ key: "tgsupport:setup", limit: 3, windowMs: 600_000 }])).ok)
      return Response.json({ ok: false, error: "slow down" }, { status: 429 });
    const ok = await tg(token, "setWebhook", {
      url: SUPPORT_WEBHOOK_URL, secret_token: supportWebhookSecret(token),
      allowed_updates: ["message"], drop_pending_updates: true,
    }, f);
    if (ok) await tg(token, "setMyCommands", { commands: [
      { command: "start", description: "SolPortal support bot" },
      { command: "help", description: "What this bot can answer" },
    ] }, f);
    return Response.json({ ok }, { status: ok ? 200 : 502 });
  }

  if (!sameSecret(request.headers.get("x-telegram-bot-api-secret-token"), supportWebhookSecret(token)))
    return Response.json({ ok: false }, { status: 401 });
  const raw = await request.text();
  if (raw.length > 65_536) return Response.json({ ok: true });
  let update: any;
  try { update = JSON.parse(raw); } catch { return Response.json({ ok: true }); }
  const msg = update?.message;
  const chatId = msg?.chat?.id, userId = msg?.from?.id, text = msg?.text;
  if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(userId) || typeof text !== "string" || !text.trim() || msg.from?.is_bot)
    return Response.json({ ok: true });
  const groupId = intEnv(env.TELEGRAM_SUPPORT_GROUP_ID);
  const isPrivate = msg.chat.type === "private";
  const isGroup = (msg.chat.type === "group" || msg.chat.type === "supergroup") && groupId !== null && chatId === groupId;
  if (!isPrivate && !isGroup) return Response.json({ ok: true });

  const updateId = Number.isSafeInteger(update.update_id) ? update.update_id : null;
  const ops = [
    { key: `tgsupport:user:${userId}`, limit: 10, windowMs: 60_000 },
    { key: `tgsupport:chat:${chatId}`, limit: 20, windowMs: 60_000 },
    ...(updateId === null ? [] : [{ key: `tgsupport:update:${updateId}`, limit: 1, windowMs: 86_400_000 }]),
  ];
  if (!(await store.consume(now, ops)).ok) return Response.json({ ok: true });

  const username = env.TELEGRAM_SUPPORT_BOT_USERNAME?.trim().replace(/^@/, "");
  const validName = username && /^[A-Za-z0-9_]{5,32}$/.test(username) ? username.toLowerCase() : null;
  const addressed = isPrivate
    || /^\/[A-Za-z]+(@[A-Za-z0-9_]+)?\b/.test(text.trim()) && (!text.includes("@") || (validName !== null && text.toLowerCase().includes(`@${validName}`)))
    || (validName !== null && text.toLowerCase().includes(`@${validName}`))
    || (validName !== null && msg.reply_to_message?.from?.is_bot === true && String(msg.reply_to_message.from.username ?? "").toLowerCase() === validName);

  const send = (id: number, out: string) => tg(token, "sendMessage", { chat_id: id, text: out, disable_web_page_preview: true }, f);
  if (looksLikePhrase(text) || looksLikeSecret(text)) {
    if (addressed || isGroup) await send(chatId, "Stop — that looks like a recovery phrase or private key. Never share it. I have not stored or forwarded it. If it was real, move funds to a new wallet you control.");
    return Response.json({ ok: true });
  }
  const scam = likelyScam(text);
  if (!addressed && !scam) return Response.json({ ok: true });

  const alert = async (kind: string) => {
    if (userId === ownerId && isPrivate) return true;
    // Global cap so many accounts cannot flood Joe's alerts.
    if (!(await store.consume(now, [{ key: "tgsupport:alerts", limit: 30, windowMs: 3_600_000 }])).ok) return false;
    const who = typeof msg.from.username === "string" && /^[A-Za-z0-9_]{1,32}$/.test(msg.from.username) ? `@${msg.from.username}` : `user ${userId}`;
    return send(ownerId, `SolPortal support ${kind}\n${isGroup ? "Group" : "Private"} chat ${chatId}, ${who}\n${redactPhrases(text).slice(0, 700)}`);
  };
  if (scam) {
    await alert("scam flag (not banned)");
    await send(chatId, SUPPORT_ANSWERS.safety);
    return Response.json({ ok: true });
  }
  const answer = cannedAnswer(text);
  if (answer) {
    // Listing interest is a real lead, so Joe gets it too; other canned topics stay quiet.
    if (answer === SUPPORT_ANSWERS.listing) await alert("listing question");
    await send(chatId, answer);
  } else {
    const flagged = await alert("unknown question");
    await send(chatId, flagged
      ? "I'm a bot and don't have a checked answer for that. I've flagged it for Joe."
      : "I'm a bot and don't have a checked answer for that, and I couldn't flag it just now. Please try again shortly.");
  }
  return Response.json({ ok: true });
}

export const Route = createFileRoute("/api/telegram-support-webhook")({
  server: { handlers: { POST: async ({ request }) => handleTelegramSupportWebhook(request) } },
});
