import { useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { customTokenLookup, TOKEN_MAP } from "@/lib/vela/tokens";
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
      <span className={`relative block shrink-0 overflow-hidden rounded-full ${logoClassName} bg-black shadow-[0_2px_10px_rgb(0_0_0/0.55)] ring-1 ring-[#e0b86a]/60`}>
        <img src="/icons/icon-512.png" alt="" width={512} height={512} draggable={false} className="size-full scale-[1.3] object-cover" />
      </span>
      {label ? <span className="text-[12px] font-bold tracking-wide whitespace-nowrap text-white [text-shadow:0_1px_6px_rgb(0_0_0/0.8)]">SolPortal</span> : null}
    </span>
  );
}

export function TokenMark({ symbol, src, small }: { symbol: string; src?: string | null; small?: boolean }) {
  const box = small ? "size-7 text-[10px]" : "size-10 text-xs";
  const market = useMarket();
  const image = src ?? market.tokens[symbol]?.image ?? customTokenLookup(symbol)?.image ?? null;
  const [failed, setFailed] = useState(false);
  const standard = TOKEN_MAP[symbol]?.standard;
  if (image && !failed) {
    return (
      <span className={`relative grid ${box} shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-2`}>
        <img src={image} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
        {standard === "token-2022" ? <span className="sr-only">Token-2022</span> : null}
      </span>
    );
  }
  return (
    <span className={`grid ${box} shrink-0 place-items-center rounded-full border border-line bg-surface-2 font-mono text-accent`}>
      {symbol.slice(0, 1)}
      {standard === "token-2022" ? <span className="sr-only">Token-2022</span> : null}
    </span>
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

export function GhostButton({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      className={`flex h-12 w-full items-center justify-center rounded-control border border-line bg-surface px-4 text-base font-medium text-fg disabled:opacity-40 ${className ?? ""}`}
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
}: {
  label: string;
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <div className="absolute inset-0 z-40 flex flex-col justify-end bg-bg/80" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-label={label}
        className="sheet-body overflow-y-auto rounded-t-card border border-line bg-[#141318] px-5 pt-3 pb-6 shadow-[0_-12px_40px_rgb(0_0_0/0.6)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="w-14 shrink-0" />
          <div className="mx-auto h-1 w-10 rounded-full bg-line" />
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
