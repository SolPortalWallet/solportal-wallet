// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import { openedInTelegram, telegramWebApp } from "@/lib/telegram/mini-app";
import { PARTNER_LOGIN_KEY, loginFromLocation, telegramLoginUrl, type LoginPayload } from "@/lib/vela/partner-login";
import { claimFeesLabel, type MonthStats, type PartnerStats } from "@/lib/vela/partner-stats";
import { GhostButton } from "@/components/vela/ui";

const GOLD = "#e0b86a";

type Auth = { initData: string } | { login: LoginPayload };
type View =
  | { kind: "loading" }
  | { kind: "signin"; url: string | null }
  | { kind: "stats"; stats: PartnerStats }
  | { kind: "not-partner" }
  | { kind: "error"; message: string };

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function waitForInitData(ms = 3_000): Promise<string | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const d = telegramWebApp()?.initData;
    if (d) return d;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

async function signInUrl(): Promise<string | null> {
  try {
    const res = await fetch("/api/partner/config", { cache: "no-store" });
    const body = (await res.json()) as { botId?: string };
    return body.botId ? telegramLoginUrl(body.botId, window.location.origin) : null;
  } catch {
    return null;
  }
}

/** /partner: a game or channel partner signs in with Telegram and sees only their own referral stats. */
export function PartnerView() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [nonce, setNonce] = useState(0);
  // Signed Telegram login, page memory only: Refresh reuses it, a reload signs in again
  // (inside Telegram initData is read fresh each load). Never web storage.
  const loginRef = useRef<LoginPayload | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      setView({ kind: "loading" });
      let auth: Auth | null = null;
      try {
        sessionStorage.removeItem(PARTNER_LOGIN_KEY); // scrub payloads stored by older builds
      } catch {
        /* storage blocked: nothing stored to scrub */
      }
      if (openedInTelegram()) {
        const initData = await waitForInitData();
        if (initData) auth = { initData };
      }
      if (!auth) {
        const fromUrl = loginFromLocation({ search: window.location.search, hash: window.location.hash });
        if (fromUrl) {
          loginRef.current = fromUrl;
          window.history.replaceState(null, "", "/partner");
        }
        const login = loginRef.current;
        if (login) auth = { login };
      }
      if (!auth) {
        const url = await signInUrl();
        if (live) setView({ kind: "signin", url });
        return;
      }
      try {
        const res = await fetch("/api/partner/stats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(auth), cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { partner?: boolean; stats?: PartnerStats; error?: string };
        if (!live) return;
        if (res.status === 401) {
          loginRef.current = null;
          setView({ kind: "signin", url: await signInUrl() });
        } else if (!res.ok) setView({ kind: "error", message: body.error ?? "Couldn't load your stats." });
        else if (body.partner && body.stats) setView({ kind: "stats", stats: body.stats });
        else setView({ kind: "not-partner" });
      } catch {
        if (live) setView({ kind: "error", message: "Network error. Check your connection." });
      }
    })();
    return () => {
      live = false;
    };
  }, [nonce]);

  return (
    <div className="app-frame min-h-dvh overflow-x-hidden text-fg">
      <div className="safe-page-top mx-auto max-w-md px-5 pb-12">
        <p className="font-mono text-[10px] tracking-widest uppercase" style={{ color: GOLD }}>
          SolPortal partners
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Your SOL → GRAM referrals</h1>

        {view.kind === "loading" ? (
          <p className="mt-6 flex items-center gap-2 text-sm text-muted">
            <RefreshCw className="size-4 animate-spin" aria-hidden /> Loading…
          </p>
        ) : null}

        {view.kind === "signin" ? (
          <div className="mt-6 rounded-card border border-[#e0b86a]/30 bg-surface p-4 text-sm">
            <p>Sign in with the Telegram account your partner link is registered to. Only your own numbers are shown.</p>
            {view.url ? (
              <a href={view.url} className="mt-4 flex h-12 items-center justify-center rounded-control bg-accent font-semibold text-on-accent">
                Sign in with Telegram
              </a>
            ) : (
              <p className="mt-3 text-xs text-danger">Telegram sign-in isn't available right now.</p>
            )}
            <p className="mt-3 text-xs text-muted">
              Or send /partner to{" "}
              <a href="https://t.me/SolPortalWalletbot" className="underline" target="_blank" rel="noreferrer">
                @SolPortalWalletbot
              </a>
              .
            </p>
          </div>
        ) : null}

        {view.kind === "not-partner" ? (
          <p className="mt-6 rounded-card border border-line bg-surface p-4 text-sm">
            This Telegram account isn't set up as a SolPortal partner. Message @solportalwallet if you'd like a partner link.
          </p>
        ) : null}

        {view.kind === "error" ? <p className="mt-6 rounded-control border border-danger px-3 py-2 text-sm text-danger">{view.message}</p> : null}

        {view.kind === "stats" ? <Stats stats={view.stats} /> : null}

        {view.kind === "stats" || view.kind === "error" ? (
          <div className="mt-4">
            <GhostButton onClick={() => setNonce((n) => n + 1)} className="h-10 text-sm">
              <RefreshCw className="mr-1.5 size-4" aria-hidden /> Refresh
            </GhostButton>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LinkRow({ label, url }: { label: string; url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate font-mono text-xs" style={{ color: GOLD }}>
          {url} <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      </div>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true), () => undefined)}
        className="grid size-9 shrink-0 place-items-center rounded-full border border-line text-muted"
      >
        {copied ? <span className="text-[10px]">✓</span> : <Copy className="size-3.5" aria-hidden />}
      </button>
    </div>
  );
}

function MonthCard({ title, m }: { title: string; m: MonthStats }) {
  const rows: [string, string][] = [
    ["Swaps started", String(m.swapsStarted)],
    ["Swaps completed", String(m.swapsCompleted)],
    ["Volume (completed)", usd(m.volumeUsd)],
    ["Est. earnings", usd(m.earningsUsd)],
    ["Claim fees earned", claimFeesLabel(m)],
  ];
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <p className="text-xs font-medium text-muted">
        {title} · {m.month} (UTC)
      </p>
      <dl className="mt-2 space-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted">{k}</dt>
            <dd className="font-semibold tabular-nums" style={k === "Est. earnings" ? { color: GOLD } : undefined}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Stats({ stats }: { stats: PartnerStats }) {
  return (
    <>
      <div className="mt-6 rounded-card border border-[#e0b86a]/30 bg-surface px-4 py-2">
        <p className="pt-2 text-sm font-semibold">Partner code: {stats.ref}</p>
        <LinkRow label="Telegram link" url={stats.links.telegram} />
        <LinkRow label="Web link" url={stats.links.web} />
      </div>
      <div className="mt-3 grid gap-3">
        <MonthCard title="This month" m={stats.thisMonth} />
        <MonthCard title="Last month" m={stats.lastMonth} />
      </div>
      <p className="mt-3 text-xs text-muted">Earnings are your Sub-Partner Fee on completed swaps, estimated from quotes. Instaswap's Partners Dashboard is final.</p>
    </>
  );
}
