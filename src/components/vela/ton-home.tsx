// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Copy, ExternalLink, Info, Lock, RefreshCw, WalletCards } from "lucide-react";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { shortAddr } from "@/lib/vela/format";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { fetchChainBalance } from "@/lib/vela/chain-balance-client";
import { fetchTonHistory } from "@/lib/vela/ton-history-client";
import { formatTon, type TonTx } from "@/lib/vela/ton-parse";
import { tonWalletState } from "@/lib/telegram/mode";
import { GhostButton, Overlay, SectionLabel } from "@/components/vela/ui";
import { MainnetUnlock } from "@/components/vela/mainnet-ui";
import { ReceivePanel } from "@/components/vela/mainnet-receive";
import { TonSendPanel } from "@/components/vela/ton-send-panel";

/** Shown when the wallet came from a private key: TON is derived from the recovery phrase. */
export const TON_NO_PHRASE_NOTE =
  "TON needs a wallet made from a recovery phrase. This wallet was imported from a private key, so it has no TON address. Create or import a recovery-phrase wallet to use TON.";

/** The address is derived by SolPortal (m/44'/607'/0', wallet v4R2), which not every TON wallet uses. */
export const TON_OWN_ADDRESS_NOTE =
  "This TON address is SolPortal's own, made from your recovery phrase on this device (wallet v4R2). Tonkeeper or Telegram Wallet may show a different TON address for the same phrase, so receive TON here using the address above.";

/**
 * Home inside Telegram (Telegram mode): TON-first. The wallet's TON address from its recovery
 * phrase, its TON balance, Send (75 TON beta cap), Receive (QR + copy) and recent TON history. Solana is
 * one tap away under Assets (in-app screens only); no Solana dapp, promo or portfolio UI appears here.
 */
export function TonHome() {
  const net = useWalletNetwork();
  const solAddress = net.mainnetAddress ?? "";
  const setMore = useVela((s) => s.setMore);
  const setToast = useVela((s) => s.setToast);
  const multi = useMultichainAddresses(solAddress);
  const state = tonWalletState(multi?.kind);
  const ton = multi?.kind === "ok" ? multi.addresses.ton : null;
  const [refresh, setRefresh] = useState(0);
  const [receiving, setReceiving] = useState(false);
  const [sending, setSending] = useState(false);

  const [balance, setBalance] = useState<{ key: string; value: string | null } | null>(null);
  const [history, setHistory] = useState<{ key: string; txs: TonTx[] | null } | null>(null);
  const key = `${ton}|${refresh}`;
  useEffect(() => {
    if (!ton) return;
    const ctrl = new AbortController();
    const k = `${ton}|${refresh}`;
    void fetchChainBalance("ton", ton, ctrl.signal).then((value) => !ctrl.signal.aborted && setBalance({ key: k, value }));
    void fetchTonHistory(ton, ctrl.signal).then((txs) => !ctrl.signal.aborted && setHistory({ key: k, txs }));
    return () => ctrl.abort();
  }, [ton, refresh]);
  const bal = balance?.key === key ? balance.value : undefined;
  const txs = history?.key === key ? history.txs : undefined;
  const loading = Boolean(ton) && (bal === undefined || txs === undefined);

  function copy() {
    if (!ton) return;
    navigator.clipboard?.writeText(ton).then(
      () => setToast("TON address copied"),
      () => setToast("Couldn't copy the address"),
    );
  }

  return (
    <div className="px-5 pt-5 pb-6" data-testid="ton-home">
      <div className="mb-3 flex items-center justify-between gap-2">
        <SectionLabel>TON wallet</SectionLabel>
        <span className="rounded-full border border-[#5fb4f4]/60 bg-[#5fb4f4]/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-widest text-[#5fb4f4] uppercase">TON</span>
      </div>

      {state === "loading" ? (
        <Card>
          <p className="text-sm text-muted">Making your TON address on this device…</p>
        </Card>
      ) : state === "no-phrase" ? (
        <Card>
          <p className="text-sm text-pretty text-fg" data-testid="ton-no-phrase">{TON_NO_PHRASE_NOTE}</p>
          <GhostButton className="mt-3 w-full" onClick={() => setMore("mainnet")}>
            Manage wallets
          </GhostButton>
        </Card>
      ) : state === "locked" ? (
        <>
          <p className="flex items-center gap-2 text-sm text-fg">
            <Lock className="size-4 shrink-0" aria-hidden /> Unlock your wallet to show its TON address and balance.
          </p>
          {/* The one unlock, on the spot: no detour through the Solana wallet page. The page
              variant names no Solana address. */}
          <MainnetUnlock variant="page" purpose="show your TON wallet" />
        </>
      ) : (
        <>
          <Card>
            <p className="text-xs text-muted">Balance</p>
            <p className="mt-1 text-3xl font-semibold tabular-nums" data-testid="ton-balance">
              {bal === undefined ? "…" : bal === null ? "—" : `${bal} TON`}
            </p>
            <div className="mt-3 flex items-center gap-2 text-xs text-muted">
              <span className="min-w-0 truncate font-mono">{shortAddr(ton!)}</span>
              <button type="button" aria-label="Copy TON address" onClick={copy} className="grid size-7 place-items-center rounded-full active:bg-white/10">
                <Copy className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Refresh"
                disabled={loading}
                onClick={() => setRefresh((n) => n + 1)}
                className="ml-auto grid size-7 place-items-center rounded-full disabled:opacity-50"
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
              </button>
            </div>
          </Card>

          <div className="mt-4 grid grid-cols-3 gap-2">
            <GhostButton onClick={() => setSending(true)} data-testid="ton-send-entry">
              <ArrowUpRight className="mr-1 size-4" aria-hidden /> Send
            </GhostButton>
            <GhostButton onClick={() => setReceiving(true)}>
              <ArrowDownLeft className="mr-1 size-4" aria-hidden /> Receive
            </GhostButton>
            <a
              href={`https://tonviewer.com/${ton}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-control border border-line px-4 text-sm font-medium"
            >
              Explorer <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </div>

          <button
            type="button"
            onClick={() => setMore("assets")}
            className="mt-4 flex min-h-12 w-full items-center gap-3 rounded-card border border-line bg-surface px-4 text-left active:bg-white/5"
            data-testid="ton-assets-entry"
          >
            <WalletCards className="size-5 shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">Assets</span>
              <span className="block truncate text-xs text-muted">Solana wallet, SOL → TON, swap, stake, cleanup</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
          </button>

          <p className="mt-4 flex gap-2 rounded-control border border-line bg-surface px-3 py-2.5 text-xs text-pretty text-muted" data-testid="ton-own-address-note">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{TON_OWN_ADDRESS_NOTE}</span>
          </p>

          <div className="mt-6">
            <SectionLabel>Recent activity</SectionLabel>
          </div>
          <ul className="mt-3 divide-y divide-line rounded-card border border-line bg-surface" data-testid="ton-history">
            {txs === undefined ? (
              <li className="px-4 py-6 text-sm text-muted">Loading…</li>
            ) : txs === null ? (
              <li className="px-4 py-6 text-sm text-muted">Couldn&apos;t load TON activity. Tap refresh to try again.</li>
            ) : txs.length === 0 ? (
              <li className="px-4 py-6 text-sm text-muted">No TON activity yet.</li>
            ) : (
              txs.map((tx) => <TonTxRow key={tx.hash} tx={tx} />)
            )}
          </ul>

          {sending ? (
            <Overlay label="Send TON" surface="plain" onClose={() => setSending(false)}>
              <TonSendPanel from={ton!} onDone={() => setRefresh((n) => n + 1)} />
            </Overlay>
          ) : null}
          {receiving ? (
            <Overlay label="Receive TON" surface="plain" onClose={() => setReceiving(false)}>
              <ReceivePanel solAddress={solAddress} onCopySol={copy} chains={["ton"]} initial="ton" />
            </Overlay>
          ) : null}
        </>
      )}
    </div>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-line bg-surface p-4">{children}</div>;
}

function TonTxRow({ tx }: { tx: TonTx }) {
  const label = tx.direction === "in" ? "Received" : tx.direction === "out" ? "Sent" : "Contract call";
  const sign = tx.direction === "in" ? "+" : tx.direction === "out" ? "−" : "";
  const Icon = tx.direction === "in" ? ArrowDownLeft : ArrowUpRight;
  const when = new Date(tx.utime * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <li>
      <a
        href={`https://tonviewer.com/transaction/${tx.hash}`}
        target="_blank"
        rel="noreferrer"
        className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 active:bg-white/5"
      >
        <span className="flex min-w-0 items-center gap-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#5fb4f4]/15 text-[#5fb4f4]">
            <Icon className="size-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{label}</span>
            <span className="block truncate text-xs text-muted">
              {tx.counterparty ? `${tx.direction === "in" ? "From" : "To"} ${shortAddr(tx.counterparty)} · ` : ""}
              {when}
            </span>
          </span>
        </span>
        <span className={`shrink-0 text-sm font-semibold tabular-nums ${tx.direction === "in" ? "text-[#5fd4c4]" : ""}`}>
          {tx.direction === "other" ? "" : `${sign}${formatTon(tx.amountNano)} TON`}
        </span>
      </a>
    </li>
  );
}

export default TonHome;
