// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import type { MultichainResult } from "@/lib/vela/mainnet";
import {
  MAINNET_OTHER_CHAINS,
  mergeEvidencedHolds,
  NO_EVIDENCED_HOLDS,
  NO_OTHER_CHAIN_AMOUNTS,
  parseChainAmount,
  type EvidencedHolds,
  type OtherChainAmounts,
  type OtherChainId,
} from "@/lib/vela/mainnet-portfolio";

export type OtherChainBalances = {
  /** Where the addresses stand: null while deriving, "no-phrase" for private-key wallets. */
  status: MultichainResult["kind"] | null;
  /** Native balances in whole coins; null when unknown (no phrase, locked, loading or the read failed). */
  amounts: OtherChainAmounts;
  /**
   * Chains this session has seen held (>0) by this exact wallet. Home is held-only: an unknown
   * balance keeps its row (shown as —) only with this evidence; without it no row is invented.
   * Cleared on wallet switch and on lock (no derived addresses, no evidence, no rows).
   */
  evidenced: EvidencedHolds;
  /** True while the current wallet's balances are still being read. */
  loading: boolean;
};

/** Which derived address each Home coin is read from: one EVM address serves ETH, BNB Chain and Base. */
const ADDRESS_OF: Record<OtherChainId, "evm" | "btc" | "ton"> = { eth: "evm", bsc: "evm", base: "evm", btc: "btc", ton: "ton" };

/** One bounded retry for chains whose first read came back unknown, so a brief blip does not hide a held coin. */
const RETRY_DELAY_MS = 1_000;

/**
 * Read-only native balances (ETH, BNB, Base ETH, BTC, GRAM) of the unlocked recovery-phrase
 * wallet's own addresses, for mainnet Home. Re-reads when `refreshKey` changes (the Home refresh
 * button). Private-key wallets get no addresses; a wallet switch clears the previous wallet's
 * balances and evidenced holds instead of showing them for the new one. A failed re-read is
 * unknown (null, shown as — on an evidenced row), never a stale amount and never a fake 0.
 */
export function useOtherChainBalances(solAddress: string, refreshKey: number): OtherChainBalances {
  const multi = useLazyMultichainAddresses(solAddress);
  const addresses = multi?.kind === "ok" ? multi.addresses : null;
  const addrKey = addresses ? `${addresses.evm}|${addresses.btc}|${addresses.ton}` : "";
  const key = `${addrKey}|${refreshKey}`;
  const [state, setState] = useState<{ key: string; amounts: OtherChainAmounts; evidenced: EvidencedHolds; settled: boolean } | null>(null);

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
      const values = await Promise.all(chains.map((coin) => fetchChainBalance(coin.chain, addresses[ADDRESS_OF[coin.chain]], ctrl.signal)));
      const out = { ...NO_OTHER_CHAIN_AMOUNTS };
      chains.forEach((coin, i) => {
        out[coin.chain] = parseChainAmount(values[i] ?? null);
      });
      return out;
    };
    const publish = (amounts: OtherChainAmounts, settled: boolean) =>
      setState((prev) => {
        const sameAddresses = Boolean(prev && addrKey && prev.key.startsWith(`${addrKey}|`));
        return { key, amounts, settled, evidenced: mergeEvidencedHolds(sameAddresses ? prev!.evidenced : null, sameAddresses, amounts) };
      });
    void (async () => {
      const fresh = await read(MAINNET_OTHER_CHAINS);
      if (ctrl.signal.aborted) return;
      // Publish known rows immediately: the bounded retry for unknown chains must not delay
      // a coin already read as held (or already known 0) behind the retry delay + re-read.
      const unknown = MAINNET_OTHER_CHAINS.filter((coin) => fresh[coin.chain] === null);
      publish(fresh, unknown.length === 0);
      if (unknown.length > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, RETRY_DELAY_MS);
          ctrl.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
        });
        if (ctrl.signal.aborted) return;
        const retry = await read(unknown);
        if (ctrl.signal.aborted) return;
        const merged = { ...fresh };
        for (const coin of unknown) merged[coin.chain] = retry[coin.chain];
        publish(merged, true);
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
    evidenced: current ? current.evidenced : NO_EVIDENCED_HOLDS,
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
