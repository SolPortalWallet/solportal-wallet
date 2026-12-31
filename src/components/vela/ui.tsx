// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { privateImageSrc } from "@/lib/vela/private-image";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { customTokenLookup, TOKEN_MAP, tokenMarkImageCandidates } from "@/lib/vela/tokens";
import { useMarket } from "@/lib/vela/use-market";

export function Mark({ className }: { className?: string }) {
  return (
    <img src="/solportal-mark.jpg" alt="" className={`rounded-xl object-cover ${className ?? ""}`} />
  );
}

/** Round SolPortal logo badge laid over wallet artwork (balance card, card styles, Explore banners). */
export function BrandBadge({ className, logoClassName = "size-8", label = false }: { className?: string; logoClassName?: string; label?: boolean }) {
  return (
    <span className={`pointer-events-none inline-flex items-center gap-1.5 ${className ?? ""}`} aria-hidden>
      <span className={`relative block shrink-0 overflow-hidden rounded-full ${logoClassName} bg-black shadow-[0_2px_10px_rgb(0_0_0/0.55)] ring-1 ring-[#e0b86a]/60`} style={{ maxWidth: 36, maxHeight: 36 }}>
        <img src="/icons/icon-512.png" alt="" width={32} height={32} draggable={false} className="size-full scale-[1.3] object-cover" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      </span>
      {label ? <span className="text-[12px] font-bold tracking-wide whitespace-nowrap text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.8)]">SolPortal</span> : null}
    </span>
  );
}

export function TokenMark({
  symbol,
  src,
  small,
  borderClassName = "border-line",
}: {
  symbol: string;
  src?: string | null;
  small?: boolean;
  borderClassName?: string;
}) {
  const box = small ? "size-7 text-[10px]" : "size-10 text-xs";
  const market = useMarket();
  const candidates = [
    ...new Set(
      tokenMarkImageCandidates(symbol, src, market.tokens[symbol]?.image, customTokenLookup(symbol)?.image)
        .map((candidate) => privateImageSrc(candidate))
        .filter((candidate): candidate is string => Boolean(candidate)),
    ),
  ];
  const [candidateIndex, setCandidateIndex] = useState(0);
  const candidateKey = `${symbol}\0${candidates.join("\0")}`;
  // A flipped swap reuses this slot for a different coin: past image errors
  // must not stick to the next coin, and the img must remount per coin.
  useEffect(() => setCandidateIndex(0), [candidateKey]);
  const image = candidates[candidateIndex] ?? null;
  const standard = Object.hasOwn(TOKEN_MAP, symbol) ? TOKEN_MAP[symbol]?.standard : undefined;
  if (image) {
    return (
      <span className={`relative grid ${box} shrink-0 place-items-center overflow-hidden rounded-full border ${borderClassName} bg-surface-2`}>
        <img
          key={`${symbol}:${image}`}
          src={image}
          alt=""
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setCandidateIndex((index) => index + 1)}
        />
        {standard === "token-2022" ? <span className="sr-only">Token-2022</span> : null}
      </span>
    );
  }
  return (
    <span className={`grid ${box} shrink-0 place-items-center rounded-full border ${borderClassName} bg-surface-2 font-mono text-accent`}>
      {symbol.slice(0, 1)}
      {standard === "token-2022" ? <span className="sr-only">Token-2022</span> : null}
    </span>
  );
}

/**
 * Stamped-metal gold primaries: dark bronze edge, inner gold
 * line, lit top and shaded bottom. Opt-in only — PrimaryButton below stays
 * as it was, so surfaces that must not move (TON Connect) do not. The card,
 * ghost, tray and kicker tokens are the Telegram Send/Receive skin, shared
 * so Solana screens adopt one language instead of copying local constants.
 */
export const engravedGoldButton =
  "border border-[#5a3f16] bg-[linear-gradient(180deg,#f6dc9f_0%,#e9c67c_34%,#d9ae5c_58%,#b98736_100%)] font-black text-black shadow-[inset_0_1px_0_rgba(255,248,220,.9),inset_0_0_0_2px_rgba(255,230,170,.5),inset_0_-2px_0_rgba(90,63,22,.55),inset_0_-10px_16px_rgba(90,63,22,.18),0_2px_5px_rgba(0,0,0,.45)] transition-[filter,transform] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1d08e] active:scale-[0.98] active:brightness-95 disabled:pointer-events-none disabled:opacity-50";

export const engravedGoldCard =
  "overflow-hidden rounded-[28px] border border-[#e0b86a]/45 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,0.2),transparent_42%),linear-gradient(180deg,#211a10,#100e0a_58%)] shadow-[inset_0_1px_0_rgba(224,184,106,0.35),0_18px_50px_rgba(0,0,0,0.45)]";

export const engravedGhostButton =
  "border border-[#e0b86a]/45 bg-[linear-gradient(180deg,rgba(240,205,132,0.13),rgba(224,184,106,0.04)_48%,rgba(0,0,0,0.4))] font-black text-[#f3e3bd] shadow-[inset_0_1px_0_rgba(240,205,132,0.3),inset_0_-8px_16px_rgba(0,0,0,0.45)] transition-[border-color,transform] hover:border-[#e0b86a]/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1d08e] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40";

export const engravedInsetTray =
  "rounded-2xl border border-[#e0b86a]/25 bg-black/45 shadow-[inset_0_2px_10px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(240,205,132,0.1)]";

export const engravedKicker = "font-mono text-[10px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase";

/** Serif masthead for Home/Incinerator (v2 stills): engraved gold, letterspaced. */
export const engravedSerifTitle = "font-serif text-[22px] leading-none font-semibold tracking-[0.14em] text-[#f3e3bd] uppercase";

/** Gold medallion ring around a coin mark or action icon. */
export const medallionRing = "shadow-[0_0_0_1px_rgba(224,184,106,0.55),0_0_0_3px_rgba(224,184,106,0.12),inset_0_1px_0_rgba(255,248,220,0.25)]";

/** Section header with a gold hairline running to the edge (ASSETS, SWAP TO SOL…). */
export function HairlineLabel({ children, tone = "gold", className }: { children: ReactNode; tone?: "gold" | "danger" | "muted"; className?: string }) {
  const text = tone === "danger" ? "text-[#ff8a66]" : tone === "muted" ? "text-muted" : "text-[#e0b86a]";
  const line = tone === "danger" ? "bg-[#ff6b4a]/35" : tone === "muted" ? "bg-line" : "bg-[#e0b86a]/35";
  return (
    <div className={`flex items-center gap-3 ${className ?? ""}`}>
      <p className={`shrink-0 font-mono text-[11px] font-bold tracking-[0.22em] uppercase ${text}`}>{children}</p>
      <span aria-hidden className={`h-px min-w-0 flex-1 ${line}`} />
    </div>
  );
}

export function PrimaryButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`flex h-12 w-full items-center justify-center rounded-control bg-accent px-4 text-base font-semibold text-on-accent disabled:opacity-40 ${className ?? ""}`}
    />
  );
}

export function GhostButton({ className, plain, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { plain?: boolean }) {
  return (
    <button
      {...props}
      className={`flex h-12 w-full items-center justify-center rounded-control px-4 text-base font-medium text-fg disabled:opacity-40 ${
        plain ? "bg-[#18181B]" : "border border-line bg-surface"
      } ${className ?? ""}`}
    />
  );
}

export function DangerButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`flex h-12 w-full items-center justify-center rounded-control border border-danger bg-transparent px-4 text-base font-semibold text-danger disabled:opacity-40 ${className ?? ""}`}
    />
  );
}

export function Overlay({
  label,
  children,
  onClose,
  surface = "default",
}: {
  label: string;
  children: ReactNode;
  onClose: () => void;
  /** `plain` is a dark sheet with no gold edge. Gold stays on selected controls inside it. */
  surface?: "default" | "plain";
}) {
  const plain = surface === "plain";
  return (
    <div
      className={`flex flex-col justify-end ${
        plain
          ? "fixed inset-y-0 left-1/2 z-50 w-full max-w-lg -translate-x-1/2 bg-black/70 lg:left-0 lg:w-112 lg:translate-x-0"
          : "absolute inset-0 z-40 bg-bg/80"
      }`}
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`sheet-body overflow-y-auto rounded-t-card px-5 pt-3 pb-6 shadow-[0_-12px_40px_rgb(0_0_0/0.6)] ${
          plain ? "border border-white/10 bg-[#0E0E10]" : "border border-line bg-[#141318]"
        }`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="w-14 shrink-0" />
          <div className={`mx-auto h-1 w-10 rounded-full ${plain ? "bg-white/25" : "bg-line"}`} />
          <button
            type="button"
            aria-label="Close"
            className="h-11 shrink-0 px-2 text-sm text-muted"
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Horizontal scroller that fades the right edge only while more content is clipped. */
export function HScrollFade({
  children,
  className,
  fadeFrom = "#0E0E10",
  ...rest
}: { children: ReactNode; fadeFrom?: string } & HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="relative min-w-0">
      <div
        {...rest}
        ref={ref}
        onScroll={() => {
          const el = ref.current;
          if (!el) return;
          setFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
        }}
        className={`flex gap-2 overflow-x-auto pr-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className ?? ""}`}
      >
        {children}
      </div>
      {fade ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 w-8"
          style={{ background: `linear-gradient(to left, ${fadeFrom}, transparent)` }}
        />
      ) : null}
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <p className="font-mono text-xs tracking-widest text-muted uppercase">{children}</p>;
}

/** 25 / 50 / 75 / 100% shortcuts for an amount field. */
export function PercentChips({ onPick, disabled, className }: { onPick: (pct: number) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={`grid grid-cols-4 gap-2 ${className ?? ""}`}>
      {[25, 50, 75, 100].map((pct) => (
        <button
          key={pct}
          type="button"
          disabled={disabled}
          aria-label={`Use ${pct}% of balance`}
          onClick={() => onPick(pct)}
          className="h-9 rounded-full border border-accent/40 text-xs font-medium text-accent tabular-nums active:bg-accent/15 disabled:opacity-40"
        >
          {pct}%
        </button>
      ))}
    </div>
  );
}

/** Amount for a % chip: a share of the balance, never above what can actually be spent. */
export function percentAmount(balance: number, maxSpendable: number, pct: number, decimals = 9): string {
  const want = pct >= 100 ? maxSpendable : Math.min(maxSpendable, (balance * pct) / 100);
  const dp = Math.min(9, decimals);
  const factor = 10 ** dp;
  const v = Math.floor(Math.max(0, want) * factor) / factor;
  return v > 0 ? v.toFixed(dp).replace(/\.?0+$/, "") : "0";
}
