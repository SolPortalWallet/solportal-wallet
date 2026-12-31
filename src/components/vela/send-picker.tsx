// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Send picker — Design 2 Vault Treasury (Joe picked 2026-12-31).
 * Held coins first as engraved treasury medallions with real exact-identity
 * logos, live balances and USD; search + network tabs; compact sendable
 * rows; cap once at the bottom (exact cap on review); gated ecosystems in
 * one explain card. Presentation only — parents own routing/signing.
 */
import { useState } from "react";
import { Lock, Search } from "lucide-react";
import { TokenMark, engravedGoldButton, medallionRing } from "@/components/vela/ui";
import {
  groupSendPicker,
  sendPickerBalanceLabel,
  sendPickerUsdLabel,
  SEND_PICKER_TABS,
  type SendPickerItem,
  type SendPickerTab,
} from "@/lib/vela/send-picker";

function SectionLabel({ children }: { children: string }) {
  return (
    <div className="mt-5 flex items-center gap-3">
      <p className="shrink-0 font-mono text-[11px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">{children}</p>
      <span aria-hidden className="h-px min-w-0 flex-1 bg-[#e0b86a]/30" />
      <span aria-hidden className="size-1.5 rotate-45 border border-[#e0b86a]/70" />
    </div>
  );
}

function Medallion({ item, large }: { item: SendPickerItem; large?: boolean }) {
  return (
    <span className={`relative grid shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-[radial-gradient(circle_at_50%_35%,#2a2113,#0d0b08_72%)] ${medallionRing} ${large ? "size-20 [&>span]:size-14" : "size-11 [&>span]:size-9"}`}>
      <TokenMark symbol={item.symbol} src={item.image} borderClassName="border-transparent" />
    </span>
  );
}

function BigCard({ item, actionLabel, onAction }: { item: SendPickerItem; actionLabel: string; onAction: () => void }) {
  const gated = item.gatedReason !== null;
  return (
    <div className="relative overflow-hidden rounded-[22px] border border-[#e0b86a]/40 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,0.18),transparent_55%),linear-gradient(180deg,#1d1710,#0e0c09)] px-3 pt-5 pb-4 text-center shadow-[inset_0_1px_0_rgba(224,184,106,0.35)]">
      <span aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[18px] border border-[#e0b86a]/15" />
      <div className="relative flex justify-center"><Medallion item={item} large /></div>
      <p className="relative mt-3 truncate font-serif text-[26px] leading-none font-semibold text-[#f7f1e3]">{item.symbol}</p>
      <p className="relative mx-auto mt-2 w-fit rounded-full border border-[#e0b86a]/35 px-2.5 py-0.5 text-[11px] text-[#f3e3bd]">{item.network}</p>
      <p className="relative mt-2.5 truncate text-sm text-[#f7f1e3] tabular-nums">{sendPickerBalanceLabel(item)} {item.symbol}</p>
      <p className="relative text-sm text-[#e0b86a] tabular-nums">{sendPickerUsdLabel(item)}</p>
      {item.note ? <p className="relative mt-1 text-[11px] text-muted">{item.note}</p> : null}
      <button type="button" onClick={onAction} aria-disabled={gated || undefined}
        aria-label={gated ? `${item.symbol} on ${item.network}, sending coming, tap why` : `${actionLabel} ${item.symbol} on ${item.network}`}
        className={`relative mt-3.5 h-11 w-full rounded-full text-[15px] ${gated ? "border border-dashed border-[#e0b86a]/50 text-[#f3e3bd]" : engravedGoldButton}`}>
        {gated ? "Tap why →" : `${actionLabel} →`}
      </button>
    </div>
  );
}

export function SendPicker({ items, practice, title = "Send", subtitle = "Pick a coin you hold, or find one below.",
  actionLabel = "Send", footer = "Beta cap shown on review · about 1 SOL value max", sendableLabel, onPick, onCancel }: {
  items: SendPickerItem[];
  practice?: boolean;
  title?: string;
  subtitle?: string;
  actionLabel?: string;
  footer?: string;
  sendableLabel?: string;
  onPick: (item: SendPickerItem) => void;
  onCancel: () => void;
}) {
  const [tab, setTab] = useState<SendPickerTab>("All");
  const [query, setQuery] = useState("");
  const [gated, setGated] = useState<SendPickerItem | null>(null);
  const groups = groupSendPicker(items, tab, query);
  const gatedNames = groups.gated.map((i) => i.symbol).filter((s, idx, all) => all.indexOf(s) === idx);
  const otherTab = tab !== "All" && tab !== "Solana";
  const bigCards = otherTab ? [...groups.held, ...groups.sendable, ...groups.gated] : [];

  return (
    <div className="relative overflow-hidden rounded-[28px] border border-[#e0b86a]/30 bg-[radial-gradient(circle_at_50%_-10%,rgba(224,184,106,0.16),transparent_45%),linear-gradient(180deg,#17130d,#0c0a08_60%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-serif text-[34px] leading-none font-semibold text-[#f7f1e3]">{title}</h3>
        {practice ? (
          <span className="rounded-full border border-[#e0b86a]/55 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">Practice</span>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-muted">{subtitle}</p>

      <label className="mt-4 flex h-12 items-center gap-2.5 rounded-2xl border border-[#e0b86a]/30 bg-black/45 px-3.5 focus-within:border-[#e0b86a]/70">
        <Search className="size-4 shrink-0 text-[#e0b86a]" aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search coin or network"
          aria-label="Search coin or network"
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[15px] text-[#f7f1e3] outline-none placeholder:text-muted"
        />
      </label>

      <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Network">
        {SEND_PICKER_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`h-10 shrink-0 rounded-full px-4 text-sm font-bold ${tab === t ? engravedGoldButton : "border border-[#e0b86a]/30 bg-black/40 text-[#f3e3bd]"}`}
          >
            {t}
          </button>
        ))}
      </div>

      {!otherTab && groups.held.length > 0 ? (
        <>
          <SectionLabel>In your wallet</SectionLabel>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {groups.held.map((item) => (
              <div
                key={item.id}
                className="relative overflow-hidden rounded-[22px] border border-[#e0b86a]/40 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,0.18),transparent_55%),linear-gradient(180deg,#1d1710,#0e0c09)] px-3 pt-5 pb-4 text-center shadow-[inset_0_1px_0_rgba(224,184,106,0.35)]"
              >
                <span aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[18px] border border-[#e0b86a]/15" />
                <div className="relative flex justify-center"><Medallion item={item} large /></div>
                <p className="relative mt-3 truncate font-serif text-[26px] leading-none font-semibold text-[#f7f1e3]">{item.symbol}</p>
                <p className="relative mx-auto mt-2 w-fit rounded-full border border-[#e0b86a]/35 px-2.5 py-0.5 text-[11px] text-[#f3e3bd]">{item.network}</p>
                <p className="relative mt-2.5 truncate text-sm text-[#f7f1e3] tabular-nums">{sendPickerBalanceLabel(item)} {item.symbol}</p>
                <p className="relative text-sm text-[#e0b86a] tabular-nums">{sendPickerUsdLabel(item)}</p>
                <button
                  type="button"
                  onClick={() => onPick(item)}
                  aria-label={`${actionLabel} ${item.symbol} on ${item.network}`}
                  className={`relative mt-3.5 h-11 w-full rounded-full text-[15px] ${engravedGoldButton}`}
                >
                  {actionLabel} →
                </button>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {otherTab && bigCards.length > 0 ? (
        <>
          <SectionLabel>{`${actionLabel} on ${tab}`}</SectionLabel>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {bigCards.map((item) => <BigCard key={item.id} item={item} actionLabel={actionLabel} onAction={() => item.gatedReason ? setGated(gated?.id === item.id ? null : item) : onPick(item)} />)}
          </div>
        </>
      ) : null}

      {!otherTab && groups.sendable.length > 0 ? (
        <>
          <SectionLabel>{sendableLabel ?? (tab === "All" || tab === "Solana" ? "Sendable on Solana" : `Sendable on ${tab}`)}</SectionLabel>
          <div className="mt-3 grid gap-2">
            {groups.sendable.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onPick(item)}
                aria-label={`${actionLabel} ${item.symbol} on ${item.network}`}
                className="flex min-h-16 items-center gap-3 rounded-2xl border border-white/10 bg-black/35 px-3.5 text-left transition-colors hover:border-[#e0b86a]/45"
              >
                <Medallion item={item} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold text-[#f7f1e3]">{item.symbol}</span>
                  <span className="mt-1 inline-block rounded-full border border-[#e0b86a]/30 px-2 py-px text-[11px] text-[#f3e3bd]">{item.network}</span>
                </span>
                {item.note ? (
                  <span className="shrink-0 text-sm text-muted">{item.note}</span>
                ) : (
                  <span className="shrink-0 text-right">
                    <span className="block text-sm text-[#f7f1e3] tabular-nums">{sendPickerBalanceLabel(item)}</span>
                    <span className="block text-[11px] text-muted tabular-nums">{sendPickerUsdLabel(item)}</span>
                  </span>
                )}
                <span aria-hidden className="shrink-0 text-lg text-[#e0b86a]">›</span>
              </button>
            ))}
          </div>
        </>
      ) : null}

      {groups.held.length === 0 && groups.sendable.length === 0 && groups.gated.length === 0 ? (
        <p className="mt-5 text-sm text-muted">No coin matches that search.</p>
      ) : null}

      <p className="mt-5 text-center text-xs text-muted">{footer}</p>

      {!otherTab && groups.gated.length > 0 ? (
        <div className="mt-3 overflow-hidden rounded-2xl border border-dashed border-[#e0b86a]/40 bg-black/35">
          {groups.gated.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-disabled="true"
              onClick={() => setGated(gated?.id === item.id ? null : item)}
              aria-label={`${item.symbol} on ${item.network}, sending coming, tap why`}
              className="flex min-h-14 w-full items-center gap-3 px-3.5 text-left [&+&]:border-t [&+&]:border-white/5"
            >
              <span className="relative shrink-0">
                <Medallion item={item} />
                <span aria-hidden className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full border border-[#e0b86a]/60 bg-[#17130d] text-[#e0b86a]">
                  <Lock className="size-2.5" aria-hidden />
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-bold text-[#f7f1e3]">{item.symbol} · {item.network}</span>
                <span className="block text-xs text-muted">sending coming</span>
              </span>
              <span className="shrink-0 text-sm font-bold text-[#e0b86a]">Tap why →</span>
            </button>
          ))}
        </div>
      ) : null}
      {gatedNames.length > 0 && gated ? (
        <p role="status" className="mt-3 rounded-control border border-[#e0b86a]/40 px-3 py-2 text-sm text-[#f3e3bd]">{gated.gatedReason}</p>
      ) : null}

      <button type="button" className="mt-4 h-12 w-full rounded-2xl border border-white/10 text-sm font-bold" onClick={onCancel}>Cancel</button>
    </div>
  );
}
