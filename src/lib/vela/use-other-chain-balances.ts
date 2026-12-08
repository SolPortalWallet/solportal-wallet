// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { loadMainnet } from "@/lib/vela/mainnet-lazy";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import type { MultichainResult } from "@/lib/vela/mainnet";
import { parseChainAmount, type OtherChainId } from "@/lib/vela/mainnet-portfolio";

export type OtherChainBalances = {
  /** Where the addresses stand: null while deriving, "no-phrase" for private-key wallets. */
  status: MultichainResult["kind"] | null;
  /** Native balances in whole coins; null when unknown (no phrase, locked, loading or the read failed). */
  amounts: Record<OtherChainId, number | null>;
};

const NONE: Record<OtherChainId, number | null> = { eth: null, btc: null };

/**
 * Read-only ETH and BTC balances of the unlocked recovery-phrase wallet's own addresses, for mainnet Home.
 * Re-reads when `refreshKey` changes (the Home refresh button). Private-key wallets get no addresses.
 */
export function useOtherChainBalances(solAddress: string, refreshKey: number): OtherChainBalances {
  const multi = useLazyMultichainAddresses(solAddress);
  const evm = multi?.kind === "ok" ? multi.addresses.evm : null;
  const btc = multi?.kind === "ok" ? multi.addresses.btc : null;
  const key = `${evm ?? ""}|${btc ?? ""}|${refreshKey}`;
  const [state, setState] = useState<{ key: string; amounts: Record<OtherChainId, number | null> } | null>(null);

  useEffect(() => {
    if (!evm || !btc) return;
    const ctrl = new AbortController();
    void Promise.all([fetchChainBalance("eth", evm, ctrl.signal), fetchChainBalance("btc", btc, ctrl.signal)]).then(([eth, bit]) => {
      if (ctrl.signal.aborted) return;
      setState((prev) => {
        // A failed re-read keeps the last good amount for the same addresses rather than flashing "—".
        const same = prev && prev.key.split("|").slice(0, 2).join("|") === `${evm}|${btc}`;
        return {
          key,
          amounts: {
            eth: parseChainAmount(eth) ?? (same ? prev!.amounts.eth : null),
            btc: parseChainAmount(bit) ?? (same ? prev!.amounts.btc : null),
          },
        };
      });
    });
    return () => ctrl.abort();
  }, [evm, btc, key]);

  const sameAddresses = state && evm && btc && state.key.startsWith(`${evm}|${btc}|`);
  return { status: multi?.kind ?? null, amounts: sameAddresses ? state.amounts : NONE };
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
