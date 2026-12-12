// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Premium gold links/copy for Token Check. External Solana links stay out of Telegram
 *  (repo visibility rules); the text itself, copy buttons and in-page scroll always stay. */
import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useVisibility } from "@/lib/telegram/mode";

export const TC_LINK = "text-accent underline decoration-accent/40 underline-offset-4 transition hover:decoration-accent";

/** External link when allowed and real; plain content otherwise (never fake-clickable). */
export function TcExt({ href, className, children, label }: { href: string | null; className?: string; children: ReactNode; label?: string }) {
  const show = useVisibility();
  if (!href || !show.outboundLinks) return <span className={className?.replace(TC_LINK, "")}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} className={className}>
      {children}
    </a>
  );
}

/** Small "Solscan ↗ / GeckoTerminal ↗" chip; renders nothing in Telegram. */
export function TcChip({ href, children }: { href: string | null; children: ReactNode }) {
  const show = useVisibility();
  if (!href || !show.outboundLinks) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-8 items-center gap-1 rounded-full border border-accent/35 bg-black/30 px-3 text-[11px] font-bold text-accent transition hover:border-accent/70"
    >
      {children}
      <ArrowUpRight className="size-3" aria-hidden />
    </a>
  );
}

export function TcCopy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      onClick={() =>
        void navigator.clipboard?.writeText(value).then(
          () => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1400);
          },
          () => undefined,
        )
      }
      className="inline-grid size-8 shrink-0 place-items-center rounded-full border border-accent/30 bg-black/30 text-accent transition hover:border-accent/70"
    >
      {done ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
    </button>
  );
}

/** Scroll to a report section without touching the URL (works inside the details sheet too). */
export function tcScrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}
