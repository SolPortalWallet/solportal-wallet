// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet X-ray: tappable "Wallet stats" tiles and the read-only detail sheet each one opens. Nothing here signs. */
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, ExternalLink, X } from "lucide-react";
import type { StatList, StatReview, StatVerdict } from "@/lib/vela/xray-stat-review";
import { useVisibility } from "@/lib/telegram/mode";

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
      className="xray-ledger-tile group min-w-0 rounded-2xl p-3.5 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span className="flex items-center justify-between gap-1 text-[10px] font-bold tracking-[0.03em] text-[#c9a35f] uppercase">
        <span className="truncate">{label}</span>
        <ChevronRight
          className="size-3.5 shrink-0 text-[#c9a35f] transition group-hover:text-accent"
          aria-hidden
        />
      </span>
      <span className="mt-1 block truncate text-lg font-semibold tracking-tight text-[#f6ecd7] tabular-nums">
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
  // Telegram mode: no links out to Solscan.
  const show = useVisibility();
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
  // Portal to <body>: an ancestor with a transform would otherwise make `fixed` relative to it, not the screen.
  const sheet = (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mx-auto flex max-h-[92%] w-full max-w-xl flex-col overflow-clip rounded-t-[28px] border-t-2 border-accent/50 bg-bg">
        {/* Header stays put while the body scrolls. */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-5 pt-4 pb-3">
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

        <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 pt-3 pb-8">
          <span
            className={`inline-flex rounded-full border px-3 py-1 text-sm font-bold ${VERDICT_STYLE[review.verdict]}`}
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
                  {d.href && show.outboundLinks ? (
                    <a
                      href={d.href}
                      target="_blank"
                      rel="noopener noreferrer"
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

          {review.list ? <StatListSection list={review.list} links={show.outboundLinks} /> : null}

          {nextStep ? <div className="mt-5">{nextStep}</div> : null}
        </div>
      </div>
    </div>
  );
  return typeof document === "undefined" ? sheet : createPortal(sheet, document.body);
}

/** The items behind a stat. Each whole row is a link that opens Solscan in a new tab. Read-only. */
function StatListSection({ list, links }: { list: StatList; links: boolean }) {
  return (
    <section className="mt-5" aria-label={list.title}>
      <h3 className="text-sm font-bold uppercase tracking-wide text-fg/70">{list.title}</h3>
      {links ? <p className="mt-1 text-sm text-fg/75">Tap a row to view it on Solscan.</p> : null}
      {list.items.length === 0 ? (
        <p className="mt-2 rounded-control border border-white/10 bg-surface px-3.5 py-3 text-base text-fg/85">
          {list.emptyText}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-white/10 overflow-hidden rounded-control border border-white/10 bg-surface">
          {list.items.map((item, i) => (
            <li key={`${item.href}-${i}`}>
              {links ? (
              <a
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-14 items-center justify-between gap-3 px-3.5 py-3 text-base text-fg transition hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-fg">{item.label}</span>
                  {item.sub ? (
                    <span className="mt-0.5 block truncate font-mono text-sm text-fg/75">
                      {item.sub}
                    </span>
                  ) : null}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold tabular-nums text-[#f3d48f]">
                  <span className={item.sub ? "" : "font-mono"}>{item.value}</span>
                  <ExternalLink className="size-4" aria-hidden />
                  <span className="sr-only">(opens Solscan)</span>
                </span>
              </a>
              ) : (
                // Telegram mode: no links out to Solscan; the row is read-only.
                <div className="flex min-h-14 items-center justify-between gap-3 px-3.5 py-3 text-base text-fg">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-fg">{item.label}</span>
                    {item.sub ? <span className="mt-0.5 block truncate font-mono text-sm text-fg/75">{item.sub}</span> : null}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-[#f3d48f]">
                    <span className={item.sub ? "" : "font-mono"}>{item.value}</span>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.more > 0 ? (
        <div className="mt-2 flex items-center justify-between gap-3 px-1 text-base">
          <span className="font-semibold text-fg/85">
            +{list.more.toLocaleString("en-US")} more
          </span>
          {list.moreHref && links ? (
            <a
              href={list.moreHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 font-semibold text-[#f3d48f] underline underline-offset-2"
            >
              View all on Solscan
              <ExternalLink className="size-4" aria-hidden />
            </a>
          ) : null}
        </div>
      ) : null}
      {list.note ? <p className="mt-2 text-sm font-medium text-fg/80">{list.note}</p> : null}
    </section>
  );
}
