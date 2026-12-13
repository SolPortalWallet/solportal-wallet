// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { fetchTonJettons } from "@/lib/vela/ton-jettons-client";
import type { TonJettonsReply } from "@/lib/vela/ton-jettons";
import { formatPinnedUnits, pinnedJetton } from "@/lib/vela/ton-jetton-registry";
import { useTonContacts } from "@/components/vela/ton-contacts";
import { tonContactFor } from "@/lib/vela/ton-contacts";

/**
 * Read-only jettons on TON Home. Two collapsed sections:
 * pinned-jetton activity (indexer-derived, labelled as such) and "Other tokens —
 * unverified" discovery. Unverified rows have no Send/Swap button, no price and no
 * USD total, and show raw units plus the full master address, because a copycat
 * controls its own name, symbol and decimals. Unavailable is said plainly, never 0.
 */
/**
 * The one delayed /api/ton-jettons read, owned by Home so the collapsed
 * sections and the Market rows' pinned holdings share it — no second call.
 */
export function useTonJettons(address: string | null, refreshKey: string, ready: boolean): TonJettonsReply | undefined {
  const [data, setData] = useState<{ key: string; reply: TonJettonsReply } | null>(null);
  useEffect(() => {
    if (!address || !ready) return;
    const ctrl = new AbortController();
    const k = `${address}|${refreshKey}`;
    // Collapsed and non-essential, so it goes last. A fixed 3.5 s delay was
    // not last: a graph retrying under anonymous Toncenter's ~1 rps window
    // was still running when these four paced calls started stealing it
    // (phone, 2026-12-13). Home opens this gate only once the graph has
    // settled for this refresh, and latches it, so a later pill fetch never
    // aborts or repeats this read. One second clears the window first.
    const timer = window.setTimeout(() => {
      void fetchTonJettons(address, ctrl.signal).then(
        (reply) => !ctrl.signal.aborted && setData({ key: k, reply }),
      );
    }, 1_100);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
  }, [address, refreshKey, ready]);
  return data?.key === `${address}|${refreshKey}` ? data.reply : undefined;
}

export function TonJettonsSection({ reply }: { reply: TonJettonsReply | undefined }) {
  const contacts = useTonContacts();
  if (reply === undefined) return null;
  const { other, history } = reply;
  if (other === null && history === null)
    return (
      <p className="mt-3 text-xs text-muted" data-testid="ton-jettons-unavailable">
        Couldn&apos;t load other tokens or USDT activity. Tap refresh to try again.
      </p>
    );
  return (
    <>
      {history !== null && history.length > 0 ? (
        <details
          className="mt-3 rounded-card border-2 border-[#e0b86a]/45 bg-surface"
          data-testid="ton-jetton-history"
        >
          <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-semibold">
            Token activity
            <span className="ml-2 text-xs font-normal text-muted">from the Toncenter indexer</span>
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {history.map((t) => {
              const entry = pinnedJetton(t.jettonId);
              if (!entry) return null;
              const when = new Date(t.utime * 1000).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              });
              const label =
                t.direction === "in"
                  ? "Received"
                  : t.direction === "out"
                    ? "Sent"
                    : "Self transfer";
              const contact = tonContactFor(contacts, t.counterparty);
              const sign = t.direction === "in" ? "+" : t.direction === "out" ? "−" : "";
              return (
                <li key={`${t.hash}|${t.lt}|${t.direction}`}>
                  <a
                    href={`https://tonviewer.com/transaction/${t.hash}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 active:bg-white/5"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-extrabold">{label} {entry.symbol}{contact ? ` · ${contact.name}` : ""}</span>
                      <span className="block text-xs text-muted">{when}</span>
                      {t.counterparty ? <span className="block font-mono text-[10px] break-all text-muted">{t.counterparty}</span> : null}
                    </span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {sign}
                      {formatPinnedUnits(t.units, entry.decimals)} {entry.symbol}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}

      {other !== null && other.length > 0 ? (
        <details
          className="mt-3 rounded-card border border-line bg-surface"
          data-testid="ton-other-jettons"
        >
          <summary className="flex min-h-12 cursor-pointer items-center px-4 text-sm font-semibold">
            Other tokens — unverified
            <span className="ml-2 text-xs font-normal text-muted">{other.length}</span>
          </summary>
          <p className="border-t border-line px-4 py-2.5 text-xs text-pretty text-muted">
            Anyone can create a token with any name, including a fake USDT. These are view-only: no
            sending, no price. The contract address is the only identity, and amounts are raw units.
          </p>
          <ul className="divide-y divide-line border-t border-line">
            {other.map((r) => (
              <li key={r.master} className="px-4 py-3">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-semibold">
                    {r.symbol ?? "Unknown token"}
                    {r.indexerScam ? (
                      <span className="ml-2 text-xs font-medium text-red-400">
                        flagged as scam by the indexer
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums">{r.units} raw units</span>
                </span>
                {r.name ? (
                  <span className="block truncate text-xs text-muted">{r.name}</span>
                ) : null}
                <span className="block font-mono text-[10px] break-all text-muted">{r.master}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : other === null ? (
        <p className="mt-3 text-xs text-muted" data-testid="ton-other-jettons-unavailable">
          Couldn&apos;t load other tokens. Tap refresh to try again.
        </p>
      ) : null}
    </>
  );
}
