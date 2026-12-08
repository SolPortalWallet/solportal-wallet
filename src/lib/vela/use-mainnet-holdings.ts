// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useState } from "react";
import type { MainnetTokenAccount } from "@/lib/vela/mainnet";
import { loadMainnet, mainnetErrText } from "@/lib/vela/mainnet-lazy";

export type MainnetHoldings = {
  solLamports: number | null;
  tokens: MainnetTokenAccount[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
};

/** SOL balance and SPL / Token-2022 accounts of the Mainnet Wallet, through /api/rpc. Null address = idle. */
export function useMainnetHoldings(address: string | null): MainnetHoldings {
  const [solLamports, setSol] = useState<number | null>(null);
  const [tokens, setTokens] = useState<MainnetTokenAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!address) return;
    setLoading(true);
    setError(null);
    try {
      const m = await loadMainnet();
      // One batched request (balance + both token programs) instead of three separate calls:
      // Home fires this on load, and the burst is what trips Helius's per-second limit.
      const holdings = await m.getHoldings(address);
      setSol(holdings.solLamports);
      setTokens(holdings.tokens);
    } catch (e) {
      setError(await mainnetErrText(e));
    } finally {
      setLoading(false);
    }
  }, [address]);

  useEffect(() => {
    setSol(null);
    setTokens([]);
    if (address) void refresh();
  }, [address, refresh]);

  return { solLamports, tokens, loading, error, refresh };
}
