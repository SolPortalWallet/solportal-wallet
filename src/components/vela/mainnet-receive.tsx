// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import { AlertTriangle, Copy, ExternalLink } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { OutLink } from "@/components/vela/out-link";
import { GhostButton, HScrollFade } from "@/components/vela/ui";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { fetchChainBalance, type BalanceChain } from "@/lib/vela/chain-balance-client";
import type { MultichainAddresses } from "@/lib/vela/mainnet";
import { NO_PHRASE_NOTE } from "@/lib/vela/mainnet-portfolio";
import { useTelegramMode } from "@/lib/telegram/mode";
import { receivePhraseNote } from "@/components/vela/mainnet-wallet-text";

export function QrSvg({ value }: { value: string }) {
  const qr = useMemo(() => encode(value, { ecc: "M", border: 2 }), [value]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) => row.forEach((on, x) => (on ? (d += `M${x} ${y}h1v1h-1z`) : null)));
    return d;
  }, [qr]);
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="size-52 rounded-lg bg-[#f6f0e3]" shapeRendering="crispEdges" role="img" aria-label="Address QR code">
      <path d={path} fill="#15130f" />
    </svg>
  );
}

export type ReceiveChain = "sol" | "eth" | "bsc" | "btc" | "ton";

type ChainInfo = { id: ReceiveChain; name: string; symbol: string; pick: (a: MultichainAddresses) => string; explorer: (addr: string) => string; note?: string };

const OTHER: ChainInfo[] = [
  { id: "eth", name: "Ethereum", symbol: "ETH", pick: (a) => a.evm, explorer: (x) => `https://etherscan.io/address/${x}`, note: "Same address as on BNB Chain and Base." },
  { id: "bsc", name: "BNB Chain", symbol: "BNB", pick: (a) => a.evm, explorer: (x) => `https://bscscan.com/address/${x}`, note: "BNB Smart Chain (BEP-20). Same address as on Ethereum." },
  { id: "btc", name: "Bitcoin", symbol: "BTC", pick: (a) => a.btc, explorer: (x) => `https://mempool.space/address/${x}`, note: "Native SegWit (bc1q…)." },
  { id: "ton", name: "TON", symbol: "GRAM", pick: (a) => a.ton, explorer: (x) => `https://tonviewer.com/${x}`, note: "Wallet v4R2, non-bounceable. Exchanges asking for a memo need their own deposit address instead." },
];

const RECEIVE_CHAINS: ReadonlyArray<{ id: ReceiveChain; name: string }> = [{ id: "sol", name: "Solana" }, ...OTHER.map((c) => ({ id: c.id, name: c.name }))];

/**
 * Receive screen: Solana plus the same recovery phrase's addresses on Ethereum, BNB Chain, Bitcoin and TON
 * (derived on this device, never stored). Each shows its QR, a copy button, a read-only native balance
 * ("—" when unavailable) and which network may be sent there. Of the other chains only TON can send, and only in Telegram.
 */
export function ReceivePanel({
  solAddress,
  onCopySol,
  chains,
  initial,
}: {
  solAddress: string;
  onCopySol: () => void;
  /** Networks offered (default all). Telegram passes ["ton"] on TON Home and ["sol"] in the Solana section. */
  chains?: readonly ReceiveChain[];
  /** Network shown first (default the first offered). */
  initial?: ReceiveChain;
}) {
  const setToast = useVela((s) => s.setToast);
  const telegram = useTelegramMode();
  const offered = chains ? RECEIVE_CHAINS.filter((c) => chains.includes(c.id)) : RECEIVE_CHAINS;
  const [chain, setChain] = useState<ReceiveChain>(() => (initial && offered.some((c) => c.id === initial) ? initial : (offered[0]?.id ?? "sol")));
  const multi = useMultichainAddresses(solAddress, chain !== "sol");
  const info = OTHER.find((c) => c.id === chain) ?? null;
  const address = chain === "sol" ? solAddress : info && multi?.kind === "ok" ? info.pick(multi.addresses) : null;

  const [balance, setBalance] = useState<{ key: string; value: string | null } | null>(null);
  useEffect(() => {
    if (chain === "sol" || !address) return;
    const ctrl = new AbortController();
    void fetchChainBalance(chain as BalanceChain, address, ctrl.signal).then((value) => {
      if (!ctrl.signal.aborted) setBalance({ key: `${chain}|${address}`, value });
    });
    return () => ctrl.abort();
  }, [chain, address]);
  const bal = balance && balance.key === `${chain}|${address}` ? balance : null;

  function copy() {
    if (chain === "sol") return onCopySol();
    if (!address || !info) return;
    navigator.clipboard?.writeText(address).then(
      () => setToast(`${info.name} address copied`),
      () => setToast("Couldn't copy the address"),
    );
  }

  return (
    <div className="mt-4 rounded-2xl bg-[#18181B] p-4">
      <p className="text-xs font-medium text-muted">{offered.length === 1 ? `Your ${offered[0]!.name} address` : "Your addresses"}</p>
      {offered.length > 1 ? (
      <HScrollFade role="tablist" aria-label="Network" fadeFrom="#18181B" className="mt-2 pb-1">
        {offered.map((c) => {
          const on = c.id === chain;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setChain(c.id)}
              className={`h-11 shrink-0 rounded-full px-3 text-sm font-medium ${on ? "border border-[#e0b86a] bg-[#e0b86a]/15 text-[#e0b86a]" : "border border-transparent bg-[#0E0E10] text-fg"}`}
            >
              {c.name}
            </button>
          );
        })}
      </HScrollFade>
      ) : null}

      {chain !== "sol" && multi?.kind === "no-phrase" ? (
        <p className="mt-4 rounded-2xl bg-[#0E0E10] px-3 py-3 text-xs text-muted">
          {NO_PHRASE_NOTE}
        </p>
      ) : chain !== "sol" && multi?.kind === "locked" ? (
        <p className="mt-4 rounded-2xl bg-[#0E0E10] px-3 py-3 text-xs text-muted">Lock and unlock with your SolPortal password to show this wallet's {info?.name} address.</p>
      ) : !address ? (
        <p className="mt-4 text-xs text-muted">Making your {info?.name} address on this device…</p>
      ) : (
        <div className="mt-4 flex flex-col items-center">
          <QrSvg value={address} />
          <p className="mt-3 text-center font-mono text-[11px] break-all">{address}</p>
          {chain !== "sol" && info ? (
            <p className="mt-1 text-xs text-muted tabular-nums">
              Balance: {bal ? (bal.value === null ? "—" : `${bal.value} ${info.symbol}`) : "…"}
            </p>
          ) : null}
          <p className="mt-3 flex w-full gap-2 rounded-control border border-amber-300/40 bg-amber-300/5 px-3 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {chain === "sol" ? "Only send Solana network assets (SOL and Solana tokens) to this address." : `Only send ${info!.name} network assets to this address.`}
              {info?.note ? ` ${info.note}` : ""}
            </span>
          </p>
          {chain !== "sol" && info ? <p className="mt-2 w-full text-xs text-muted">{receivePhraseNote(telegram, chain, info.name)}</p> : null}
          <div className="mt-3 grid w-full grid-cols-1 gap-2">
            <GhostButton onClick={copy}>
              <Copy className="mr-1 size-4" aria-hidden /> Copy address
            </GhostButton>
          </div>
          {chain !== "sol" && info ? (
            <OutLink href={info.explorer(address)} className="mt-2 inline-flex items-center gap-1 text-xs text-muted">
              View on explorer <ExternalLink className="size-3" aria-hidden />
            </OutLink>
          ) : null}
        </div>
      )}
    </div>
  );
}
