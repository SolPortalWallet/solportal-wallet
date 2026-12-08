// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet X-ray: tappable "Wallet stats" tiles and the read-only detail sheet each one opens. Nothing here signs. */
import { useEffect, useRef, type ReactNode } from "react";
import { ChevronRight, ExternalLink, X } from "lucide-react";
import type { StatReview, StatVerdict } from "@/lib/vela/xray-stat-review";

const VERDICT_STYLE: Record<StatVerdict, string> = {
  Good: "border-[#14f195]/60 bg-[#14f195]/10 text-[#14f195]",
  Normal: "border-white/25 bg-white/[0.06] text-fg",
  "Worth a look": "border-[#e0b86a]/70 bg-[#e0b86a]/12 text-[#f3d48f]",
  "Not enough data": "border-white/20 bg-transparent text-muted",
};

/** A Wallet stats tile as a button: same look as before, plus a chevron hint. */
export function StatButton({
  label,
  value,
  sub,
  onOpen,
}: {
  label: string;
  value: string;
  sub: string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Details for ${label}`}
      aria-haspopup="dialog"
      className="group min-w-0 rounded-2xl border border-white/[0.06] bg-black/20 p-3.5 text-left transition hover:border-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span className="flex items-center justify-between gap-1 text-xs text-muted">
        <span className="truncate">{label}</span>
        <ChevronRight
          className="size-3.5 shrink-0 text-muted/70 transition group-hover:text-accent"
          aria-hidden
        />
      </span>
      <span className="mt-1 block truncate text-lg font-semibold tracking-tight tabular-nums">
        {value}
      </span>
      <span className="mt-0.5 block truncate text-xs text-muted/80">{sub}</span>
    </button>
  );
}

/** Bottom sheet with a short review of one stat. Close button, tap outside, or Escape closes it. */
export function XrayStatSheet({
  review,
  onClose,
  nextStep,
}: {
  review: StatReview;
  onClose: () => void;
  nextStep?: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [onClose]);

  const titleId = `xray-stat-${review.kind}`;
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mx-auto max-h-[92%] w-full max-w-xl overflow-y-auto rounded-t-[28px] border-t-2 border-accent/50 bg-bg px-5 pt-4 pb-8">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-fg/85">
              {review.label}
            </h2>
            <p className="mt-1 break-words text-4xl font-bold tracking-tight text-fg tabular-nums">
              {review.value}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-11 shrink-0 place-items-center text-fg"
          >
            <X className="size-6" />
          </button>
        </div>

        <span
          className={`mt-3 inline-flex rounded-full border px-3 py-1 text-sm font-bold ${VERDICT_STYLE[review.verdict]}`}
        >
          {review.verdict}
        </span>

        <h3 className="mt-5 text-sm font-bold uppercase tracking-wide text-fg/70">
          What this means
        </h3>
        <p className="mt-1 text-base leading-relaxed text-fg">{review.meaning}</p>
        {review.caveat ? (
          <p className="mt-2 text-sm font-medium text-[#f3d48f]">{review.caveat}</p>
        ) : null}

        <h3 className="mt-5 text-sm font-bold uppercase tracking-wide text-fg/70">Details</h3>
        <dl className="mt-2 divide-y divide-white/10 rounded-control border border-white/10 bg-surface">
          {review.details.map((d) => (
            <div
              key={d.label}
              className="flex items-center justify-between gap-3 px-3.5 py-3 text-base"
            >
              <dt className="min-w-0 text-fg/80">{d.label}</dt>
              <dd className="shrink-0 text-right font-semibold tabular-nums text-fg">
                {d.href ? (
                  <a
                    href={d.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#f3d48f] underline underline-offset-2"
                  >
                    {d.value}
                    <ExternalLink className="size-4" aria-hidden />
                    <span className="sr-only">(opens Solscan)</span>
                  </a>
                ) : (
                  d.value
                )}
              </dd>
            </div>
          ))}
        </dl>

        {nextStep ? <div className="mt-5">{nextStep}</div> : null}
      </div>
    </div>
  );
}
