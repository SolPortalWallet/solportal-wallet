// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * POST /api/eth-rpc — narrow Ethereum JSON-RPC proxy for PR3 native
 * ETH + pinned ERC-20 stable sending. Browser CSP stays closed;
 * this route forwards ONLY an allowlist of read methods plus
 * eth_sendRawTransaction (signed bytes the server cannot alter) to
 * pinned endpoints. Reads are untrusted quotes: the client
 * cross-checks primary vs secondary (chainId, nonce, balances) and
 * the signer enforces caps/fees on exact fields. No arbitrary RPC,
 * no caller-supplied URL/contract call: eth_call forwards ONLY
 * balanceOf/transfer-simulation against the pinned USDC/USDT
 * contracts (erc20EthCallOk) plus the pinned Uniswap V3 swap
 * shapes (ethSwapEthCallOk: factory/pool/quoter identity reads,
 * pinned-tier quotes, exact approve/swap simulations);
 * eth_estimateGas stays absent — the
 * signer gas limit is fixed, never estimated. PR5 reuses the same
 * handler for BNB Chain (handleBnbRpc, /api/bnb-rpc) with its own
 * pinned endpoints, rate buckets and exact-shape guards — chain
 * configs never share endpoints or budgets.
 */
import { isFirstPartyBrowserRequest, limitPerIp } from "@/lib/api-guard.server";
import { readBoundedBody, readBoundedResponseText } from "@/lib/vela/bounded-body.server";
import { validateEvmAddress } from "@/lib/vela/chain-address";
import { clientIp, getRateStore } from "@/lib/rate-store";

export type EthRpcSource = "primary" | "secondary";

const ENDPOINTS: Record<EthRpcSource, { env: string; fallback: string }> = {
  primary: { env: "ETH_RPC_URL", fallback: "https://ethereum-rpc.publicnode.com" },
  secondary: { env: "ETH_RPC_URL_2", fallback: "https://cloudflare-eth.com" },
};

/** PR5 BNB Chain endpoints: two independent operators, pinned fallbacks. */
const BNB_ENDPOINTS: Record<EthRpcSource, { env: string; fallback: string }> = {
  primary: { env: "BSC_RPC_URL", fallback: "https://bsc-dataseed.bnbchain.org" },
  secondary: { env: "BSC_RPC_URL_2", fallback: "https://bsc-rpc.publicnode.com" },
};

export type EvmRpcChainConfig = {
  /** Human network name for error copy. */
  label: string;
  endpoints: Record<EthRpcSource, { env: string; fallback: string }>;
  /** Rate-limit bucket prefix; chains never share a budget. */
  ratePrefix: string;
  /** Per-IP bucket name (ETH name predates PR5; keep it stable). */
  perIpBucket: string;
  /** Exact eth_call shape guards from eth-send.ts (dynamic import). */
  callGuards: readonly ("erc20EthCallOk" | "bep20EthCallOk" | "ethSwapEthCallOk")[];
  /** Extra eth_call guard (BNB PancakeSwap reads/sim, bnb-swap.ts). */
  swapCallGuard?: "bnbSwapEthCallOk";
  /** Exact relay shape guards from eth-send.ts (dynamic import). */
  relayGuards: readonly ("parsePlainEthRawTx" | "parseErc20RawTx" | "parsePlainBnbRawTx" | "parseBep20RawTx" | "parseEthSwapRawTx" | "parseEthSwapApproveRawTx")[];
  /** Extra relay guards (BNB PancakeSwap swap/approve, bnb-swap.ts). */
  swapRelayGuards?: readonly ("parseBnbSwapRawTx" | "parseBnbSwapApproveRawTx")[];
};

export const ETH_RPC_CHAIN: EvmRpcChainConfig = {
  label: "Ethereum", endpoints: ENDPOINTS, ratePrefix: "ethrpc", perIpBucket: "eth-rpc",
  callGuards: ["erc20EthCallOk", "ethSwapEthCallOk"],
  relayGuards: ["parsePlainEthRawTx", "parseErc20RawTx", "parseEthSwapRawTx", "parseEthSwapApproveRawTx"],
};
export const BNB_RPC_CHAIN: EvmRpcChainConfig = {
  label: "BNB Chain", endpoints: BNB_ENDPOINTS, ratePrefix: "bnbrpc", perIpBucket: "bnb-rpc",
  callGuards: ["bep20EthCallOk"], swapCallGuard: "bnbSwapEthCallOk",
  relayGuards: ["parsePlainBnbRawTx", "parseBep20RawTx"],
  swapRelayGuards: ["parseBnbSwapRawTx", "parseBnbSwapApproveRawTx"],
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x[0-9a-fA-F]+$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

/** Method allowlist with strict param shapes. Anything else refuses. */
export function ethRpcParamsOk(method: string, params: unknown): boolean {
  if (!Array.isArray(params)) return false;
  switch (method) {
    case "eth_chainId":
    case "eth_maxPriorityFeePerGas":
      return params.length === 0;
    case "eth_getBalance":
    case "eth_getTransactionCount":
    case "eth_getCode":
      return params.length === 2 && typeof params[0] === "string" && ADDRESS.test(params[0]) &&
        validateEvmAddress(params[0]).ok && (params[1] === "latest" || params[1] === "pending");
    case "eth_getBlockByNumber":
      return params.length === 2 && params[0] === "latest" && params[1] === false;
    case "eth_getTransactionReceipt":
      return params.length === 1 && typeof params[0] === "string" && HASH.test(params[0]);
    case "eth_call": {
      // PR4 only, structural here; the handler re-checks the exact
      // pinned-contract shape (erc20EthCallOk) before forwarding.
      // eth-send.ts is keystore-grouped, so the server reaches it by
      // dynamic import only — a static import pulls it into startup.
      if (params.length !== 2 || params[1] !== "latest") return false;
      const call = params[0] as Record<string, unknown> | null;
      return Boolean(call && typeof call === "object" && !Array.isArray(call) &&
        typeof call.to === "string" && ADDRESS.test(call.to) &&
        typeof call.data === "string" && /^0x[0-9a-f]+$/.test(call.data) && call.data.length <= 2 + 2 * 640);
    }
    case "eth_sendRawTransaction":
      // Type-2 only, bounded: plain/ERC-20 sends are ~120-190 bytes;
      // Uniswap/PancakeSwap multicall swap legs are ~660-700 bytes.
      return params.length === 1 && typeof params[0] === "string" && HEX.test(params[0]) &&
        params[0].startsWith("0x02") && params[0].length <= 2 + 2 * 1024;
    default:
      return false;
  }
}

export type EthRpcDeps = { fetch?: typeof fetch; env?: NodeJS.Dict<string>; now?: number };

export async function handleEthRpc(request: Request, deps: EthRpcDeps = {}): Promise<Response> {
  return handleEvmRpc(request, deps, ETH_RPC_CHAIN);
}

/** POST /api/bnb-rpc — same narrow proxy shape on BNB Chain (PR5). */
export async function handleBnbRpc(request: Request, deps: EthRpcDeps = {}): Promise<Response> {
  return handleEvmRpc(request, deps, BNB_RPC_CHAIN);
}

export async function handleEvmRpc(request: Request, deps: EthRpcDeps, chain: EvmRpcChainConfig): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } });
  if (!isFirstPartyBrowserRequest(request)) return json({ error: "This endpoint is only for the SolPortal app." }, 403);
  const limited = await limitPerIp(request, chain.perIpBucket, 240, 600, deps.now ?? Date.now(), { shared: true });
  if (limited) return limited;
  const bounded = await readBoundedBody(request, 8_192);
  if (!bounded.ok) return json({ error: "Bad request." }, 400);
  const text = bounded.text;
  let body: { source?: unknown; method?: unknown; params?: unknown };
  try { body = JSON.parse(text) as typeof body; } catch { return json({ error: "Bad request." }, 400); }
  const source: EthRpcSource | null = body.source === "primary" || body.source === "secondary" ? body.source : null;
  const method = typeof body.method === "string" ? body.method : "";
  if (!source || !ethRpcParamsOk(method, body.params)) return json({ error: `Unsupported ${chain.label} request.` }, 400);
  // Broadcast goes to primary only; a second broadcast path is a
  // duplicate-send surface with no upside (same signed bytes/nonce).
  if (method === "eth_sendRawTransaction" && source !== "primary")
    return json({ error: `Unsupported ${chain.label} request.` }, 400);
  // Exact-shape guards (dynamic import: eth-send is keystore-grouped).
  // eth_call: pinned balanceOf/transfer-simulation only. Relay: only
  // the exact shapes SolPortal signs — plain ETH or pinned-stable
  // transfer. No approvals, permits, copycat contracts, or big value.
  if (method === "eth_call" || method === "eth_sendRawTransaction") {
    const guard = await import("@/lib/vela/eth-send");
    let ok = method === "eth_call"
      ? chain.callGuards.some((name) => guard[name]((body.params as unknown[])[0]))
      : chain.relayGuards.some((name) => Boolean(guard[name]((body.params as string[])[0]!)));
    if (!ok && chain.swapCallGuard && method === "eth_call") {
      const swapGuard = await import("@/lib/vela/bnb-swap");
      ok = swapGuard[chain.swapCallGuard]((body.params as unknown[])[0], deps.now ?? Date.now());
    }
    if (!ok && chain.swapRelayGuards && method === "eth_sendRawTransaction") {
      const swapGuard = await import("@/lib/vela/bnb-swap");
      ok = chain.swapRelayGuards.some((name) => Boolean(swapGuard[name]((body.params as string[])[0]!)));
    }
    if (!ok) return json({ error: `Unsupported ${chain.label} request.` }, 400);
  }
  // Global ceilings (Redis-shared when configured): IP rotation cannot
  // drain the provider quota; broadcasts get their own sub-budget.
  const now = deps.now ?? Date.now();
  const ops = method === "eth_sendRawTransaction"
    ? [{ key: `${chain.ratePrefix}:send:global`, limit: 30, windowMs: 60_000 },
       { key: `${chain.ratePrefix}:send:${clientIp(request)}`, limit: 5, windowMs: 60_000 }]
    : [{ key: `${chain.ratePrefix}:read:global`, limit: 1_200, windowMs: 60_000 }];
  const rate = await getRateStore().consume(now, ops);
  if (!rate.ok) return json({ error: `Too many ${chain.label} requests. Wait a minute.` }, 429);
  const env = deps.env ?? process.env;
  const configured = env[chain.endpoints[source].env]?.trim();
  const url = configured && /^https:\/\//.test(configured) ? configured : chain.endpoints[source].fallback;
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: body.params }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return json({ error: `${chain.label} network read failed.` }, 502);
    const replyText = await readBoundedResponseText(res, 65_536);
    if (!replyText) return json({ error: `${chain.label} network read failed.` }, 502);
    const reply = JSON.parse(replyText) as { result?: unknown; error?: { message?: unknown } };
    if (reply.error) {
      const message = typeof reply.error.message === "string" ? reply.error.message.slice(0, 200) : `${chain.label} network refused.`;
      return json({ error: message }, 502);
    }
    if (!("result" in reply)) return json({ error: `${chain.label} network read failed.` }, 502);
    return json({ result: reply.result });
  } catch {
    return json({ error: `${chain.label} network read failed.` }, 502);
  }
}
