// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Fresh STON.fi v1 pool read — UNWIRED (no route imports this; the pin
 * table is empty). One Toncenter get_pool_data plus pool/router account
 * code hashes, sequential, zero retries: a 429 is a hard stop. Exact
 * 10-entry PoolV1 stack or nothing; fees come from the live getter,
 * never docs. Wiring needs rate limits and an upstream budget cost in
 * the same reviewed PR as the first pin.
 */
import { codeHashOf, stackInt } from "@/lib/vela/gram-staking.server";
import { STONFI_V1_ROUTER, type StonfiV1Pin, type StonfiV1PoolData } from "@/lib/vela/stonfi-v1";

export type StonfiV1Deps = { fetch?: typeof fetch; now?: number; env?: NodeJS.Dict<string> };
class RateLimited extends Error {}
type StackEntry = { type?: unknown; value?: unknown };
type Ton = typeof import("@ton/core");

async function toncenter(deps: StonfiV1Deps, path: string, body?: unknown, version = "v2") {
  const f = deps.fetch ?? fetch;
  const key = (deps.env ?? process.env).TONCENTER_API_KEY?.trim();
  let res: Response;
  try {
    res = await f(`https://toncenter.com/api/${version}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(key ? { "X-API-Key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch { return null; }
  if (res.status === 429) throw new RateLimited("toncenter 429");
  return { status: res.status, json: await res.json().catch(() => null) };
}

function cellAddress(ton: Ton, e: StackEntry | undefined): string | null {
  if (!e || (e.type !== "cell" && e.type !== "slice") || typeof e.value !== "string" || e.value.length > 4096) return null;
  try {
    const s = ton.Cell.fromBase64(e.value).beginParse();
    const a = s.loadAddress();
    return a && a.workChain === 0 && s.remainingBits === 0 && s.remainingRefs === 0 ? a.toString() : null;
  } catch { return null; }
}

async function activeCodeHash(deps: StonfiV1Deps, ton: Ton, address: string): Promise<string | null> {
  const r = await toncenter(deps, `getAddressInformation?address=${encodeURIComponent(address)}`);
  const j = r?.json as { ok?: unknown; result?: { state?: unknown; code?: unknown } } | null;
  if (j?.ok !== true || j.result?.state !== "active" || typeof j.result.code !== "string") return null;
  return codeHashOf(ton, j.result.code.length <= 131_072 ? j.result.code : null);
}

/** Exact get_pool_data stack: reserve0, reserve1, token0, token1, lp,
 *  protocol, ref, protocolFeeAddress, collected0, collected1. */
export function parseStonfiV1PoolData(ton: Ton, stack: StackEntry[], hashes: { poolCodeHash: string; routerCodeHash: string }, readAtMs: number): StonfiV1PoolData | null {
  if (stack.length !== 10) return null;
  const reserve0 = stackInt(stack[0]); const reserve1 = stackInt(stack[1]);
  const token0Wallet = cellAddress(ton, stack[2]); const token1Wallet = cellAddress(ton, stack[3]);
  const lp = stackInt(stack[4]); const protocol = stackInt(stack[5]); const ref = stackInt(stack[6]);
  const protocolFeeAddress = cellAddress(ton, stack[7]);
  const collected0 = stackInt(stack[8]); const collected1 = stackInt(stack[9]);
  if (reserve0 === null || reserve1 === null || reserve0 < 0n || reserve1 < 0n) return null;
  if (!token0Wallet || !token1Wallet || !protocolFeeAddress) return null;
  if (lp === null || protocol === null || ref === null || lp < 0n || protocol < 0n || ref < 0n) return null;
  if (lp > 10_000n || protocol > 10_000n || ref > 10_000n) return null;
  if (collected0 === null || collected1 === null || collected0 < 0n || collected1 < 0n) return null;
  return {
    reserve0, reserve1, token0Wallet, token1Wallet,
    lpFeeBps: Number(lp), protocolFeeBps: Number(protocol), refFeeBps: Number(ref),
    protocolFeeAddress, collected0, collected1, ...hashes, readAtMs,
  };
}

export async function readStonfiV1Pool(deps: StonfiV1Deps, pin: StonfiV1Pin): Promise<StonfiV1PoolData | null | "rate-limited"> {
  const readAtMs = deps.now ?? Date.now(); // never fresher than the first call
  try {
    const ton = await import("@ton/core");
    const poolCodeHash = await activeCodeHash(deps, ton, pin.pool);
    if (!poolCodeHash || poolCodeHash !== pin.poolCodeHash) return null;
    const routerCodeHash = await activeCodeHash(deps, ton, STONFI_V1_ROUTER);
    if (!routerCodeHash || routerCodeHash !== pin.routerCodeHash) return null;
    const r = await toncenter(deps, "runGetMethod", { address: pin.pool, method: "get_pool_data", stack: [] }, "v3");
    const j = r?.json as { exit_code?: unknown; stack?: unknown } | null;
    if (!r || r.status < 200 || r.status >= 300 || j?.exit_code !== 0 || !Array.isArray(j.stack)) return null;
    return parseStonfiV1PoolData(ton, j.stack as StackEntry[], { poolCodeHash, routerCodeHash }, readAtMs);
  } catch (e) {
    return e instanceof RateLimited ? "rate-limited" : null;
  }
}
