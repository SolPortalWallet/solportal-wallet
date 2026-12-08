// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { guardPaidRoute, INCINERATOR_MAX_BODY_BYTES, INCINERATOR_MAX_TOKENS } from "@/lib/api-guard.server";
import { isSolanaAddress } from "@/lib/vela/address";
import { type IncineratorInput } from "@/lib/vela/incinerator";
import { parseIncineratorTokenQuery } from "@/lib/vela/incinerator-parse";
import { loadIncineratorForAddress, loadIncineratorForHoldings } from "@/lib/vela/incinerator.server";

function readHoldings(url: URL, body: unknown): unknown[] {
  const fromQuery = parseIncineratorTokenQuery(url.searchParams.get("tokens"));
  if (fromQuery.length) return fromQuery;
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray((body as { tokens?: unknown }).tokens)) {
    return (body as { tokens: unknown[] }).tokens;
  }
  return [];
}

const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const optStr = (v: unknown, max: number) => v === undefined || v === null || (typeof v === "string" && v.length <= max);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Shape check for one holding (audit M3): bounded strings, finite numbers, nothing else trusted. */
function isHolding(v: unknown): v is IncineratorInput {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    str(o.mint, 64) &&
    finite(o.amount) &&
    o.amount >= 0 &&
    finite(o.decimals) &&
    Number.isInteger(o.decimals) &&
    o.decimals >= 0 &&
    o.decimals <= 18 &&
    optStr(o.symbol, 32) &&
    optStr(o.name, 64) &&
    optStr(o.image, 2048) &&
    (o.priceUsd === undefined || o.priceUsd === null || finite(o.priceUsd))
  );
}

async function handle(request: Request): Promise<Response> {
  const refused = await guardPaidRoute(request, "incinerator");
  if (refused) return refused;
  const url = new URL(request.url);
  const address = url.searchParams.get("address")?.trim() ?? "";
  let body: unknown = null;
  if (request.method === "POST") {
    if (Number(request.headers.get("content-length") ?? "0") > INCINERATOR_MAX_BODY_BYTES) {
      return Response.json({ error: "Too many tokens in one request." }, { status: 413 });
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > INCINERATOR_MAX_BODY_BYTES) {
      return Response.json({ error: "Too many tokens in one request." }, { status: 413 });
    }
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }
  try {
    if (address) {
      if (!isSolanaAddress(address)) {
        return Response.json({ error: "invalid Solana address" }, { status: 400 });
      }
      const plan = await loadIncineratorForAddress(address);
      return Response.json(plan);
    }
    const raw = readHoldings(url, body);
    if (!raw.length) {
      return Response.json({ error: "address or tokens is required" }, { status: 400 });
    }
    if (raw.length > INCINERATOR_MAX_TOKENS) {
      return Response.json({ error: `At most ${INCINERATOR_MAX_TOKENS} tokens per request.` }, { status: 413 });
    }
    if (!raw.every(isHolding)) {
      return Response.json({ error: "Invalid token list." }, { status: 400 });
    }
    const tokens = raw;
    const plan = await loadIncineratorForHoldings(tokens);
    return Response.json(plan);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "HELIUS_UNAVAILABLE") {
      return Response.json(
        { error: "Live wallet data is unavailable right now. Try again later." },
        { status: 503 },
      );
    }
    return Response.json({ error: "Failed to build an incinerator plan. Try again in a moment." }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/incinerator")({
  server: {
    handlers: {
      GET: async ({ request }) => handle(request),
      POST: async ({ request }) => handle(request),
    },
  },
});
