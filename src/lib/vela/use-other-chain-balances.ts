// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import type { MultichainResult } from "@/lib/vela/mainnet";
import {
  MAINNET_OTHER_CHAINS,
  mergeOtherChainAmounts,
  NO_OTHER_CHAIN_AMOUNTS,
  parseChainAmount,
  type OtherChainAmounts,
  type OtherChainId,
} from "@/lib/vela/mainnet-portfolio";

export type OtherChainBalances = {
  /** Where the addresses stand: null while deriving, "no-phrase" for private-key wallets. */
  status: MultichainResult["kind"] | null;
  /** Native balances in whole coins; null when unknown (no phrase, locked, loading or the read failed). */
  amounts: OtherChainAmounts;
  /** True while the current wallet's balances are still being read. */
  loading: boolean;
};

/** Which derived address each Home coin is read from: one EVM address serves ETH, BNB Chain and Base. */
const ADDRESS_OF: Record<OtherChainId, "evm" | "btc" | "ton"> = { eth: "evm", bsc: "evm", base: "evm", btc: "btc", ton: "ton" };

/**
 * Read-only native balances (ETH, BNB, Base ETH, BTC, GRAM) of the unlocked recovery-phrase
 * wallet's own addresses, for mainnet Home. Re-reads when `refreshKey` changes (the Home refresh
 * button). Private-key wallets get no addresses; a wallet switch clears the previous wallet's
 * balances instead of showing them for the new one.
 */
export function useOtherChainBalances(solAddress: string, refreshKey: number): OtherChainBalances {
  const multi = useLazyMultichainAddresses(solAddress);
  const addresses = multi?.kind === "ok" ? multi.addresses : null;
  const addrKey = addresses ? `${addresses.evm}|${addresses.btc}|${addresses.ton}` : "";
  const key = `${addrKey}|${refreshKey}`;
  const [state, setState] = useState<{ key: string; amounts: OtherChainAmounts } | null>(null);

  useEffect(() => {
    if (!addresses) return;
    const ctrl = new AbortController();
    void Promise.all(MAINNET_OTHER_CHAINS.map((coin) => fetchChainBalance(coin.chain, addresses[ADDRESS_OF[coin.chain]], ctrl.signal))).then((values) => {
      if (ctrl.signal.aborted) return;
      const fresh = { ...NO_OTHER_CHAIN_AMOUNTS };
      MAINNET_OTHER_CHAINS.forEach((coin, i) => {
        fresh[coin.chain] = parseChainAmount(values[i] ?? null);
      });
      setState((prev) => {
        // A failed re-read keeps the last good amount for the same addresses rather than flashing "—".
        const sameAddresses = Boolean(prev && addrKey && prev.key.startsWith(`${addrKey}|`));
        return { key, amounts: mergeOtherChainAmounts(prev?.amounts ?? null, sameAddresses, fresh) };
      });
    });
    return () => ctrl.abort();
    // addresses is rebuilt only when the derived set changes; addrKey is its content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addrKey, key]);

  const current = state && addrKey && state.key.startsWith(`${addrKey}|`) ? state : null;
  return {
    status: multi?.kind ?? null,
    amounts: current ? current.amounts : NO_OTHER_CHAIN_AMOUNTS,
    loading: multi?.kind === "ok" && (!current || current.key !== key),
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
