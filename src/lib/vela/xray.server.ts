/** Wallet X-ray loader: read-only mainnet reads through the server-side Helius RPC (key never leaves the server). */
import { fetchJupiterPrices, heliusApiKey, heliusRpc } from "@/lib/vela/helius.server";
import { asArray, asNumber, asRecord, asString } from "@/lib/vela/helius-parse";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/vela/pda";
import { tokenByMint } from "@/lib/vela/tokens";
import {
  XRAY_DISCLAIMER,
  XRAY_FEE_TX_LIMIT,
  XRAY_SIGNATURE_LIMIT,
  classifyAccounts,
  computeStats,
  gradeWallet,
  parseSignatures,
  parseTransaction,
  parseXrayTokenAccounts,
  type MintInfo,
  type TxSummary,
  type XrayReport,
} from "@/lib/vela/xray";

export const XRAY_TTL_MS = 5 * 60_000;
const TX_CONCURRENCY = 4;
const ASSET_CHUNK = 100;
const PRICE_CHUNK = 80;

const cache = new Map<string, { at: number; value: XrayReport }>();
const inflight = new Map<string, Promise<XrayReport>>();

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      out[current] = await fn(items[current]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

async function mintInfo(mints: string[], pricedCandidates: string[]): Promise<Map<string, MintInfo>> {
  const map = new Map<string, MintInfo>();
  for (const mint of mints) {
    const known = tokenByMint(mint);
    map.set(mint, { symbol: known?.symbol ?? null, name: known?.name ?? null, hasMetadata: Boolean(known), priced: false, known: Boolean(known) });
  }
  for (let i = 0; i < mints.length; i += ASSET_CHUNK) {
    const ids = mints.slice(i, i + ASSET_CHUNK);
    try {
      const rpc = await heliusRpc("getAssetBatch", { ids, displayOptions: { showFungible: true } });
      for (const raw of asArray(asRecord(rpc)?.result)) {
        const asset = asRecord(raw);
        const id = asString(asset?.id);
        const row = id ? map.get(id) : undefined;
        if (!asset || !row) continue;
        const meta = asRecord(asRecord(asset.content)?.metadata);
        const tokenInfo = asRecord(asset.token_info);
        const name = asString(meta?.name);
        const symbol = asString(meta?.symbol) ?? asString(tokenInfo?.symbol);
        row.name = row.name ?? name;
        row.symbol = row.symbol ?? symbol;
        // Keep the on-chain name for spam checks even when it is a known token (known short-circuits anyway).
        if (!row.known && name) row.name = name;
        row.hasMetadata = row.hasMetadata || Boolean(name || symbol);
        const price = asNumber(asRecord(tokenInfo?.price_info)?.price_per_token);
        if (price && price > 0) row.priced = true;
      }
    } catch {
      // Without metadata we stay conservative: unknown stays unknown, not spam-by-default below.
      for (const id of ids) {
        const row = map.get(id);
        if (row && !row.known) row.hasMetadata = true;
      }
    }
  }
  const unpriced = pricedCandidates.filter((mint) => !map.get(mint)?.priced);
  for (let i = 0; i < unpriced.length; i += PRICE_CHUNK) {
    try {
      const quotes = await fetchJupiterPrices(unpriced.slice(i, i + PRICE_CHUNK));
      for (const quote of quotes) {
        const row = map.get(quote.mint);
        if (row && quote.priceUsd > 0) row.priced = true;
      }
    } catch {
      // Price lookups failing must not flag tokens as spam.
      for (const mint of unpriced.slice(i, i + PRICE_CHUNK)) {
        const row = map.get(mint);
        if (row) row.priced = true;
      }
    }
  }
  return map;
}

async function build(address: string): Promise<XrayReport> {
  const [tokenRpc, token2022Rpc, sigRpc] = await Promise.all([
    heliusRpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM_ID }, { encoding: "jsonParsed" }]),
    heliusRpc("getTokenAccountsByOwner", [address, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: "jsonParsed" }]),
    heliusRpc("getSignaturesForAddress", [address, { limit: XRAY_SIGNATURE_LIMIT }]).catch(() => null),
  ]);
  const accounts = [...parseXrayTokenAccounts(tokenRpc, "token"), ...parseXrayTokenAccounts(token2022Rpc, "token-2022")];
  const signatures = parseSignatures(sigRpc);

  const recent = signatures.slice(0, XRAY_FEE_TX_LIMIT);
  const txs = await mapPool(recent, TX_CONCURRENCY, async (row): Promise<TxSummary | null> => {
    // Free-tier RPC plans rate-limit bursts; retry a couple of times with a short backoff.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const rpc = await heliusRpc("getTransaction", [
          row.signature,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        ]);
        const parsed = parseTransaction(rpc, address);
        if (parsed) return parsed;
      } catch {
        // fall through to retry
      }
      await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
    }
    return null;
  });

  const tradedMints = txs.flatMap((tx) => tx?.mintsTouched ?? []);
  const allMints = [...new Set([...accounts.map((a) => a.mint), ...tradedMints])];
  const nonEmpty = [...new Set(accounts.filter((a) => a.rawAmount !== "0").map((a) => a.mint))];
  const mints = await mintInfo(allMints, nonEmpty);

  const { delegates, spam, empty } = classifyAccounts(accounts, mints);
  const symbols = new Map([...mints].map(([mint, info]) => [mint, info.symbol]));
  const stats = computeStats({ address, signatures, signatureLimit: XRAY_SIGNATURE_LIMIT, txs, symbols });
  const score = gradeWallet({ delegates: delegates.length, spam: spam.length, empty: empty.length });

  return {
    address,
    generatedAt: Date.now(),
    score,
    tokenAccounts: accounts.length,
    delegates,
    spam,
    empty,
    emptyRentSol: empty.reduce((sum, row) => sum + row.rentSol, 0),
    stats,
    disclaimer: XRAY_DISCLAIMER,
  };
}

export async function loadXray(address: string): Promise<XrayReport> {
  const now = Date.now();
  const cached = cache.get(address);
  if (cached && now - cached.at < XRAY_TTL_MS) return cached.value;
  if (!heliusApiKey()) throw new Error("HELIUS_UNAVAILABLE");
  const pending = inflight.get(address);
  if (pending) return pending;
  const job = build(address)
    .then((report) => {
      if (cache.size > 500) {
        for (const [key, entry] of cache) if (now - entry.at >= XRAY_TTL_MS) cache.delete(key);
      }
      cache.set(address, { at: Date.now(), value: report });
      return report;
    })
    .finally(() => inflight.delete(address));
  inflight.set(address, job);
  return job;
}

export function clearXrayCache(): void {
  cache.clear();
  inflight.clear();
}
