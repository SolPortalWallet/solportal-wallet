// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The Market tab's one shared TON balance read (Joe, 2026-12-15: Market
 * first showed dashes because only Home ever read balances). There is no
 * single GRAM-plus-jettons endpoint, and TON X-ray is not it — it drops
 * zero balances, so it can never prove a row's 0. A mount therefore
 * reuses Home's own three reads, exactly once each and never one per
 * coin: the GRAM chain balance and USDT's contract read together, then
 * Home's 1,100 ms pacing past anonymous Toncenter's ~1 rps window, then
 * the one jettons answer whose complete wallets page proves every other
 * pin, zeros included. USDT stays contract-only; an indexer USDT key is
 * dropped, never merged.
 *
 * A complete same-wallet snapshot (market.ts) is reused with no read at
 * all. Only an enabled, unlocked mount with a missing or partial
 * snapshot reads, one attempt per wallet per mount however it fails —
 * no polling, no retry loop, no per-row read — and a lock clears the
 * attempts so the next unlock may try again. The TON address comes from
 * the lazy mainnet chunk only, for the session wallet this mount was
 * handed, phrase wallets only ("ok"); locked, private-key, switched and
 * aborted reads prove nothing. Every progressive commit rechecks the
 * abort signal, the read sequence and the session wallet, then merges
 * over the snapshot the mount started with (a fresh 0 wins, a failure
 * keeps a proven part) into both the shared snapshot and local state.
 * Display only: the quote tap still re-reads both balances before
 * anything can sign.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { fetchUsdtWallet } from "@/lib/vela/ton-jetton-client";
import { fetchTonJettons } from "@/lib/vela/ton-jettons-client";
import { MARKET_JETTONS } from "@/lib/vela/mainnet-core";
import {
  forgetProvenTonBalances, mergeTonMarketBalances, provenTonBalances,
  rememberProvenTonBalances, tonMarketBalancesNeedRead,
  type PinnedMarketHoldings, type ProvenTonBalances,
} from "@/lib/telegram/market";

/** Home's jettons pacing (ton-jettons-section.tsx): clear the ~1 rps keyless window first. */
export const MARKET_JETTONS_PACING_MS = 1_100;

export type MarketTonBalanceDeps = {
  fetchChainBalance?: typeof fetchChainBalance;
  fetchUsdtWallet?: typeof fetchUsdtWallet;
  fetchTonJettons?: typeof fetchTonJettons;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Home's three reads for one TON address, each called exactly once (an
 * abort before a stage skips it), proving parts progressively:
 * `onProven` gets the cumulative valid parts as GRAM, USDT and finally
 * the jettons answer settle, so rows fill in without waiting for the
 * slowest read. A failed, junk or missing part simply never appears —
 * never a manufactured zero — and one part failing never poisons the
 * others. Injectable so tests count calls without a network.
 */
export async function loadMarketTonBalances(
  ton: string,
  signal: AbortSignal,
  onProven: (fresh: ProvenTonBalances) => void,
  deps: MarketTonBalanceDeps = {},
): Promise<void> {
  if (signal.aborted) return;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fresh: ProvenTonBalances = { gramBalance: null, holdings: {} };
  const emit = () => {
    if (!signal.aborted) onProven({ gramBalance: fresh.gramBalance, holdings: { ...fresh.holdings } });
  };
  // GRAM and USDT together, as Home reads them; each proves on its own.
  await Promise.all([
    (async () => {
      const value = await (deps.fetchChainBalance ?? fetchChainBalance)("ton", ton, signal).catch(() => null);
      if (signal.aborted) return;
      const proven = mergeTonMarketBalances(null, { gramBalance: value });
      if (proven.gramBalance !== null) { fresh.gramBalance = proven.gramBalance; emit(); }
    })(),
    (async () => {
      const wallet = await (deps.fetchUsdtWallet ?? fetchUsdtWallet)(ton).catch(() => null);
      if (signal.aborted || !wallet) return;
      const proven = mergeTonMarketBalances(null, { holdings: { usdt: wallet.units } });
      if (proven.holdings.usdt !== undefined) { fresh.holdings.usdt = proven.holdings.usdt; emit(); }
    })(),
  ]);
  if (signal.aborted) return;
  await sleep(MARKET_JETTONS_PACING_MS);
  if (signal.aborted) return;
  const reply = await (deps.fetchTonJettons ?? fetchTonJettons)(ton, signal).catch(() => null);
  if (signal.aborted || !reply?.pinned) return;
  // Pinned non-USDT ids only: USDT is the contract read above, whatever
  // an indexer answer carried, and merge drops junk and unknown ids.
  const holdings: PinnedMarketHoldings = {};
  for (const entry of MARKET_JETTONS) {
    if (entry.id === "usdt") continue;
    const units = (reply.pinned as PinnedMarketHoldings)[entry.id];
    if (units !== undefined) holdings[entry.id] = units;
  }
  const proven = mergeTonMarketBalances(null, { holdings });
  if (Object.keys(proven.holdings).length) {
    fresh.holdings = { ...fresh.holdings, ...proven.holdings };
    emit();
  }
}

/**
 * Proven TON balances for one Market mount: the shared same-wallet
 * snapshot first, plus the one shared read above only when that snapshot
 * is incomplete. `forget` is the settled-trade door: it clears the
 * shared snapshot and this mount's local copy, but keeps the attempt, so
 * a trade never earns a second automatic read in the same mount — rows
 * read honestly unknown until Home or a fresh mount proves them.
 */
export function useMarketTonBalances({ enabled, wallet, unlocked }: {
  enabled: boolean;
  wallet: string | null | undefined;
  unlocked: boolean;
}): { proven: ProvenTonBalances | null; forget: () => void } {
  const [local, setLocal] = useState<{ wallet: string; proven: ProvenTonBalances | null } | null>(null);
  const attempts = useRef(new Set<string>());
  const sequence = useRef(0);
  // Snapshot first, same wallet while unlocked only (a lock clears it).
  const snapshot = enabled ? provenTonBalances(wallet, unlocked) : null;

  useEffect(() => {
    if (!unlocked) {
      attempts.current.clear();
      sequence.current++;
      setLocal(null);
      return;
    }
    if (!enabled || !wallet) return;
    const base = provenTonBalances(wallet, true);
    if (!tonMarketBalancesNeedRead(base) || attempts.current.has(wallet)) return;
    attempts.current.add(wallet);
    const ctrl = new AbortController();
    const id = ++sequence.current;
    void (async () => {
      try {
        // Dynamic only: key-handling code stays out of the startup graph.
        const mainnet = await loadMainnet();
        const sameWallet = () => mainnet.getSession()?.publicKey.toBase58() === wallet;
        const live = () => !ctrl.signal.aborted && sequence.current === id && sameWallet();
        if (!live()) return;
        const multi = await mainnet.getMultichainAddresses();
        if (!live() || multi.kind !== "ok") return;
        await loadMarketTonBalances(multi.addresses.ton, ctrl.signal, (fresh) => {
          // Rechecked before every commit: a lock, switch, unmount or
          // newer read since this one started proves nothing here.
          if (!live()) return;
          const merged = mergeTonMarketBalances(base, fresh);
          rememberProvenTonBalances({ wallet, unlocked: true, gramBalance: merged.gramBalance, holdings: merged.holdings });
          setLocal({ wallet, proven: merged });
        });
      } catch {
        // Unavailable stays a dash; the one attempt is spent either way.
      }
    })();
    // Abort alone retires this read; the sequence covers lock, forget and
    // a newer attempt, each of which moves it past this id.
    return () => ctrl.abort();
  }, [enabled, wallet, unlocked]);

  const forget = useCallback(() => {
    // A read still in flight started before the trade; it must not commit
    // pre-trade digits over the cleared snapshot. The attempt stays spent.
    sequence.current++;
    forgetProvenTonBalances();
    setLocal(wallet ? { wallet, proven: null } : null);
  }, [wallet]);

  const proven = !enabled || !unlocked || !wallet ? null
    : local?.wallet === wallet ? local.proven : snapshot;
  return { proven, forget };
}
