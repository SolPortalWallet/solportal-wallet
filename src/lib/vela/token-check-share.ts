// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * "Post on X" for Token Check, following the Wallet X-ray pattern: an X intent the user
 * reviews and posts themselves. Pure and testable; no auto-post, no wallet data.
 */
import { creditedPools, pctText, totalLiquidity, usdShort, type TokenCheckResponse } from "@/lib/vela/token-check";

/** Always the public app link (never a preview host), opening this exact token's report. */
export function tokenCheckUrl(address: string): string {
  return `https://app.solportalwallet.com/token-check?address=${encodeURIComponent(address)}`;
}

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`);

/**
 * Concise summary for X. The deep link travels as the intent's separate url param (X counts
 * any link as 23 characters), so the text itself is kept to 250 to stay inside 280.
 */
export function tokenCheckXText(result: TokenCheckResponse): string {
  const d = result.data;
  const name = clip((d.symbol ?? d.name ?? "This Solana token").trim() || "This Solana token", 40);
  const liq = totalLiquidity(creditedPools(d.pools));
  const numbers = [
    `Credited liquidity ${liq === null ? "unknown" : usdShort(liq)}`,
    `Top 10 holders ${d.top10Pct === null ? "unknown" : pctText(d.top10Pct)}`,
  ].join(" · ");
  const warning = result.verdict.reasons.find((r) => r.severity === "danger" || r.severity === "warn");
  const key = warning ?? result.verdict.reasons[0];
  const lines = [
    `${name} on SolPortal Token Check: ${result.verdict.label}`,
    numbers,
    ...(key ? [`${warning ? "Biggest warning" : "Key check"}: ${clip(key.title, 90)}`] : []),
    `${(result.attributions?.length ? result.attributions : [result.attribution]).map((a) => a.text).join(" · ")}. Not financial advice.`,
    "Check it 👇",
  ];
  let text = lines.join("\n");
  if (text.length > 250 && key) {
    // Shrink only the reason line; the verdict, numbers and attribution always survive.
    const over = text.length - 250;
    lines[2] = clip(lines[2], Math.max(12, lines[2].length - over));
    text = lines.join("\n");
  }
  return clip(text, 250);
}

export function tokenCheckXIntentUrl(result: TokenCheckResponse): string {
  const intent = new URL("https://x.com/intent/post");
  intent.searchParams.set("text", tokenCheckXText(result));
  intent.searchParams.set("url", tokenCheckUrl(result.address));
  return intent.toString();
}
