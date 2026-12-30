// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Token Check data loader: CoinGecko on-chain API, network `solana`.
 *
 * Endpoints (https://docs.coingecko.com/reference/endpoint-overview, Onchain API):
 *   GET /onchain/networks/solana/tokens/{mint}/info          security + holders (all plans)
 *   GET /onchain/networks/solana/tokens/{mint}/pools         top pools: liquidity, age, 24h volume, buys/sells (all plans)
 *   GET /onchain/networks/solana/tokens/{mint}/top_holders   largest holders (Analyst plan and above)
 *   GET /onchain/networks/solana/pools/{pool}/trades         trades in the exact top credited pool (all plans)
 *
 * The paid token-wide trades endpoint (/tokens/{mint}/trades) is deliberately NOT
 * used. Its rows do carry `pool_address`, but it returns one capped page (300 by
 * default, 300 max) across every pool, so wash trades in an unknown pool could
 * dilute credited selling or crowd the credited pool's sells out of the page
 * before any filtering ran. An unknown pool cannot flood the pool endpoint;
 * wash trades inside the credited pool itself remain a known limit.
 *
 * Auth (server-only; never exposed to the client):
 *   COINGECKO_API_PLAN=pro → https://pro-api.coingecko.com/api/v3 with x-cg-pro-api-key
 *   otherwise              → https://api.coingecko.com/api/v3 with x-cg-demo-api-key (or keyless when no key)
 *   COINGECKO_API_BASE_URL overrides the base URL, but the API key only ever goes to
 *   api.coingecko.com / pro-api.coingecko.com over https (Manus audit 2026-12-11 M-02):
 *   any other host fails the request in production, and outside production (a local mock)
 *   is called without the key.
 * Every endpoint degrades on its own: a plan-gated or failing call is noted and skipped.
 *
 * One more read, not CoinGecko: the mint account itself over the shared, budgeted
 * Helius RPC (getAccountInfo, jsonParsed), so the token program and any Token-2022
 * extensions are actually checked (audit 2026-12-12 M-A1). One call per cold check,
 * inside the route's cold limits and the shared Helius minute/hour/day budget; when
 * it cannot be read the verdict says so and never gives an unqualified "Looks OK".
 */
import { env } from "@/lib/env.server";
import { isProductionEnv } from "@/lib/rate-store";
import { heliusRpc } from "@/lib/vela/helius.server";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { isSolanaAddress } from "@/lib/vela/address";
import type { ChartKv } from "@/lib/vela/chart-store.server";
import { writeCreditedSnapshot } from "@/lib/vela/token-check-snapshot.server";
import { DEXSCREENER_ATTRIBUTION, JUPITER_ATTRIBUTION } from "@/lib/vela/token-check-fallback";
import { loadTokenCheckFallback, type TokenCheckFallback } from "@/lib/vela/token-check-fallback.server";
import {
  COINGECKO_ATTRIBUTION,
  TOKEN_CHECK_DISCLAIMER,
  biggestPool,
  buildVerdict,
  creditedPools,
  tokenCheckPoolKind,
  TOKEN_CHECK_KNOWN_MINTS,
  type AuthorityFlag,
  type TokenCheckData,
  type TokenCheckHolder,
  type TokenCheckMintCheck,
  type TokenCheckPool,
  type TokenCheckResponse,
  type TokenCheckSources,
  type TokenCheckTrades,
} from "@/lib/vela/token-check";

export const TOKEN_CHECK_CACHE_MS = 120_000;
export const TOKEN_CHECK_CACHE_MAX = 500;
export const TOKEN_CHECK_UPSTREAM_TIMEOUT_MS = 7_000;
// CoinGecko returns up to 20 pools per page, ranked by 24h volume + liquidity — not by age.
// Keep the whole page: truncating to the busiest few can drop a token's long-lived pools and
// make an established token (USDC's top pools churn weekly) look brand-new. The UI shows 3.
const MAX_POOLS = 20;

export type CoinGeckoPlan = "pro" | "demo" | "keyless";

export type CoinGeckoConfig = { plan: CoinGeckoPlan; baseUrl: string; headers: Record<string, string> };

/** The only hosts the CoinGecko API key may ever be sent to, and only over https. */
export const COINGECKO_KEY_HOSTS = new Set(["api.coingecko.com", "pro-api.coingecko.com"]);

export function coingeckoConfig(read: (key: string) => string | undefined = env): CoinGeckoConfig {
  const override = read("COINGECKO_API_BASE_URL")?.replace(/\/+$/, "");
  let keyAllowed = true;
  if (override) {
    let url: URL;
    try {
      url = new URL(override);
    } catch {
      throw new Error("COINGECKO_API_BASE_URL is not a valid URL");
    }
    keyAllowed =
      url.protocol === "https:" && COINGECKO_KEY_HOSTS.has(url.hostname) && !url.username && !url.password && (url.port === "" || url.port === "443");
    if (!keyAllowed && isProductionEnv({ NODE_ENV: read("NODE_ENV"), VERCEL_ENV: read("VERCEL_ENV") })) {
      // Fail the request rather than call (let alone key) an arbitrary host. No env value in the message.
      throw new Error("COINGECKO_API_BASE_URL must be https://api.coingecko.com or https://pro-api.coingecko.com in production");
    }
  }
  const key = keyAllowed ? read("COINGECKO_API_KEY") : undefined;
  const pro = read("COINGECKO_API_PLAN")?.toLowerCase() === "pro" && Boolean(key);
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers[pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = key;
  return {
    plan: pro ? "pro" : key ? "demo" : "keyless",
    baseUrl: override || (pro ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3"),
    headers,
  };
}

export class CoinGeckoError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type FetchJson = (url: string, headers: Record<string, string>) => Promise<unknown>;

const defaultFetchJson: FetchJson = async (url, headers) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TOKEN_CHECK_UPSTREAM_TIMEOUT_MS) });
  if (!res.ok) throw new CoinGeckoError(res.status, `CoinGecko ${res.status}`);
  return res.json();
};

// ---------- parsing helpers ----------

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** ISO timestamps, plus the "Thu 2026-05-28 12:04 AM EDT (UTC-04:00)" form some responses use. */
export function parseTime(v: unknown): number | null {
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  const s = str(v);
  if (!s) return null;
  const direct = Date.parse(s);
  if (Number.isFinite(direct)) return direct;
  const m = /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM).*?UTC([+-]\d{2}):(\d{2})/i.exec(s);
  if (!m) return null;
  let hour = Number(m[2]) % 12;
  if (m[4].toUpperCase() === "PM") hour += 12;
  const iso = `${m[1]}T${String(hour).padStart(2, "0")}:${m[3]}:00${m[5]}:${m[6]}`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

export function parseInfo(body: unknown) {
  const a = obj(obj(obj(body).data).attributes);
  const holders = obj(a.holders);
  const dist = obj(holders.distribution_percentage);
  return {
    name: str(a.name),
    symbol: str(a.symbol),
    imageUrl: str(a.image_url) ?? str(obj(a.image).small),
    coingeckoCoinId: str(a.coingecko_coin_id),
    gtScore: num(a.gt_score),
    // Mint/freeze authorities are deliberately NOT read here: chain state
    // from the RPC mint account is the only source (see parseMintCheck).
    // CoinGecko's schema: boolean or "unknown" (docs, 2026-12-16). A boolean
    // answer must not be discarded; legacy yes/no strings still read, garbage is missing.
    isHoneypot: (a.is_honeypot === true ? "yes" : a.is_honeypot === false ? "no" : typeof a.is_honeypot === "string" && ["yes", "no", "unknown"].includes(a.is_honeypot) ? a.is_honeypot : null) as TokenCheckData["isHoneypot"],
    holderCount: num(holders.count),
    top10Pct: num(dist.top_10),
  };
}

export function parsePools(body: unknown, mint: string) {
  const root = obj(body);
  const dexNames = new Map<string, string>();
  const includedTokens = new Map<string, { mint: string; coinGeckoListed: boolean } | null>();
  for (const inc of arr(root.included)) {
    const i = obj(inc);
    if (i.type === "dex") dexNames.set(String(i.id), str(obj(i.attributes).name) ?? String(i.id));
    if (i.type === "token") {
      const a = obj(i.attributes);
      const id = String(i.id);
      const idMint = id.startsWith("solana_") ? id.slice("solana_".length) : null;
      // Duplicate, address-less, invalid or address-mismatched rows are not
      // identity evidence, and a symbol never substitutes for the exact mint.
      if (includedTokens.has(id) || !idMint || !isSolanaAddress(idMint) || str(a.address) !== idMint) includedTokens.set(id, null);
      else includedTokens.set(id, { mint: idMint, coinGeckoListed: Boolean(str(a.coingecko_coin_id)) });
    }
  }
  // Relationship ids must be exactly `solana_<valid mint>`. An included row
  // that failed identity checks poisons the id rather than falling back; a
  // missing included row proves the mint only, never CoinGecko listing.
  const tokenOf = (id: string | null) => {
    if (!id || !id.startsWith("solana_")) return null;
    const tokenMint = id.slice("solana_".length);
    if (!isSolanaAddress(tokenMint)) return null;
    if (includedTokens.has(id)) return includedTokens.get(id) ?? null;
    return { mint: tokenMint, coinGeckoListed: false };
  };
  const pools: TokenCheckPool[] = [];
  // Price/FDV candidates stay attached to their own pool row until the reserve
  // filter has run (audit M-A1): an excluded, duplicate or null-reserve pool must
  // never set the paper value the verdict then reasons about.
  const candidates: { pool: TokenCheckPool; priceUsd: number | null; fdvUsd: number | null; marketCapUsd: number | null }[] = [];
  for (const item of arr(root.data).slice(0, MAX_POOLS)) {
    const p = obj(item);
    const a = obj(p.attributes);
    const tx = obj(obj(a.transactions).h24);
    const dexId = str(obj(obj(obj(p.relationships).dex).data).id);
    const baseId = str(obj(obj(obj(p.relationships).base_token).data).id);
    const quoteId = str(obj(obj(obj(p.relationships).quote_token).data).id);
    const baseToken = tokenOf(baseId);
    const quoteToken = tokenOf(quoteId);
    const dexName = dexId ? (dexNames.get(dexId) ?? dexId) : null;
    // Exact identity only: both sides valid and different, exactly one this
    // mint. A missing base is not "we are base", and a suffix match is not a mint.
    const namesCheckedMint = Boolean(baseToken && quoteToken && baseToken.mint !== quoteToken.mint && (baseToken.mint === mint || quoteToken.mint === mint));
    const weAreBase = namesCheckedMint && baseToken!.mint === mint;
    const counterparty = namesCheckedMint ? (weAreBase ? quoteToken! : baseToken!) : null;
    const knownOrListed = (t: { mint: string; coinGeckoListed: boolean } | null) => Boolean(t && (t.coinGeckoListed || TOKEN_CHECK_KNOWN_MINTS.has(t.mint)));
    // A pool's buys/sells count trades of its base token; flip them when our token is the quote side.
    const buys = num(tx.buys);
    const sells = num(tx.sells);
    const pool: TokenCheckPool = {
      address: str(a.address) ?? "",
      name: str(a.name) ?? "Pool",
      dex: dexName,
      liquidityUsd: num(a.reserve_in_usd),
      createdAt: parseTime(a.pool_created_at),
      volume24hUsd: num(obj(a.volume_usd).h24),
      buys24h: weAreBase ? buys : sells,
      sells24h: weAreBase ? sells : buys,
      priceChange24hPct: weAreBase ? num(obj(a.price_change_percentage).h24) : null,
      poolKind: tokenCheckPoolKind(dexId, dexName),
      bothTokensCoinGeckoListed: namesCheckedMint && knownOrListed(baseToken) && knownOrListed(quoteToken),
      counterpartyMint: counterparty?.mint ?? null,
      namesCheckedMint,
      counterpartyCoinGeckoListed: counterparty?.coinGeckoListed ?? false,
      source: "coingecko",
    };
    pools.push(pool);
    const positive = (v: number | null) => (v !== null && v > 0 ? v : null);
    candidates.push({
      pool,
      priceUsd: positive(num(a.token_price_usd) ?? num(weAreBase ? a.base_token_price_usd : a.quote_token_price_usd)),
      // FDV/market cap on a pool row describe its base token only.
      fdvUsd: weAreBase ? positive(num(a.fdv_usd)) : null,
      marketCapUsd: weAreBase ? positive(num(a.market_cap_usd)) : null,
    });
  }
  // Deepest credited pool first, so price and paper value come from a pool
  // against a known or listed mint, never an unverified row or row order.
  const retained = new Set(creditedPools(pools));
  const usable = candidates
    .filter((c) => retained.has(c.pool))
    .sort((a, b) => (b.pool.liquidityUsd ?? 0) - (a.pool.liquidityUsd ?? 0));
  return {
    pools,
    priceUsd: usable.find((c) => c.priceUsd !== null)?.priceUsd ?? null,
    fdvUsd: usable.find((c) => c.fdvUsd !== null)?.fdvUsd ?? null,
    marketCapUsd: usable.find((c) => c.marketCapUsd !== null)?.marketCapUsd ?? null,
  };
}

/** Token-2022 mint extensions that carry no holder control by themselves. */
const BENIGN_EXTENSIONS = new Set([
  "metadataPointer",
  "tokenMetadata",
  "groupPointer",
  "tokenGroup",
  "groupMemberPointer",
  "tokenGroupMember",
  "confidentialTransferMint",
  "confidentialTransferFeeConfig",
  "confidentialMintBurn",
]);

/**
 * The mint account from Solana RPC `getAccountInfo` (jsonParsed). Identity is the
 * owning program, never metadata: an ordinary SPL mint has no extensions to check,
 * a Token-2022 mint is read extension by extension, and anything this code does not
 * know how to read lands in `unchecked` so it blocks "Looks OK" (audit M-A1).
 * Null when the account is missing, not a mint, or owned by neither token program.
 */
export type ParsedMintCheck = TokenCheckMintCheck & { mintAuthority: AuthorityFlag; freezeAuthority: AuthorityFlag };

/** RPC authority field: explicit null is off, a valid address is on, anything
 *  else (missing, malformed, wrong type) is unread and blocks the top verdict. */
function rpcAuthority(v: unknown): AuthorityFlag {
  if (v === null) return "no";
  return typeof v === "string" && isSolanaAddress(v) && v === v.trim() ? "yes" : null;
}

export function parseMintCheck(body: unknown): ParsedMintCheck | null {
  const value = obj(obj(obj(body).result).value);
  const parsed = obj(obj(value.data).parsed);
  if (parsed.type !== "mint") return null;
  const program = value.owner === TOKEN_PROGRAM_ID ? "spl-token" : value.owner === TOKEN_2022_PROGRAM_ID ? "token-2022" : null;
  if (!program) return null;
  const info = obj(parsed.info);
  const authorities = { mintAuthority: rpcAuthority(info.mintAuthority), freezeAuthority: rpcAuthority(info.freezeAuthority) };
  if (info.extensions !== undefined && !Array.isArray(info.extensions)) {
    return { program, extensions: [], risks: [], unchecked: ["extension list"], ...authorities };
  }
  const extensions: string[] = [];
  const risks: TokenCheckMintCheck["risks"] = [];
  const unchecked: string[] = [];
  const risk = (key: string, severity: "warn" | "danger", title: string, detail: string) => risks.push({ key, severity, title, detail });
  for (const raw of arr(info.extensions)) {
    const ext = obj(raw);
    const name = str(ext.extension);
    if (!name || extensions.includes(name)) {
      if (!name) unchecked.push("unnamed extension");
      continue;
    }
    extensions.push(name);
    if (program === "spl-token") {
      unchecked.push(name);
      continue;
    }
    if (BENIGN_EXTENSIONS.has(name)) continue;
    const state = ext.state && typeof ext.state === "object" && !Array.isArray(ext.state) ? obj(ext.state) : null;
    if (!state && name !== "nonTransferable") {
      unchecked.push(name);
      continue;
    }
    const st = state ?? {};
    switch (name) {
      case "permanentDelegate":
        if (str(st.delegate)) risk("permanent-delegate", "danger", "Permanent delegate", "A permanent delegate can move or burn tokens out of any holder's account, even with mint and freeze off.");
        else if (st.delegate !== null) unchecked.push(name);
        break;
      case "transferHook":
        if (str(st.programId)) risk("transfer-hook", "warn", "Transfer hook", "A custom program runs on every transfer and can refuse it, so selling can be blocked by code Token Check does not audit.");
        else if (str(st.authority)) risk("transfer-hook", "warn", "Transfer hook can be added", "An authority can still point this token at a custom transfer-hook program later.");
        else if (st.programId !== null) unchecked.push(name);
        break;
      case "transferFeeConfig": {
        const bps = Math.max(num(obj(st.newerTransferFee).transferFeeBasisPoints) ?? 0, num(obj(st.olderTransferFee).transferFeeBasisPoints) ?? 0);
        if (bps >= 1000) risk("transfer-fee", "danger", `Transfer fee up to ${bps / 100}%`, "The mint itself takes a large cut of every transfer.");
        else if (bps > 0) risk("transfer-fee", "warn", `Transfer fee up to ${bps / 100}%`, "The mint itself takes a cut of every transfer, on top of pool fees.");
        else if (str(st.transferFeeConfigAuthority)) risk("transfer-fee", "warn", "Transfer fee can be raised", "The fee is zero now, but an authority can still change it.");
        break;
      }
      case "defaultAccountState":
        if (st.accountState === "frozen") risk("default-frozen", "danger", "New accounts start frozen", "Balances start frozen until the issuer thaws them, so you may not be able to sell what you buy.");
        else if (st.accountState !== "initialized") unchecked.push(name);
        break;
      case "nonTransferable":
        risk("non-transferable", "danger", "Non-transferable", "This token cannot be transferred between accounts, so there is no real exit.");
        break;
      case "pausableConfig":
        if (st.paused === true) risk("pausable", "danger", "Token is paused", "The mint is paused right now; transfers are blocked.");
        else if (str(st.authority)) risk("pausable", "warn", "Token can be paused", "An authority can pause all transfers later.");
        else if (st.paused !== false) unchecked.push(name);
        break;
      case "mintCloseAuthority":
        if (str(st.closeAuthority)) risk("mint-close", "warn", "Mint close authority", "An authority can close the mint once supply is zero; a control most tokens do not carry.");
        else if (st.closeAuthority !== null) unchecked.push(name);
        break;
      case "interestBearingConfig":
        if (str(st.rateAuthority)) risk("interest-bearing", "warn", "Interest rate can change", "An authority sets the displayed interest rate; the balance you can sell is not the displayed amount alone.");
        break;
      case "scaledUiAmountConfig":
        if (str(st.authority)) risk("scaled-ui-amount", "warn", "Displayed amount can be rescaled", "An authority can change the multiplier wallets display, so check raw amounts before trading.");
        break;
      default:
        unchecked.push(name);
    }
  }
  return { program, extensions, risks, unchecked, ...authorities };
}

export function parseTopHolders(body: unknown): TokenCheckHolder[] {
  const holders = arr(obj(obj(obj(body).data).attributes).holders);
  return holders
    .map((h) => {
      const o = obj(h);
      return { address: str(o.address) ?? "", label: str(o.label), pct: num(o.percentage) ?? 0 };
    })
    .filter((h) => h.address)
    .slice(0, 10);
}

/**
 * Buy/sell split by which side of each trade our mint is on. A row must name the
 * exact mint on exactly one side — `kind` never substitutes for identity — and
 * when a row names a `pool_address` it must be the exact pool that was asked for.
 * Non-positive volumes count as zero dollars, never as an offset.
 */
export function parseTrades(body: unknown, mint: string, source: TokenCheckTrades["source"], poolAddress?: string): TokenCheckTrades | null {
  const items = arr(obj(body).data);
  if (!items.length) return null;
  let buys = 0;
  let sells = 0;
  let buyUsd = 0;
  let sellUsd = 0;
  let fromMs: number | null = null;
  let toMs: number | null = null;
  for (const item of items) {
    const a = obj(obj(item).attributes);
    if (a.is_anomalous === true) continue;
    if (poolAddress && typeof a.pool_address === "string" && a.pool_address !== poolAddress) continue;
    const isBuy = a.to_token_address === mint && a.from_token_address !== mint;
    const isSell = a.from_token_address === mint && a.to_token_address !== mint;
    if (!isBuy && !isSell) continue;
    const volume = num(a.volume_in_usd);
    const usd = volume !== null && volume > 0 ? volume : 0;
    if (isBuy) {
      buys += 1;
      buyUsd += usd;
    } else {
      sells += 1;
      sellUsd += usd;
    }
    const t = parseTime(a.block_timestamp);
    if (t !== null) {
      fromMs = fromMs === null ? t : Math.min(fromMs, t);
      toMs = toMs === null ? t : Math.max(toMs, t);
    }
  }
  if (buys + sells === 0) return null;
  return { source, ...(poolAddress ? { poolAddress } : {}), count: buys + sells, buys, sells, buyUsd, sellUsd, fromMs, toMs };
}

// ---------- loader ----------

type Settled<T> = { ok: true; value: T } | { ok: false; status: number };

async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await p };
  } catch (e) {
    return { ok: false, status: e instanceof CoinGeckoError ? e.status : 0 };
  }
}

/** True when the failure means "CoinGecko didn't answer" rather than "nothing to show". */
function isOutage(s: Settled<unknown>): boolean {
  return !s.ok && s.status !== 404;
}

function gatedNote(what: string, status: number, plan: CoinGeckoPlan): string {
  if (status === 401 || status === 403) return `${what} needs a paid CoinGecko API plan${plan === "pro" ? "" : " (Analyst or above)"}.`;
  if (status === 429) return `${what} skipped: CoinGecko rate limit reached.`;
  if (status === 404) return `${what}: CoinGecko has no data for this token.`;
  return `${what} unavailable right now.`;
}

export class TokenCheckUnavailableError extends Error {
  readonly rateLimited: boolean;
  constructor(rateLimited: boolean) {
    super(rateLimited ? "COINGECKO_RATE_LIMITED" : "COINGECKO_UNAVAILABLE");
    this.rateLimited = rateLimited;
  }
}

export type TokenCheckDeps = {
  fetchJson?: FetchJson;
  config?: CoinGeckoConfig;
  now?: () => number;
  /** Solana RPC getAccountInfo for the mint; injectable so tests never call a live RPC. */
  mintRpc?: (mint: string) => Promise<unknown>;
  /** Credited-snapshot store (see token-check-snapshot.server.ts); omitted = the shared Redis, null = none. */
  snapshotKv?: ChartKv | null;
  /** CoinGecko backup loader; omitted = DexScreener+Jupiter, null = disabled. Tests inject. */
  fallback?: ((mint: string) => Promise<TokenCheckFallback>) | null;
};

const cache = new Map<string, { at: number; value: TokenCheckResponse }>();
const inflight = new Map<string, Promise<TokenCheckResponse>>();

export function isTokenCheckWarm(mint: string, now = Date.now()): boolean {
  const hit = cache.get(mint);
  return Boolean(hit && now - hit.at < TOKEN_CHECK_CACHE_MS) || inflight.has(mint);
}

export function resetTokenCheckCache(): void {
  cache.clear();
  inflight.clear();
}

/** Chart-only bounded pool discovery: page 2, parsed exactly like page 1. Never feeds Token Check verdicts. */
export async function loadTokenCheckPoolsPage2(mint: string, deps: TokenCheckDeps = {}): Promise<TokenCheckPool[]> {
  const cfg = deps.config ?? coingeckoConfig();
  const get = deps.fetchJson ?? defaultFetchJson;
  const fallbackPools = async (): Promise<TokenCheckPool[]> => {
    // An injected CoinGecko fetch (tests/mocks) never triggers live backup
    // calls unless the backup loader is injected too.
    if (deps.fallback === null || (deps.fetchJson && !deps.fallback)) return [];
    const fb = await (deps.fallback ?? loadTokenCheckFallback)(mint).catch(() => null);
    return fb?.dexscreener ? fb.pools : [];
  };
  let page2: TokenCheckPool[];
  try {
    const body = await get(`${cfg.baseUrl}/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=2&include=dex,base_token,quote_token`, cfg.headers);
    page2 = parsePools(body, mint).pools;
  } catch (e) {
    // CoinGecko page 2 failed: DexScreener exact-mint pairs are the backup
    // discovery set (credited filter still runs in the chart). No backup
    // answer rethrows, so the chart stays busy/transient, never no-pool.
    const fb = await fallbackPools();
    if (fb.length) return fb;
    throw e;
  }
  if (creditedPools(page2).length) return page2;
  // Spoof-crowded page 2 with zero credited: one DexScreener look, merged
  // deduped by pool address. Chart-only; Token Check verdict untouched.
  const fb = await fallbackPools();
  if (!fb.length) return page2;
  const seen = new Set(page2.map((pool) => pool.address.trim()));
  const merged = [...page2, ...fb.filter((pool) => !seen.has(pool.address.trim()))];
  const credited = new Set(creditedPools(merged));
  return merged.sort((a, b) => Number(credited.has(b)) - Number(credited.has(a))).slice(0, 20);
}

export async function loadTokenCheck(mint: string, deps: TokenCheckDeps = {}): Promise<TokenCheckResponse> {
  const now = deps.now ?? Date.now;
  const hit = cache.get(mint);
  if (hit && now() - hit.at < TOKEN_CHECK_CACHE_MS) return hit.value;
  const running = inflight.get(mint);
  if (running) return running;
  const job = fetchTokenCheck(mint, deps, now).then(async (value) => {
    if (cache.size >= TOKEN_CHECK_CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(mint, { at: now(), value });
    // Only a real pools answer is snapshotted: a failed pools read must
    // never be remembered as "no credited pool" by the coin chart.
    if (value.sources.pools || value.sources.dexscreener) await writeCreditedSnapshot(mint, value.generatedAt, value.data.pools, deps.snapshotKv);
    return value;
  });
  inflight.set(mint, job);
  try {
    return await job;
  } finally {
    inflight.delete(mint);
  }
}

async function fetchTokenCheck(mint: string, deps: TokenCheckDeps, now: () => number): Promise<TokenCheckResponse> {
  const cfg = deps.config ?? coingeckoConfig();
  const get = deps.fetchJson ?? defaultFetchJson;
  const base = `${cfg.baseUrl}/onchain/networks/solana`;
  const token = `${base}/tokens/${encodeURIComponent(mint)}`;
  const paid = cfg.plan === "pro";

  const mintRpc =
    deps.mintRpc ??
    ((m: string) => heliusRpc("getAccountInfo", [m, { encoding: "jsonParsed", commitment: "confirmed" }], TOKEN_CHECK_UPSTREAM_TIMEOUT_MS));
  const [info, pools, holders, mintAccount] = await Promise.all([
    settle(get(`${token}/info`, cfg.headers)),
    settle(get(`${token}/pools?page=1&include=dex,base_token,quote_token`, cfg.headers)),
    // Analyst-plan endpoint: only asked for on the pro base so demo keys don't spend calls on 401s.
    paid ? settle(get(`${token}/top_holders?holders=10`, cfg.headers)) : Promise.resolve<Settled<unknown>>({ ok: false, status: 403 }),
    // The mint account itself, on the shared budgeted Helius RPC (see header).
    settle(mintRpc(mint)),
  ]);

  // CoinGecko first: the backup spends nothing while info+pools both
  // answer. Any failure (outage, plan gate, 404 no-data) asks DexScreener
  // + Jupiter once; their fields fill only what CoinGecko did not supply.
  let fallback: TokenCheckFallback | null = null;
  if ((!info.ok || !pools.ok) && deps.fallback !== null && !(deps.fetchJson && !deps.fallback)) {
    fallback = await (deps.fallback ?? loadTokenCheckFallback)(mint).catch(() => null);
  }
  const fallbackUsable = Boolean(fallback && (fallback.dexscreener || fallback.jupiter));
  if (isOutage(info) && isOutage(pools) && !fallbackUsable) {
    const status = (!info.ok && info.status) || (!pools.ok && pools.status);
    throw new TokenCheckUnavailableError(status === 429);
  }

  const notes: string[] = [];
  const parsedInfo = info.ok ? parseInfo(info.value) : null;
  if (!info.ok) notes.push(gatedNote("Token security info", info.status, cfg.plan));
  const cgPools = pools.ok ? parsePools(pools.value, mint) : null;
  const useFallbackPools = !cgPools && Boolean(fallback?.dexscreener);
  const parsedPools = cgPools ?? (useFallbackPools
    ? { pools: fallback!.pools, priceUsd: fallback!.priceUsd, fdvUsd: fallback!.fdvUsd, marketCapUsd: fallback!.marketCapUsd }
    : { pools: [], priceUsd: fallback?.priceUsd ?? null, fdvUsd: null, marketCapUsd: null });
  if (!pools.ok && pools.status !== 404) notes.push(gatedNote("Pools", pools.status, cfg.plan));
  if (useFallbackPools) notes.push("CoinGecko pool data unavailable, so pools are DexScreener-reported backup data. Honeypot, holder and trust-score checks stay unknown.");
  else if (!info.ok && fallbackUsable) notes.push("CoinGecko token info unavailable; name and price may come from DexScreener/Jupiter backup data. Honeypot, holder and trust-score checks stay unknown.");
  const parsedMint = mintAccount.ok ? parseMintCheck(mintAccount.value) : null;
  const mintCheck: TokenCheckMintCheck | null = parsedMint ? { program: parsedMint.program, extensions: parsedMint.extensions, risks: parsedMint.risks, unchecked: parsedMint.unchecked } : null;
  if (!mintCheck) notes.push("Mint account unavailable right now, so mint and freeze controls, the token program and Token-2022 extensions are unchecked.");
  else if (!parsedMint!.mintAuthority || !parsedMint!.freezeAuthority) notes.push("Mint and freeze controls could not be read from Solana.");

  let topHolders: TokenCheckHolder[] | null = null;
  if (holders.ok) topHolders = parseTopHolders(holders.value);
  else if (paid) notes.push(gatedNote("Top holders list", holders.status, cfg.plan));

  let trades: TokenCheckTrades | null = null;
  const topPool = cgPools ? biggestPool(creditedPools(parsedPools.pools)) : null;
  if (topPool?.address) {
    // Every plan, paid included: latest trades in the exact biggest credited
    // pool, never the token-wide feed (see the header), never an excluded or
    // unverified pool and never just upstream row order.
    const poolTrades = await settle(get(`${base}/pools/${encodeURIComponent(topPool.address)}/trades`, cfg.headers));
    if (poolTrades.ok) trades = parseTrades(poolTrades.value, mint, "pool", topPool.address);
    else notes.push(gatedNote("Recent trades", poolTrades.status, cfg.plan));
  }

  const holderTop10 = topHolders?.length ? topHolders.reduce((s, h) => s + h.pct, 0) : null;
  const data: TokenCheckData = {
    address: mint,
    name: parsedInfo?.name ?? fallback?.name ?? null,
    symbol: parsedInfo?.symbol ?? fallback?.symbol ?? null,
    imageUrl: parsedInfo?.imageUrl ?? fallback?.imageUrl ?? null,
    coingeckoCoinId: parsedInfo?.coingeckoCoinId ?? null,
    priceUsd: parsedPools.priceUsd ?? fallback?.priceUsd ?? null,
    fdvUsd: parsedPools.fdvUsd,
    marketCapUsd: parsedPools.marketCapUsd,
    gtScore: parsedInfo?.gtScore ?? null,
    // Chain state only: CoinGecko can never outvote the RPC mint account.
    mintAuthority: parsedMint?.mintAuthority ?? null,
    freezeAuthority: parsedMint?.freezeAuthority ?? null,
    isHoneypot: parsedInfo?.isHoneypot ?? null,
    mintCheck,
    holderCount: parsedInfo?.holderCount ?? null,
    top10Pct: holderTop10 ?? parsedInfo?.top10Pct ?? null,
    top10Source: holderTop10 !== null ? "top_holders" : parsedInfo?.top10Pct != null ? "info" : null,
    topHolders,
    pools: parsedPools.pools,
    trades,
    marketSource: useFallbackPools ? "dexscreener" : "coingecko",
  };
  const sources: TokenCheckSources = {
    info: info.ok, pools: pools.ok, topHolders: holders.ok, trades: trades !== null, mintAccount: mintCheck !== null,
    ...(fallback?.dexscreener && (useFallbackPools || !info.ok) ? { dexscreener: true } : {}),
    ...(fallback?.jupiter && fallback.priceSource === "jupiter" && (!cgPools || cgPools.priceUsd === null) ? { jupiter: true } : {}),
  };
  const attributions = [
    ...(info.ok || pools.ok ? [COINGECKO_ATTRIBUTION] : []),
    ...(sources.dexscreener ? [DEXSCREENER_ATTRIBUTION] : []),
    ...(sources.jupiter ? [JUPITER_ATTRIBUTION] : []),
  ];
  return {
    address: mint,
    network: "solana",
    generatedAt: now(),
    plan: cfg.plan,
    data,
    verdict: buildVerdict(data, now()),
    sources,
    notes,
    attribution: COINGECKO_ATTRIBUTION,
    attributions: attributions.length ? attributions : [COINGECKO_ATTRIBUTION],
    disclaimer: TOKEN_CHECK_DISCLAIMER,
  };
}
