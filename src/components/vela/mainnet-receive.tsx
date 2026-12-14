// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import { AlertTriangle, Copy, ExternalLink } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { OutLink } from "@/components/vela/out-link";
import { GhostButton, HScrollFade, PrimaryButton } from "@/components/vela/ui";
import { useMultichainAddresses } from "@/lib/vela/use-multichain";
import { fetchChainBalance, type BalanceChain } from "@/lib/vela/chain-balance-client";
import type { MultichainAddresses } from "@/lib/vela/mainnet";
import { NO_PHRASE_NOTE } from "@/lib/vela/mainnet-portfolio";
import { useTelegramMode } from "@/lib/telegram/mode";
import { receivePhraseNote } from "@/components/vela/mainnet-wallet-text";

export function QrSvg({ value }: { value: string }) {
  // Four light modules are the QR quiet zone. Styling lives around this SVG, never over it.
  const qr = useMemo(() => encode(value, { ecc: "M", border: 4 }), [value]);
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

  const premiumTon = telegram && offered.length === 1 && chain === "ton";
  return (
    <div className={premiumTon ? "mt-2 overflow-hidden rounded-[28px] border border-[#e0b86a]/45 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,0.2),transparent_42%),linear-gradient(180deg,#211a10,#100e0a_58%)] p-4 shadow-[inset_0_1px_0_rgba(224,184,106,0.35),0_18px_50px_rgba(0,0,0,0.45)]" : "mt-4 rounded-2xl bg-[#18181B] p-4"}>
      {premiumTon ? (
        <div className="relative -mx-4 -mt-4 mb-4 overflow-hidden border-b border-[#e0b86a]/30 px-4 py-4">
          <img src="/more-art/wallets.webp" alt="" aria-hidden draggable={false} className="absolute inset-0 size-full object-cover opacity-35" />
          <div aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.96)_20%,rgba(10,8,5,0.62)_68%,rgba(10,8,5,0.3))]" />
          <div className="relative flex items-center gap-3">
            <img src="/solportal-mark.jpg" alt="" aria-hidden draggable={false} className="size-14 shrink-0 rounded-2xl border border-[#e0b86a]/70 object-cover shadow-[0_8px_24px_rgba(0,0,0,0.5)]" />
            <div className="min-w-0">
              <p className="font-mono text-[10px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">SolPortal · TON</p>
              <h3 className="mt-0.5 text-2xl leading-tight font-bold">Receive GRAM</h3>
              <p className="text-xs text-white/70">Your TON address</p>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-xs font-medium text-muted">{offered.length === 1 ? `Your ${offered[0]!.name} address` : "Your addresses"}</p>
      )}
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
        <div className={`${premiumTon ? "mt-1" : "mt-4"} flex flex-col items-center`}>
          <div className={premiumTon ? "rounded-[26px] border border-[#e0b86a]/70 bg-[linear-gradient(145deg,#f0d18a,#8a6428_45%,#e0b86a)] p-[3px] shadow-[0_14px_38px_rgba(0,0,0,0.5)]" : undefined}>
            <div className={premiumTon ? "rounded-[23px] bg-[#f6f0e3] p-1.5" : undefined}>
              <QrSvg value={address} />
            </div>
          </div>
          <p className={premiumTon ? "mt-4 w-full rounded-2xl border border-[#e0b86a]/25 bg-black/45 px-3.5 py-3 text-center font-mono text-xs leading-relaxed break-all select-all" : "mt-3 text-center font-mono text-[11px] break-all"}>{address}</p>
          {chain !== "sol" && info ? (
            <p className={premiumTon ? "mt-2.5 rounded-full border border-[#e0b86a]/30 bg-[#e0b86a]/10 px-3 py-1 text-xs font-semibold text-[#e0b86a] tabular-nums" : "mt-1 text-xs text-muted tabular-nums"}>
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
          {chain === "ton" ? (
            <details className="mt-2 w-full rounded-control border border-line px-3 py-2 text-xs text-muted" data-testid="ton-receive-address-details">
              <summary className="min-h-8 cursor-pointer font-bold text-fg">Details</summary>
              <p className="pb-1 leading-relaxed">This TON address is SolPortal&apos;s own, made from your recovery phrase on this device (wallet v4R2). Tonkeeper or Telegram Wallet may show a different TON address for the same phrase, so receive GRAM here using the address above.</p>
            </details>
          ) : null}
          <div className="mt-3 grid w-full grid-cols-1 gap-2">
            {premiumTon ? (
              <PrimaryButton onClick={copy} className="shadow-[0_10px_28px_rgba(224,184,106,0.22)]">
                <Copy className="mr-1 size-4" aria-hidden /> Copy address
              </PrimaryButton>
            ) : (
              <GhostButton onClick={copy}>
                <Copy className="mr-1 size-4" aria-hidden /> Copy address
              </GhostButton>
            )}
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
