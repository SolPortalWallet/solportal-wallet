// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { formatAmt, formatUsd } from "@/lib/vela/format";
import { incineratorFeeBps, type IncineratorItem, type IncineratorPlan } from "@/lib/vela/incinerator";
import { type TxIntent } from "@/lib/vela/provider";
import { priorityFeeSol, useVela } from "@/lib/vela/store";
import { useMarket } from "@/lib/vela/use-market";
import { useIncinerator } from "@/lib/vela/use-incinerator";
import { engravedGoldButton, engravedKicker, engravedSerifTitle, HairlineLabel, medallionRing, TokenMark } from "@/components/vela/ui";
import { TriangleAlert } from "lucide-react";
import { useWalletNetwork, type WalletNetworkState } from "@/lib/vela/network";
import { useTelegramMode } from "@/lib/telegram/mode";
import { NetworkPill } from "@/components/vela/mainnet-ui";
import { MainnetIncinerator } from "@/components/vela/mainnet-incinerator";

export function IncineratorCard(props: { address?: string | null; holdings?: Record<string, number> | null; viewOnly?: boolean }) {
  const net = useWalletNetwork();
  const telegram = useTelegramMode();
  // Telegram: only the Mainnet Wallet's own cleanup, and only once it is read. A watched address,
  // a still-loading vault or no Mainnet Wallet shows nothing, never the Practice card.
  if (telegram && (props.viewOnly || !net.ready || net.network !== "mainnet" || !net.mainnetAddress)) return null;
  // The watched-wallet view stays read-only; the user's own home uses the Mainnet Wallet when it's active.
  if (!props.viewOnly && net.network === "mainnet" && net.mainnetAddress) return <MainnetIncinerator net={net} />;
  return <PracticeIncineratorCard {...props} net={net} />;
}

function PracticeIncineratorCard({
  address,
  holdings,
  viewOnly,
  net,
}: {
  address?: string | null;
  holdings?: Record<string, number> | null;
  viewOnly?: boolean;
  net: WalletNetworkState;
}) {
  const { data, error, loading } = useIncinerator({ address, holdings });
  const setSheet = useVela((state) => state.setSheet);
  const wallet = useVela((state) => state.wallet);
  const priority = useVela((state) => state.priority);
  const market = useMarket();
  const solPrice = market.tokens.SOL?.priceUsd ?? null;
  const plan = data;
  const count = plan?.count ?? 0;
  const feeBps = plan?.feeBps ?? incineratorFeeBps();

  function review() {
    if (!plan || !wallet || viewOnly || count === 0) return;
    const intent: TxIntent = {
      kind: "incinerate",
      origin: "https://solportal.wallet",
      site: "SolPortal Incinerator",
      verified: true,
      title: `Incinerate ${count} token${count === 1 ? "" : "s"}`,
      items: plan.items.map((item) => ({
        mint: item.mint,
        symbol: item.symbol,
        name: item.name,
        amount: item.amount,
        valueUsd: item.valueUsd,
        image: item.image,
        action: item.action,
        rentSol: item.rentSol,
        swapSol: item.swapSol,
      })),
      rentSol: plan.rentSol,
      swapSol: plan.swapSol,
      feeSol: plan.feeSol,
      feeBps: plan.feeBps,
      netSol: plan.netSol,
      feeWallet: plan.feeWallet,
      networkFeeSol: priorityFeeSol(priority),
      effects: [
        { symbol: "SOL", delta: plan.netSol, usd: plan.netSol * (solPrice ?? 0) },
        ...plan.items
          .filter((item) => item.amount > 0)
          .map((item) => ({
            symbol: item.symbol,
            delta: -item.amount,
            usd: -(item.valueUsd ?? 0),
          })),
      ],
      authorities: [],
      warnings: [
        {
          level: "info",
          title: "Simulated — nothing broadcasts",
          detail: "Practice never burns, swaps, or closes real token accounts. No fees are collected.",
        },
        {
          level: "info",
          title: `${(feeBps / 100).toFixed(feeBps % 100 === 0 ? 0 : 1)}% fee on reclaimed SOL`,
          detail: `${formatAmt(plan.feeSol, 6)} SOL of the rent plus swap proceeds would go to the SolPortal cold wallet. Practice does not collect it.`,
        },
      ],
    };
    setSheet({ kind: "sign", intent });
  }

  const feePct = `${(feeBps / 100).toFixed(feeBps % 100 === 0 ? 0 : 1)}%`;
  return (
    <div className="mt-8">
      <div className="flex items-center justify-between gap-2">
        <span className={engravedSerifTitle}>Incinerator</span>
        {net.showPill && !viewOnly ? <NetworkPill network={net.network} onChange={net.setNetwork} /> : null}
      </div>

      {/* Hero: net SOL back is the headline; rent/swaps/fee ledger under it. */}
      <div className="mt-3 overflow-hidden rounded-[24px] border border-[#e0b86a]/45 bg-[radial-gradient(circle_at_85%_0%,rgba(224,184,106,0.22),transparent_45%),linear-gradient(180deg,#211a10,#100e0a_60%)] p-4 shadow-[inset_0_1px_0_rgba(255,248,220,0.2)]">
        <p className={engravedKicker}>{viewOnly ? "Rent + swaps back" : "You'd get back"}</p>
        {loading ? (
          <p className="mt-2 text-sm text-muted">Scanning for dead coins…</p>
        ) : error ? (
          <p className="mt-2 text-sm text-danger">{error}</p>
        ) : plan && count > 0 ? (
          <>
            <p className="mt-1 bg-[linear-gradient(180deg,#f6dc9f,#d9ae5c)] bg-clip-text text-[40px] leading-none font-bold tracking-tight text-transparent tabular-nums">
              ≈{formatAmt(plan.netSol, 6)}
            </p>
            <p className="mt-1.5 text-sm text-fg">
              SOL · from {count} junk account{count === 1 ? "" : "s"}
            </p>
            <p className="text-xs text-muted">
              {plan.dustValueUsd !== null ? `${formatUsd(plan.dustValueUsd)} dust · rent + swaps` : "Dust value unknown · rent + swaps"}
              {plan.live ? " · live quotes" : " · fallback quotes"}
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#e0b86a]/25 pt-3">
              <Ledger label="Rent back" value={formatAmt(plan.rentSol, 6)} />
              <Ledger label="Swaps est." value={formatAmt(plan.swapSol, 6)} />
              <Ledger label={`Fee ${feePct}`} value={`-${formatAmt(plan.feeSol, 6)}`} danger />
            </div>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted">No dead coins. Nothing to clean up here.</p>
        )}
      </div>

      <p className="mt-3 text-sm text-muted">
        Dust under $1, unpriced coins, empty accounts. Swap to SOL when Jupiter has a route; otherwise burn and close the account for rent.
      </p>

      {!loading && !error && plan && count > 0 ? <PlanGroups plan={plan} /> : null}

      <p className="mt-4 flex items-start gap-2 text-sm font-medium text-[#f3e3bd]">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
        {viewOnly ? "View only — nothing burns from here." : "Practice only — nothing broadcasts, fee not collected."}
      </p>
      <button
        type="button"
        disabled={viewOnly || !wallet || loading || !plan || count === 0}
        onClick={review}
        className={`mt-2 flex h-14 w-full items-center justify-center rounded-2xl px-4 text-base whitespace-nowrap ${engravedGoldButton}`}
      >
        {viewOnly
          ? "View only"
          : !wallet
            ? "Create a Practice wallet"
            : !plan || loading
              ? "Scanning…"
              : count === 0
                ? "No dead coins"
                : `Practice incinerate ${count} · ≈${formatAmt(plan.netSol, 6)} SOL`}
      </button>
      {!viewOnly ? (
        <p className="mt-2 text-center text-xs text-muted">
          Simulated · same steps as mainnet, no real money · {feePct} fee on reclaimed SOL shown, not collected
        </p>
      ) : null}
    </div>
  );
}

function Ledger({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="truncate font-mono text-[10px] tracking-[0.18em] text-muted uppercase">{label}</p>
      <p className={`truncate text-sm font-semibold tabular-nums ${danger ? "text-[#ff8a66]" : "text-fg"}`}>{value}</p>
    </div>
  );
}

const GROUP_CAP = 12;

/** Rows grouped the way they settle: swap, burn+close, or empty close-only. */
function PlanGroups({ plan }: { plan: IncineratorPlan }) {
  const groups: Array<{ title: string; tone: "gold" | "danger" | "muted"; pill: string; pillClass: string; items: IncineratorItem[] }> = [
    {
      title: "Swap to SOL",
      tone: "gold",
      pill: "SWAP",
      pillClass: "border-[#e0b86a]/60 text-[#e0b86a]",
      items: plan.items.filter((item) => item.amount > 0 && item.action === "swap"),
    },
    {
      title: "Burn + Close — Gone Forever",
      tone: "danger",
      pill: "BURN",
      pillClass: "border-[#ff6b4a]/60 text-[#ff8a66]",
      items: plan.items.filter((item) => item.amount > 0 && item.action !== "swap"),
    },
    {
      title: "Empty Accounts",
      tone: "muted",
      pill: "CLOSE",
      pillClass: "border-line text-muted",
      items: plan.items.filter((item) => item.amount === 0),
    },
  ];
  let budget = GROUP_CAP;
  const shown = groups.map((group) => {
    const take = Math.max(0, Math.min(group.items.length, budget));
    budget -= take;
    return { ...group, shownItems: group.items.slice(0, take) };
  });
  const hidden = plan.items.length - shown.reduce((n, g) => n + g.shownItems.length, 0);
  return (
    <div>
      {shown.map((group) =>
        group.items.length === 0 ? null : (
          <div key={group.title} className="mt-4">
            <HairlineLabel tone={group.tone}>
              {group.title} · {group.items.length}
            </HairlineLabel>
            <ul className="mt-2 divide-y divide-[#e0b86a]/10 overflow-hidden rounded-[20px] border border-[#e0b86a]/25 bg-[linear-gradient(180deg,rgba(224,184,106,0.06),rgba(224,184,106,0.01)_40%),#14110c]">
              {group.shownItems.map((item) => (
                <li key={item.mint} className="flex items-center gap-3 px-3.5 py-3">
                  <span className={`inline-flex shrink-0 rounded-full ${medallionRing}`}>
                    <TokenMark symbol={item.symbol} src={item.image} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold tracking-wide">{item.symbol}</span>
                    <span className="block truncate text-xs text-muted">
                      {item.amount === 0
                        ? "empty · rent only"
                        : `${formatAmt(item.amount, item.amount >= 1_000 ? 0 : 4)}${item.valueUsd !== null ? ` · ${formatUsd(item.valueUsd)}` : " · no price"}`}
                    </span>
                  </span>
                  <span className={`shrink-0 rounded-full border px-2.5 py-1 font-mono text-[10px] font-bold tracking-[0.14em] ${group.pillClass}`}>{group.pill}</span>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
      {hidden > 0 ? <p className="mt-2 text-xs text-muted">{hidden} more in the review sheet.</p> : null}
    </div>
  );
}
