// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { clientIp, getRateStore } from "@/lib/rate-store";
import { readBoundedBody } from "@/lib/vela/bounded-body.server";
import { looksLikePhrase, redactPhrases } from "@/lib/vela/support-kb";

/**
 * Forwards an escalated support question to the owner's inbox.
 * The destination lives only in the SUPPORT_EMAIL server env var; it is never
 * sent to the browser. Delivery uses FormSubmit (free, no API key).
 */
export const SUPPORT_WINDOW_MS = 10 * 60_000;
export const SUPPORT_MAX_PER_WINDOW = 5;
/**
 * The chat caps a question at 2000 characters, contact at 200 and each chat
 * line at 500, and this route keeps at most 2000 + 200 + 80 + 64 + 4000
 * characters. Only the transcript's line count is open-ended in the client,
 * so the cap is deliberately loose: 128 KiB holds well over a hundred
 * ordinary chat rounds, while still refusing a multi-megabyte buffer and
 * phrase scan. An over-cap send gets a plain 413, never a silent cut.
 */
export const SUPPORT_MAX_BODY_BYTES = 128 * 1024;

function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const kept = Array.from(value).filter((ch) => {
    const code = ch.charCodeAt(0);
    return code === 9 || code === 10 || code === 13 || code >= 32;
  });
  return kept.join("").trim().slice(0, max);
}

export async function handleSupport(request: Request): Promise<Response> {
  const to = process.env.SUPPORT_EMAIL?.trim();
  if (!to) return Response.json({ ok: false, error: "Support inbox is not configured yet." }, { status: 503 });

  // Rate limit before the body is read or parsed (audit 2026-12-16: this
  // route buffered and phrase-scanned the whole request first). A refused
  // or malformed attempt now counts toward the window too.
  const ip = clientIp(request);
  const limited = await getRateStore().consume(Date.now(), [
    { key: `support:${ip}`, limit: SUPPORT_MAX_PER_WINDOW, windowMs: SUPPORT_WINDOW_MS, n: 1, algorithm: "sliding" },
  ]);
  if (!limited.ok) return Response.json({ ok: false, error: "Too many messages. Try again in a few minutes." }, { status: 429 });

  const read = await readBoundedBody(request, SUPPORT_MAX_BODY_BYTES);
  if (!read.ok && read.reason === "too-large") {
    return Response.json({ ok: false, error: "That message is too long to send. Shorten it and try again." }, { status: 413 });
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(read.ok ? read.text : "") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body");
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  if (clean(body.website, 100)) return Response.json({ ok: true }); // honeypot

  // Audit M8: every field is scanned for a recovery phrase (any 12+ phrase words in a row, any case or
  // punctuation), not only the question. The question is refused; anything else is redacted, so no
  // phrase is ever forwarded to the inbox. Scanned after control characters are stripped (so they
  // can't split words to slip past) and before the length cut (so a phrase can't straddle it).
  const full = (v: unknown) => clean(v, Number.MAX_SAFE_INTEGER);
  const field = (v: unknown, max: number) => redactPhrases(full(v)).slice(0, max).trim();
  if (looksLikePhrase(full(body.question))) {
    return Response.json({ ok: false, error: "That looks like a recovery phrase. Never share it, not even with support." }, { status: 400 });
  }
  const question = clean(body.question, 2000);
  const contact = field(body.contact, 200);
  const topic = field(body.topic, 80) || "General";
  const wallet = field(body.wallet, 64);
  const transcript = field(body.transcript, 4000);
  if (question.length < 5) return Response.json({ ok: false, error: "Please describe the issue." }, { status: 400 });

  const message = [
    `Question: ${question}`,
    `Topic: ${topic}`,
    `Reply to: ${contact || "not given"}`,
    `Active wallet: ${wallet || "unknown"}`,
    "",
    "Chat so far:",
    transcript || "(none)",
  ].join("\n");

  try {
    const resendKey = process.env.RESEND_API_KEY?.trim();
    if (resendKey) {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.SUPPORT_FROM?.trim() || "SolPortal Support <onboarding@resend.dev>",
          to: [to.toLowerCase()],
          subject: `SolPortal support: ${topic}`,
          text: message,
          ...(contact.includes("@") ? { reply_to: contact } : {}),
        }),
      });
      if (!res.ok) throw new Error(`resend ${res.status}`);
      return Response.json({ ok: true });
    }
    const res = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(to)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Referer: "https://app.solportalwallet.com/" },
      body: JSON.stringify({
        _subject: `SolPortal support: ${topic}`,
        _template: "box",
        _captcha: "false",
        ...(contact.includes("@") ? { _replyto: contact } : {}),
        name: "SolPortal Support Bot",
        message,
      }),
    });
    const out = (await res.json().catch(() => ({}))) as { success?: string | boolean };
    if (!res.ok || String(out.success) === "false") throw new Error("send failed");
    return Response.json({ ok: true });
  } catch (error) {
    console.error("[support] send failed", error instanceof Error ? error.message : error);
    return Response.json({ ok: false, error: "Couldn't reach the support inbox. Try again shortly." }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/support")({
  server: { handlers: { POST: async ({ request }) => handleSupport(request) } },
});
