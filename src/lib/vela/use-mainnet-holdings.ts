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
      const [bal, list] = await Promise.all([m.getBalanceLamports(address), m.getTokenAccounts(address)]);
      setSol(bal);
      setTokens(list);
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
