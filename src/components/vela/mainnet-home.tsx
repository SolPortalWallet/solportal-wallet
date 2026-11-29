import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  Copy,
  Flame,
  RefreshCw,
} from "lucide-react";
import { formatSol } from "@/lib/vela/mainnet-core";
import { formatAmt, formatUsd, shortAddr } from "@/lib/vela/format";
import { writePreference, type WalletNetworkState } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { useMainnetHoldings } from "@/lib/vela/use-mainnet-holdings";
import { useTokenMeta } from "@/lib/vela/use-token-meta";
import { SectionLabel, TokenMark } from "@/components/vela/ui";
import { Engraved, MainnetBadge, NetworkPill } from "@/components/vela/mainnet-ui";
import { IncineratorCard } from "@/components/vela/incinerator-card";
import { HomeBanners } from "@/components/vela/explore-banners";

const GOLD = "#e0b86a";

/**
 * Home while the Mainnet Wallet is active: its real SOL balance and tokens (read-only, from the
 * address; no key needed), shortcuts into the wallet, Swap and the Incinerator. Signing still
 * happens only inside those screens. The pill switches Home back to the sandbox.
 */
export function MainnetHome({ net }: { net: WalletNetworkState }) {
  const address = net.mainnetAddress!;
  const setMore = useVela((state) => state.setMore);
  const openSwap = useVela((state) => state.openSwap);
  const setToast = useVela((state) => state.setToast);
  const { solLamports, tokens, loading, error, refresh } = useMainnetHoldings(address);
  const held = tokens.filter((t) => t.amountRaw !== "0");
  const meta = useTokenMeta(held.map((t) => t.mint));

  function copy() {
    navigator.clipboard?.writeText(address).then(
      () => setToast("Mainnet address copied"),
      () => setToast("Couldn't copy the address"),
    );
  }

  const actions = [
    { label: "Send", icon: ArrowUpRight, run: () => setMore("mainnet") },
    { label: "Receive", icon: ArrowDownLeft, run: () => setMore("mainnet") },
    {
      label: "Swap",
      icon: ArrowLeftRight,
      run: () => {
        writePreference("mainnet");
        openSwap();
      },
    },
    {
      label: "Incinerator",
      icon: Flame,
      run: () => {
        writePreference("mainnet");
        setMore("incinerator");
      },
    },
  ];

  return (
    <div className="px-5 pt-5 pb-6">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>Home</SectionLabel>
        <NetworkPill network={net.network} onChange={net.setNetwork} />
      </div>

      <Engraved className="mt-3">
        <div className="flex items-center justify-between">
          <MainnetBadge label="Mainnet" />
          <button
            type="button"
            aria-label="Refresh balance"
            disabled={loading}
            onClick={() => void refresh()}
            className="grid size-9 place-items-center rounded-full border border-[#e0b86a]/30 text-[#e0b86a] disabled:opacity-50"
          >
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden />
          </button>
        </div>
        <p className="mt-2 text-3xl font-semibold tabular-nums">
          {solLamports === null ? (loading ? "…" : "—") : `${formatSol(solLamports)} SOL`}
        </p>
        <button
          type="button"
          onClick={copy}
          className="mt-1 flex items-center gap-1.5 font-mono text-xs text-muted active:text-fg"
        >
          {net.walletCount > 1 && net.mainnetName ? <span className="font-sans font-medium text-fg/80">{net.mainnetName} ·</span> : null}
          {shortAddr(address)} <Copy className="size-3" aria-hidden />
        </button>
        {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
        <button
          type="button"
          onClick={() => setMore("mainnet")}
          className="mt-3 flex w-full items-center justify-between rounded-control border border-[#e0b86a]/40 px-3 py-2 text-left text-sm"
        >
          <span className="font-medium">Open Mainnet Wallet</span>
          <ChevronRight className="size-4 shrink-0" style={{ color: GOLD }} aria-hidden />
        </button>
      </Engraved>

      <div className="mt-4 grid grid-cols-4 gap-2">
        {actions.map((a) => {
          const Icon = a.icon;
          return (
            <button
              key={a.label}
              type="button"
              onClick={a.run}
              className="flex flex-col items-center gap-1.5 rounded-control border border-[#e0b86a]/30 bg-surface py-3 text-xs font-medium active:scale-95"
            >
              <Icon className="size-4" style={{ color: GOLD }} aria-hidden />
              {a.label}
            </button>
          );
        })}
      </div>

      <div className="mt-6">
        <SectionLabel>Tokens</SectionLabel>
        {loading && held.length === 0 ? (
          <p className="mt-3 text-sm text-muted">Loading…</p>
        ) : held.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No tokens yet. Swap SOL for a token and it shows up here.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-line rounded-control border border-line">
            {held.map((t) => {
              const m = meta[t.mint];
              const symbol = m?.symbol ?? `${t.mint.slice(0, 4)}…`;
              return (
                <li key={t.account} className="flex items-center gap-3 px-3 py-2.5">
                  <TokenMark small symbol={symbol} src={m?.icon ?? null} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{symbol}</p>
                    <p className="truncate text-[11px] text-muted">
                      {m?.name ?? shortAddr(t.mint)}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm tabular-nums">
                      {formatAmt(t.uiAmount, t.uiAmount >= 1000 ? 2 : 6)}
                    </p>
                    {m?.priceUsd ? (
                      <p className="text-[11px] text-muted tabular-nums">
                        {formatUsd(t.uiAmount * m.priceUsd)}
                      </p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <HomeBanners />

      <IncineratorCard />
    </div>
  );
}
