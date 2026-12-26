// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Small pieces both cross-chain directions draw the same way (detail rows, expiry clock). */
import { useEffect, useState, type ReactNode } from "react";
import { XCHAIN_CHAIN_ICON, XCHAIN_GOLD } from "@/components/vela/xchain-panel-format";
import { XCHAIN_CHAINS, XCHAIN_CHAIN_IDS, type XchainChainId } from "@/lib/vela/xchain";


function mmss(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** Live mm:ss until the deposit address expires. */
export function XchainCountdown({ iso }: { iso: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const left = new Date(iso).getTime() - now;
  if (!Number.isFinite(left)) return <>—</>;
  return <span className={left < 5 * 60_000 ? "text-danger" : ""}>{left > 0 ? mmss(left) : "Expired"}</span>;
}


export function XchainRow({ k, v, strong, gold, mono, tone }: { k: string; v: ReactNode; strong?: boolean; gold?: boolean; mono?: boolean; tone?: "ok" | "bad" }) {
  const cls = [strong ? "font-semibold" : "", mono ? "font-mono text-xs" : "", "tabular-nums", tone === "ok" ? "text-emerald-300" : tone === "bad" ? "text-danger" : ""].join(" ");
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{k}</dt>
      <dd className={cls} style={gold ? { color: XCHAIN_GOLD } : undefined}>
        {v}
      </dd>
    </div>
  );
}

/* ---- Option 2 revised (Joe-approved 2026-12-26): web cross-chain swap only.
   Yellow/black (#ffd21f on black), real Solomon hero top-right, 2x2 chain
   grid so Bitcoin is fully visible, and NO standalone coin bubble below the
   grid — on web/Practice each chain has exactly one big native coin, so the
   chain grid plus the YOU RECEIVE row carry selection with nothing lost.
   Telegram (tonOnly) never renders these pieces. ---- */

/**
 * Option 2 header: ◆ SOLPORTAL brand line, title, route line, and the real
 * approved Solomon art (front-facing, black SOLPORTAL shirt, shield) cropped
 * top-right — the same /ecosystem-solomon.svg asset as ECOSYSTEM/coin detail,
 * never a redraw or generic dragon. `banner` is the yellow strip under the
 * header (Practice wording, or mainnet's live-quote honesty line).
 */
export function XchainOption2Header({ title, route, banner }: { title: string; route: string; banner?: string }) {
  return (
    <>
      <div className="relative overflow-hidden rounded-[20px] border border-[#ffd21f]/70 bg-black shadow-[inset_0_0_0_1px_#000,inset_0_0_0_2px_rgba(255,210,31,0.3)]">
        <img
          src="/ecosystem-solomon.svg"
          alt=""
          aria-hidden
          draggable={false}
          className="pointer-events-none absolute top-0 right-0 h-full w-[132px] object-cover object-[50%_24%] [mask-image:linear-gradient(90deg,transparent_0%,black_42%)] [-webkit-mask-image:linear-gradient(90deg,transparent_0%,black_42%)]"
        />
        <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(0,0,0,0.97)_0%,rgba(0,0,0,0.88)_52%,rgba(0,0,0,0.1)_82%,rgba(0,0,0,0.35)_100%)]" />
        <div className="relative px-4 py-5 pr-[118px]">
          <p className="text-[11px] font-bold tracking-[0.32em] text-[#ffd21f]">◆ SOLPORTAL</p>
          <h3 className="mt-1.5 text-[28px] leading-[1.05] font-bold text-white">{title}</h3>
          <p className="mt-1.5 font-mono text-[9px] font-bold tracking-[0.1em] whitespace-nowrap text-[#ffd21f] uppercase">{route}</p>
        </div>
      </div>
      {banner ? (
        <p className="mt-2.5 rounded-full bg-[#ffd21f] px-4 py-2.5 text-sm font-bold text-black">◆ {banner}</p>
      ) : null}
    </>
  );
}

/** 2x2 chain grid: TON / Ethereum / BNB Chain / Bitcoin, all fully visible. */
export function XchainChainGrid({ chain, disabled, onPick }: { chain: XchainChainId; disabled?: boolean; onPick: (id: XchainChainId) => void }) {
  return (
    <div role="radiogroup" aria-label="Network to receive on" className="mt-3 grid grid-cols-2 gap-2">
      {XCHAIN_CHAIN_IDS.map((id) => {
        const on = id === chain;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onPick(id)}
            className={`inline-flex h-12 min-w-0 items-center gap-2 rounded-full px-3.5 text-sm font-semibold ${on ? "bg-[#ffd21f] text-black" : "border border-white/15 bg-[#151515] text-fg"}`}
          >
            <img src={XCHAIN_CHAIN_ICON[id]} alt="" width={22} height={22} draggable={false} className="size-[22px] shrink-0 rounded-full object-cover" />
            <span className="min-w-0 truncate">{XCHAIN_CHAINS[id].name}</span>
            {on ? <span aria-hidden className="ml-auto shrink-0 text-[10px]">◆</span> : null}
          </button>
        );
      })}
    </div>
  );
}
