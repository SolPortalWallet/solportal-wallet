// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { PARTNER_KEY_HEADER, partnerKeyFromHash } from "@/lib/vela/partner-link";
import { claimFeesLabel, type MonthStats, type PartnerStats } from "@/lib/vela/partner-stats";

type View = { kind: "loading" } | { kind: "stats"; stats: PartnerStats } | { kind: "error"; message: string };

const NOT_FOUND = "Link not found. Ask SolPortal for a new link.";
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * /partner/link: read-only stats for one partner, opened from a private link. Large, high-contrast text,
 * one number per card. The key comes from the URL fragment and is sent only in a request header.
 */
export function PartnerLinkView() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      setView({ kind: "loading" });
      const key = partnerKeyFromHash(window.location.hash);
      if (!key) {
        setView({ kind: "error", message: NOT_FOUND });
        return;
      }
      try {
        const res = await fetch("/api/partner/link-stats", {
          method: "POST",
          headers: { [PARTNER_KEY_HEADER]: key },
          cache: "no-store",
          referrerPolicy: "no-referrer",
        });
        const body = (await res.json().catch(() => ({}))) as { stats?: PartnerStats };
        if (!live) return;
        if (res.status === 429) setView({ kind: "error", message: "Too many tries. Wait a minute, then press Refresh." });
        else if (!res.ok || !body.stats) setView({ kind: "error", message: NOT_FOUND });
        else setView({ kind: "stats", stats: body.stats });
      } catch {
        if (live) setView({ kind: "error", message: "Couldn't connect. Check your internet, then press Refresh." });
      }
    })();
    return () => {
      live = false;
    };
  }, [nonce]);

  return (
    <main className="min-h-dvh bg-black text-white" style={{ fontSize: 20, lineHeight: 1.4 }}>
      <div className="mx-auto max-w-xl px-5 pt-10 pb-16">
        <h1 className="text-4xl font-extrabold">Your SolPortal stats</h1>

        {view.kind === "loading" ? <p className="mt-8 text-2xl font-bold">Loading…</p> : null}

        {view.kind === "error" ? (
          <p role="alert" className="mt-8 rounded-2xl border-4 border-white p-6 text-2xl font-bold">
            {view.message}
          </p>
        ) : null}

        {view.kind === "stats" ? <Stats stats={view.stats} /> : null}

        {view.kind !== "loading" ? (
          <button
            type="button"
            onClick={() => setNonce((n) => n + 1)}
            className="mt-8 h-16 w-full rounded-2xl bg-white text-2xl font-extrabold text-black focus:outline-none focus-visible:ring-4 focus-visible:ring-yellow-300"
          >
            Refresh
          </button>
        ) : null}
      </div>
    </main>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border-4 border-white p-6">
      <p className="text-2xl font-bold">{label}</p>
      <p className="mt-2 text-6xl font-extrabold tabular-nums break-words">{value}</p>
    </div>
  );
}

function Month({ title, m }: { title: string; m: MonthStats }) {
  return (
    <section className="mt-10">
      <h2 className="text-3xl font-extrabold">
        {title}: {monthName(m.month)}
      </h2>
      <div className="mt-4 grid gap-4">
        <StatCard label="Swaps completed" value={String(m.swapsCompleted)} />
        <StatCard label="Swaps started" value={String(m.swapsStarted)} />
        <StatCard label="Volume (completed swaps)" value={usd(m.volumeUsd)} />
        <StatCard label="Estimated earnings" value={usd(m.earningsUsd)} />
        <StatCard label="Claim fees earned" value={claimFeesLabel(m)} />
      </div>
    </section>
  );
}

function Stats({ stats }: { stats: PartnerStats }) {
  return (
    <>
      <p className="mt-4 text-2xl font-bold">Partner code: {stats.ref}</p>
      <p className="mt-4 text-xl">
        These numbers count cross-chain swaps (SOL to GRAM) made through your link. They update when you press Refresh.
      </p>
      <Month title="This month" m={stats.thisMonth} />
      <Month title="Last month" m={stats.lastMonth} />
      <section className="mt-10 rounded-2xl border-4 border-white p-6">
        <h2 className="text-2xl font-extrabold">Your link</h2>
        <p className="mt-2 text-xl break-all">{stats.links.web}</p>
      </section>
      <p className="mt-8 text-lg">
        Months are UTC. Estimated earnings are your partner fee on completed swaps, worked out from the quote at the time of each swap.
        The Instaswap Partners Dashboard has the final figures.
      </p>
    </>
  );
}
