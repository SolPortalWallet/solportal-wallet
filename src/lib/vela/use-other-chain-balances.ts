// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import type { MultichainResult } from "@/lib/vela/mainnet";
import {
  MAINNET_OTHER_CHAINS,
  mergeEvidencedHolds,
  mergeEvidencedTokenHolds,
  NO_EVIDENCED_HOLDS,
  NO_EVIDENCED_TOKEN_HOLDS,
  NO_OTHER_CHAIN_AMOUNTS,
  parseChainAmount,
  type EvidencedHolds,
  type EvidencedTokenHolds,
  type OtherChainAmounts,
  type OtherChainId,
} from "@/lib/vela/mainnet-portfolio";
import { OTHER_ECOSYSTEM_COINS, type OtherEcosystemCoin, type OtherEcosystemCoinId } from "@/lib/vela/other-ecosystem-registry";

export type OtherChainBalances = {
  /** Where the addresses stand: null while deriving, "no-phrase" for private-key wallets. */
  status: MultichainResult["kind"] | null;
  /** Native balances in whole coins; null when unknown (no phrase, locked, loading or the read failed). */
  amounts: OtherChainAmounts;
  /**
   * Chains this session has seen held (>0) by this exact wallet. The big four always list;
   * this evidence only decides whether a failed read gets the "couldn't read" note.
   * Cleared on wallet switch and on lock (no derived addresses, no evidence).
   */
  evidenced: EvidencedHolds;
  /** Pinned registry token balances (USDC/USDT Ethereum); null = unknown, never fake 0 in state. */
  tokenAmounts: Record<OtherEcosystemCoinId, number | null>;
  /** Registry coins this session has seen held (>0) by this exact wallet; gates unknown Home rows. */
  tokenEvidenced: EvidencedTokenHolds;
  /** True while the current wallet's balances are still being read. */
  loading: boolean;
};

/** Which derived address each Home coin is read from: one EVM address serves ETH and BNB Chain. */
const ADDRESS_OF: Record<OtherChainId, "evm" | "btc" | "ton"> = { eth: "evm", bsc: "evm", btc: "btc", ton: "ton" };

/** One bounded retry for chains whose first read came back unknown, so a brief blip does not hide a held coin. */
const RETRY_DELAY_MS = 1_000;

/**
 * Read-only native balances (ETH, BNB, BTC, GRAM) of the unlocked recovery-phrase
 * wallet's own addresses, for mainnet Home. Re-reads when `refreshKey` changes (the Home refresh
 * button). Private-key wallets get no addresses; a wallet switch clears the previous wallet's
 * balances and evidenced holds instead of showing them for the new one. A failed re-read is
 * unknown (null in state; mainnet Home displays the 0 placeholder), never a stale amount.
 */
export function useOtherChainBalances(solAddress: string, refreshKey: number, enabled = true): OtherChainBalances {
  const multi = useLazyMultichainAddresses(enabled ? solAddress : "");
  const addresses = enabled && multi?.kind === "ok" ? multi.addresses : null;
  const addrKey = addresses ? `${addresses.evm}|${addresses.btc}|${addresses.btcChange}|${addresses.ton}` : "";
  const key = `${addrKey}|${refreshKey}`;
  const [state, setState] = useState<{ key: string; amounts: OtherChainAmounts; tokenAmounts: Record<OtherEcosystemCoinId, number | null>; evidenced: EvidencedHolds; tokenEvidenced: EvidencedTokenHolds; settled: boolean } | null>(null);

  // Lock / no-phrase / wallet switch DROPS the stored amounts+evidence, not just masks them:
  // unlocking or switching back must re-earn evidence from a fresh known >0 read, never
  // resurrect a pre-lock hold. A refresh of the same addresses keeps it (addrKey unchanged).
  useEffect(() => {
    if (state && (!addrKey || !state.key.startsWith(`${addrKey}|`))) setState(null);
  }, [addrKey, state]);

  useEffect(() => {
    if (!addresses) return;
    const ctrl = new AbortController();
    const read = async (chains: typeof MAINNET_OTHER_CHAINS) => {
      const values = await Promise.all(chains.map(async (coin) => {
        if (coin.chain === "btc") {
          // External + BIP84 change, so change from a send never vanishes from Home.
          const [a, b] = await Promise.all([
            fetchChainBalance("btc", addresses.btc, ctrl.signal),
            fetchChainBalance("btc", addresses.btcChange, ctrl.signal),
          ]);
          return a !== null && b !== null ? String(Number(a) + Number(b)) : null;
        }
        return fetchChainBalance(coin.chain, addresses[ADDRESS_OF[coin.chain]], ctrl.signal);
      }));
      const out = { ...NO_OTHER_CHAIN_AMOUNTS };
      chains.forEach((coin, i) => {
        out[coin.chain] = parseChainAmount(values[i] ?? null);
      });
      return out;
    };
    const readTokens = async (coins: readonly OtherEcosystemCoin[]) => {
      const values = await Promise.all(coins.map((coin) => fetchChainBalance(coin.chain, addresses.evm, ctrl.signal, coin.id)));
      const out = {} as Record<OtherEcosystemCoinId, number | null>;
      coins.forEach((coin, i) => { out[coin.id] = parseChainAmount(values[i] ?? null); });
      return out;
    };
    const publish = (amounts: OtherChainAmounts, tokenAmounts: Record<OtherEcosystemCoinId, number | null>, settled: boolean) =>
      setState((prev) => {
        const sameAddresses = Boolean(prev && addrKey && prev.key.startsWith(`${addrKey}|`));
        return { key, amounts, tokenAmounts, settled, evidenced: mergeEvidencedHolds(sameAddresses ? prev!.evidenced : null, sameAddresses, amounts), tokenEvidenced: mergeEvidencedTokenHolds(sameAddresses ? prev!.tokenEvidenced : null, sameAddresses, tokenAmounts) };
      });
    void (async () => {
      const [fresh, freshTokens] = await Promise.all([read(MAINNET_OTHER_CHAINS), readTokens(OTHER_ECOSYSTEM_COINS)]);
      if (ctrl.signal.aborted) return;
      // Publish known rows immediately: the bounded retry for unknown legs must not delay
      // a coin already read as held (or already known 0) behind the retry delay + re-read.
      // Registry tokens retry too — before, only native chains did, so a token leg that
      // blipped (or hit the per-IP budget mid-burst) stayed "Couldn't read" until refresh
      // even when its native chain recovered on the retry (Joe's phone, 2027-01-02).
      const unknown = MAINNET_OTHER_CHAINS.filter((coin) => fresh[coin.chain] === null);
      const unknownTokens = OTHER_ECOSYSTEM_COINS.filter((coin) => freshTokens[coin.id] === null);
      publish(fresh, freshTokens, unknown.length === 0 && unknownTokens.length === 0);
      if (unknown.length > 0 || unknownTokens.length > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, RETRY_DELAY_MS);
          ctrl.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
        });
        if (ctrl.signal.aborted) return;
        const [retry, retryTokens] = await Promise.all([read(unknown), readTokens(unknownTokens)]);
        if (ctrl.signal.aborted) return;
        const merged = { ...fresh };
        for (const coin of unknown) merged[coin.chain] = retry[coin.chain];
        publish(merged, { ...freshTokens, ...retryTokens }, true);
      }
    })();
    return () => ctrl.abort();
    // addresses is rebuilt only when the derived set changes; addrKey is its content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addrKey, key]);

  const current = state && addrKey && state.key.startsWith(`${addrKey}|`) ? state : null;
  return {
    status: multi?.kind ?? null,
    amounts: current ? current.amounts : NO_OTHER_CHAIN_AMOUNTS,
    tokenAmounts: current ? current.tokenAmounts : Object.fromEntries(OTHER_ECOSYSTEM_COINS.map((coin) => [coin.id, null])) as Record<OtherEcosystemCoinId, number | null>,
    evidenced: current ? current.evidenced : NO_EVIDENCED_HOLDS,
    tokenEvidenced: current ? current.tokenEvidenced : NO_EVIDENCED_TOKEN_HOLDS,
    loading: multi?.kind === "ok" && (!current || current.key !== key || !current.settled),
  };
}

/**
 * useMultichainAddresses, but reaching the mainnet module through its lazy chunk: Home is on the startup
 * graph, which must never statically import key-handling code (scripts/key-bundle.test.mjs).
 */
function useLazyMultichainAddresses(solAddress: string): MultichainResult | null {
  const [state, setState] = useState<{ sol: string; result: MultichainResult } | null>(null);
  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    void loadMainnet().then(
      (mainnet) => {
        if (!live) return;
        const run = () =>
          void mainnet.getMultichainAddresses().then(
            (result) => live && setState({ sol: solAddress, result }),
            () => live && setState({ sol: solAddress, result: { kind: "locked" } }),
          );
        run();
        off = mainnet.onSessionChange(run);
      },
      () => live && setState({ sol: solAddress, result: { kind: "locked" } }),
    );
    return () => {
      live = false;
      off?.();
    };
  }, [solAddress]);
  return state && state.sol === solAddress ? state.result : null;
}
