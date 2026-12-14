// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useRef, useState } from "react";
import type { MainnetTokenAccount } from "@/lib/vela/mainnet";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";
import { createHoldingsCache } from "@/lib/vela/holdings-cache";

export type MainnetHoldings = {
  /** The address this snapshot was read for, or null when there is none for the current address. */
  address: string | null;
  solLamports: number | null;
  tokens: MainnetTokenAccount[];
  /** Raw-reply-proven complete token list (see getHoldings); false proves no sum and no zero. */
  tokensComplete: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
};

type Snapshot = Omit<MainnetHoldings, "refresh">;
type Read = { solLamports: number; tokens: MainnetTokenAccount[]; tokensComplete: boolean };
const shared = createHoldingsCache<Read>();
const IDLE: Snapshot = { address: null, solLamports: null, tokens: [], tokensComplete: false, loading: false, error: null };

/**
 * SOL balance and SPL / Token-2022 accounts of the Mainnet Wallet, through /api/rpc. Null address = idle.
 * The snapshot is bound to the address it was read for: a wallet switch
 * renders empty (loading) at once, never the last wallet's digits, and a
 * sequence guard drops any late answer a newer read or a switch replaced.
 */
export function useMainnetHoldings(address: string | null): MainnetHoldings {
  const [snapshot, setSnapshot] = useState<Snapshot>(IDLE);
  const seq = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      if (!address) return;
      const id = ++seq.current;
      // A recent proven read of this exact wallet (Home, a minute ago)
      // renders at once instead of dashes under a fresh spinner.
      const cached = force ? null : shared.fresh(address);
      if (cached) {
        setSnapshot({ address, ...cached, loading: false, error: null });
        return;
      }
      // A re-read of the same wallet keeps its digits under the spinner; a
      // different wallet starts from nothing.
      setSnapshot((prev) => (prev.address === address ? { ...prev, loading: true, error: null } : { ...IDLE, address, loading: true }));
      try {
        const holdings = await shared.load(
          address,
          async () => {
            const m = await loadMainnet();
            // One batched request (balance + both token programs): Home
            // fires this on load, and the burst trips Helius's limit.
            return m.getHoldings(address);
          },
          force,
        );
        if (seq.current !== id) return;
        setSnapshot({ address, solLamports: holdings.solLamports, tokens: holdings.tokens, tokensComplete: holdings.tokensComplete, loading: false, error: null });
      } catch (e) {
        const error = await mainnetErrText(e);
        if (seq.current !== id) return;
        setSnapshot((prev) => (prev.address === address ? { ...prev, loading: false, error } : { ...IDLE, address, error }));
      }
    },
    [address],
  );
  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    if (address) void load(false);
    // Switching or leaving invalidates whatever is still in flight.
    return () => {
      seq.current += 1;
    };
  }, [address, load]);

  const bound = address !== null && snapshot.address === address;
  return { ...(bound ? snapshot : { ...IDLE, loading: address !== null }), refresh };
}
