// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana Survival Radar (/survival-radar): sampled launch survival analytics from
 * CoinGecko's on-chain Megafilter. Long Tail Analytics, Data & Media, built Dec 11 2026.
 * Separate from Token Check: this page never grades one token and has no buy or swap action.
 * Original CSS/SVG only, dark engraved gold, reduced motion respected.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, Radar, Share2 } from "lucide-react";
import { CoinGeckoAttribution } from "@/components/vela/token-check-ui";
import {
  STATE_LABEL,
  dailyReportText,
  pct1,
  usd0,
  type CohortReport,
  type SurvivalCohortId,
  type SurvivalRadarResponse,
  type SurvivalState,
} from "@/lib/vela/survival-radar";
import { ToolWalletBack } from "@/components/vela/tool-wallet-back";

const GOLD = "#e0b86a";
const STATE_COLOR: Record<SurvivalState, string> = {
  alive: GOLD,
  thin: "#a97c3f",
  dormant: "#5a4632",
  unknown: "#3a3630",
};
const STATE_TEXT: Record<SurvivalState, string> = {
  alive: "text-accent",
  thin: "text-amber-200/80",
  dormant: "text-muted",
  unknown: "text-muted",
};
const STATES: SurvivalState[] = ["alive", "thin", "dormant", "unknown"];
/* Token Check shells, with Joe's bold gold frame. Utilities win over the components layer. */
const PANEL = "tc-panel border-2 border-accent/60";
const COHORT_ART: Record<SurvivalCohortId, string> = {
  day: "/token-check-art/check-trading.svg",
  week: "/token-check-art/check-age.svg",
  month: "/token-check-art/pools.svg",
};

/** Original engraved art already in the repo. Decorative and fail-soft: data never depends on it.
 * The Radar hero adds a slow CSS sweep, pulse rings and blips over the dial; it is decoration,
 * not a live-data claim, pauses offscreen, and stops for reduced motion (styles.css). */
function ArtBanner({ src, tall = false, radar = false }: { src: string; tall?: boolean; radar?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!radar || !ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.05 });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [radar]);
  if (failed) return null;
  return (
    <div ref={ref} className="relative -mx-5 -mt-5 mb-5 overflow-hidden sm:-mx-6 sm:-mt-6" aria-hidden>
      <img
        src={src}
        alt=""
        width={800}
        height={500}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={`w-full object-cover object-center ${tall ? "aspect-[16/10] max-h-96" : "aspect-[16/7] max-h-56"}`}
      />
      {radar ? (
        <span className={`radar-motion ${visible ? "" : "radar-motion--paused"}`}>
          <span className="radar-motion__dial">
            <span className="radar-motion__sweep" />
            <span className="radar-motion__ring" />
            <span className="radar-motion__ring radar-motion__ring--2" />
            <span className="radar-motion__blip" style={{ left: "68%", top: "30%" }} />
            <span className="radar-motion__blip radar-motion__blip--2" style={{ left: "31%", top: "62%" }} />
            <span className="radar-motion__blip radar-motion__blip--3" style={{ left: "61%", top: "74%" }} />
          </span>
        </span>
      ) : null}
      <span className="absolute inset-0 bg-[linear-gradient(180deg,rgb(7_5_4/0.05),transparent_35%,rgb(10_8_6/0.78)_84%,rgb(10_8_6)_100%)]" />
      <span className="absolute inset-x-0 bottom-0 h-0.5 bg-accent/70" />
    </div>
  );
}

function Logo({ className = "size-12" }: { className?: string }) {
  return (
    <span
      className={`relative block shrink-0 overflow-hidden rounded-full bg-black ring-2 ring-accent/70 ${className}`}
    >
      <img
        src="/icons/icon-512.png"
        alt=""
        width={512}
        height={512}
        className="size-full scale-[1.3] object-cover"
      />
    </span>
  );
}

/** Real wallet route only. Radar itself stays read-only and never asks for a wallet. */
function WalletCta() {
  return (
    <section
      className={`${PANEL} mt-6 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6`}
      aria-label="SolPortal wallet"
    >
      <div className="flex min-w-0 items-center gap-4">
        <Logo className="size-14" />
        <div className="min-w-0">
          <p className="tc-eyebrow">SolPortal wallet</p>
          <p className="mt-1 text-lg font-extrabold tracking-tight text-pretty">
            Check the token before you swap.
          </p>
          <p className="mt-0.5 text-sm font-medium text-pretty text-muted">
            Radar is read-only — no wallet required. Open SolPortal only if you want one.
          </p>
        </div>
      </div>
      <a
        href="/"
        className="xray-cta flex h-12 shrink-0 items-center justify-center rounded-2xl border-2 border-accent px-6 text-sm font-extrabold text-on-accent"
      >
        Open SolPortal (optional)
      </a>
    </section>
  );
}

/** Engraved heartline: alive share at 24h, 7d and 30d. Categorical points, real percents. */
function Heartline({ cohorts }: { cohorts: CohortReport[] }) {
  const points = cohorts.map((c, i) => ({
    c,
    x: 50 + i * 110,
    y: c.percents.alive === null ? null : 96 - (Math.min(100, c.percents.alive) / 100) * 76,
  }));
  const line = points
    .filter((p) => p.y !== null)
    .map((p) => `${p.x},${p.y}`)
    .join(" ");
  return (
    <svg
      viewBox="0 0 320 130"
      className="w-full"
      role="img"
      aria-label={`Alive share by cohort: ${cohorts.map((c) => `${c.short} ${pct1(c.percents.alive)}`).join(", ")}`}
    >
      {[20, 58, 96].map((y) => (
        <line
          key={y}
          x1="24"
          x2="296"
          y1={y}
          y2={y}
          stroke="rgba(224,184,106,0.14)"
          strokeDasharray="2 5"
        />
      ))}
      {line ? (
        <polyline
          points={line}
          fill="none"
          stroke={GOLD}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {points.map(({ c, x, y }) => (
        <g key={c.id}>
          {y !== null ? (
            <>
              <circle
                cx={x}
                cy={y}
                r="11"
                fill="rgba(224,184,106,0.12)"
                stroke="rgba(224,184,106,0.45)"
              />
              <circle cx={x} cy={y} r="4" fill={GOLD} />
              <text
                x={x}
                y={Math.max(12, y - 18)}
                textAnchor="middle"
                fill="#f6dea2"
                fontSize="14"
                fontWeight="700"
              >
                {pct1(c.percents.alive)}
              </text>
            </>
          ) : (
            <text x={x} y="62" textAnchor="middle" fill="#8a8073" fontSize="12">
              no data
            </text>
          )}
          <text x={x} y="120" textAnchor="middle" fill="#b8ab94" fontSize="12" fontWeight="600">
            {c.short}
          </text>
        </g>
      ))}
    </svg>
  );
}

function CohortCard({ c }: { c: CohortReport }) {
  return (
    <section className={`${PANEL} p-5 sm:p-6`} aria-label={c.label}>
      <ArtBanner src={COHORT_ART[c.id]} />
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-xl font-extrabold tracking-tight">{c.label}</h3>
        <span className="rounded-full border-2 border-accent/60 px-3 py-1 font-mono text-sm font-extrabold text-accent">
          {c.short}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        {c.sampleSize} pools sampled · {c.slicesReturned}/{c.slicesRequested} slices · {c.pagesRead}{" "}
        pages{c.truncated ? " · truncated" : ""}
      </p>
      {c.sampleSize ? (
        <>
          <div
            className="mt-5 flex h-6 overflow-hidden rounded-full border-2 border-accent/50"
            role="img"
            aria-label={STATES.map((s) => `${STATE_LABEL[s]} ${pct1(c.percents[s])}`).join(", ")}
          >
            {STATES.map((s) => (
              <span
                key={s}
                style={{ width: `${c.percents[s] ?? 0}%`, background: STATE_COLOR[s] }}
              />
            ))}
          </div>
          <ul className="mt-4 grid grid-cols-2 gap-3 text-sm">
            {STATES.map((s) => (
              <li key={s} className="rounded-2xl border-2 border-accent/25 bg-black/35 p-3">
                <span className="flex items-center gap-1.5 text-muted">
                  <span
                    className="size-2 rounded-full"
                    style={{ background: STATE_COLOR[s] }}
                    aria-hidden
                  />
                  {STATE_LABEL[s]}
                </span>
                <span
                  className={`mt-1 block text-2xl font-extrabold tracking-tight ${STATE_TEXT[s]}`}
                >
                  {pct1(c.percents[s])}{" "}
                  <span className="text-xs font-bold text-muted">({c.counts[s]})</span>
                </span>
              </li>
            ))}
          </ul>
          <dl className="mt-5 grid grid-cols-3 gap-3 border-t-2 border-accent/25 pt-4 text-center">
            <div>
              <dt className="text-[11px] text-muted">Median liquidity</dt>
              <dd className="mt-1 text-lg font-extrabold tracking-tight">
                {usd0(c.medianLiquidityUsd)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted">Median 24h volume</dt>
              <dd className="mt-1 text-lg font-extrabold tracking-tight">
                {usd0(c.medianVolume24hUsd)}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted">Top 10 hold</dt>
              <dd className="mt-1 text-lg font-extrabold tracking-tight">
                {pct1(c.top10SharePct)}
              </dd>
            </div>
          </dl>
          {c.dexes.length ? (
            <div className="mt-5 border-t-2 border-accent/25 pt-4">
              <p className="text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                Where they trade
              </p>
              <ul className="mt-2 space-y-1.5 text-sm">
                {c.dexes.slice(0, 4).map((d) => (
                  <li key={d.dexId} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate">{d.dexName}</span>
                    <span className="shrink-0 text-muted">
                      {d.pools} pools ·{" "}
                      <span className="text-accent">{pct1(d.alivePct)} alive</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">
          CoinGecko returned no pools for this window in this sample.
        </p>
      )}
      <CoinGeckoAttribution className="mt-4" />
    </section>
  );
}

function ageLabel(createdAt: number | null, now: number): string {
  if (createdAt === null) return "age unknown";
  const hours = Math.max(0, (now - createdAt) / 3_600_000);
  return hours < 48 ? `${Math.round(hours)}h old` : `${Math.round(hours / 24)}d old`;
}

/** Client-generated report card. No dependency, no extra request, attribution burned in. */
function downloadCard(result: SurvivalRadarResponse) {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#0a0806";
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = "rgba(224,184,106,0.55)";
  ctx.lineWidth = 3;
  ctx.strokeRect(36, 36, 1128, 558);
  ctx.fillStyle = GOLD;
  ctx.font = "600 26px system-ui, sans-serif";
  ctx.fillText("SOLPORTAL · SURVIVAL RADAR", 80, 110);
  ctx.fillStyle = "#f6ead2";
  ctx.font = "700 58px system-ui, sans-serif";
  ctx.fillText("New pools: still active?", 80, 185);
  result.cohorts.forEach((c, i) => {
    const y = 285 + i * 82;
    ctx.fillStyle = GOLD;
    ctx.font = "700 44px system-ui, sans-serif";
    ctx.fillText(c.short, 80, y);
    ctx.fillStyle = "#e8dcc4";
    ctx.font = "500 32px system-ui, sans-serif";
    ctx.fillText(
      c.sampleSize
        ? `${pct1(c.percents.alive)} alive · ${pct1(c.percents.dormant)} dead or dormant · ${c.sampleSize} pools`
        : "no pools returned",
      220,
      y,
    );
  });
  ctx.fillStyle = "#a99a80";
  ctx.font = "400 24px system-ui, sans-serif";
  ctx.fillText(
    "Pools CoinGecko still returns per age window, not every launch. Not financial advice.",
    80,
    545,
  );
  ctx.fillText("Data provided by CoinGecko · app.solportalwallet.com/survival-radar", 80, 582);
  const a = document.createElement("a");
  a.href = canvas.toDataURL("image/png");
  a.download = "solportal-survival-radar.png";
  a.click();
}

export function SurvivalRadarView() {
  const [result, setResult] = useState<SurvivalRadarResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [cohortId, setCohortId] = useState<SurvivalCohortId>("month");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setError(null);
    fetch("/api/survival-radar")
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          (SurvivalRadarResponse & { error?: string }) | null;
        if (!res.ok || !body || body.error)
          throw new Error(body?.error ?? "Couldn't build the radar right now.");
        return body;
      })
      .then((r) => live && setResult(r))
      .catch(
        (e: unknown) =>
          live && setError(e instanceof Error ? e.message : "Couldn't build the radar right now."),
      );
    return () => {
      live = false;
    };
  }, [tick]);

  const explorer = useMemo(
    () => result?.cohorts.find((c) => c.id === cohortId) ?? null,
    [result, cohortId],
  );
  const report = result ? dailyReportText(result) : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
    } catch {
      /* clipboard blocked; the report text stays visible to copy by hand */
    }
  };
  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Solana Survival Radar",
          text: report,
          url: "https://app.solportalwallet.com/survival-radar",
        });
        return;
      } catch {
        /* dismissed or unsupported; fall through to copy */
      }
    }
    await copy();
  };

  return (
    <div className="app-frame min-h-dvh overflow-x-hidden text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__grain" />
      </div>
      <header className="safe-header sticky top-0 z-30 border-b border-white/[0.06] bg-[#070605]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-5">
          <a
            href="/survival-radar"
            className="flex min-w-0 items-center gap-2.5"
            aria-label="SolPortal Survival Radar"
          >
            <Logo className="size-9" />
            <span className="text-[17px] font-extrabold tracking-tight">SolPortal</span>
            <span className="hidden h-4 w-px bg-white/15 min-[380px]:block" aria-hidden />
            <span className="hidden text-[15px] text-muted min-[380px]:block">Survival Radar</span>
          </a>
          <ToolWalletBack />
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-xl px-5 pb-16">
        <section className="tc-instrument mt-6 border-2 border-accent/70 p-5 text-center sm:mt-8 sm:p-6">
          <ArtBanner src="/more-art/survival-radar.svg" tall radar />
          <Logo className="mx-auto -mt-12 size-20 shadow-[0_0_36px_rgb(224_184_106/0.35)]" />
          <span className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/[0.07] px-3 py-1 text-xs font-medium text-accent">
            <Radar className="size-3.5" aria-hidden /> Solana launch survival · a labeled sample
          </span>
          <h1 className="mt-5 text-[38px] leading-[1.04] font-extrabold tracking-[-0.03em] text-balance sm:text-5xl">
            How many new pools are <span className="xray-gold-text">still active?</span>
          </h1>
          <p className="mx-auto mt-3 max-w-md text-base text-pretty text-muted">
            Pools launched today, 7 days ago and 30 days ago — different launch days side by
            side, not the same pools followed over time. Counted with no liquidity floor hiding
            the dead ones. A sample of what CoinGecko still returns, never a census.
          </p>
          <CoinGeckoAttribution className="mt-3 text-center text-xs" />
        </section>

        {!result && !error ? (
          <div
            className={`${PANEL} mt-8 p-6 text-center text-sm font-medium text-muted`}
            aria-busy="true"
          >
            <Radar className="mx-auto size-6 text-accent motion-safe:animate-pulse" aria-hidden />
            <p className="mt-2">Sweeping 18 age slices of Solana pools from CoinGecko…</p>
            <CoinGeckoAttribution className="mt-2 text-center" />
          </div>
        ) : null}
        {error ? (
          <div role="alert" className={`${PANEL} mt-8 p-6 text-sm`}>
            <p className="font-semibold">Radar unavailable</p>
            <p className="mt-1 text-muted">{error}</p>
            <p className="mt-2 text-muted">
              Nothing is faked while the data is away. The methodology below still says exactly what
              will be counted.
            </p>
            <button
              type="button"
              onClick={() => setTick((t) => t + 1)}
              className="mt-3 font-medium text-accent underline"
            >
              Try again
            </button>
          </div>
        ) : null}

        {result ? (
          <>
            <p className="mt-6 text-center text-xs text-muted">
              Updated {new Date(result.generatedAt).toLocaleString()} · coverage {result.coverage}
              {result.cohorts.some((c) => c.truncated) ? " · some slices truncated" : ""}
            </p>
            <section
              className="tc-instrument mt-4 border-2 border-accent/70 p-5 sm:p-6"
              aria-label="Alive share heartline"
            >
              <p className="text-[11px] font-medium tracking-[0.16em] text-accent uppercase">
                The heartline · alive share
              </p>
              <Heartline cohorts={result.cohorts} />
              <div className="mb-5 grid grid-cols-3 gap-3">
                {result.cohorts.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-2xl border-2 border-accent/45 bg-black/40 px-2 py-4 text-center"
                  >
                    <p className="font-mono text-xs font-extrabold tracking-[0.18em] text-accent">
                      {c.short}
                    </p>
                    <p className="mt-1 text-3xl font-extrabold tracking-tight text-accent sm:text-4xl">
                      {pct1(c.percents.alive)}
                    </p>
                    <p className="mt-1 text-[11px] font-bold tracking-wide text-muted uppercase">
                      alive
                    </p>
                  </div>
                ))}
              </div>
              <div className="space-y-2 text-sm text-pretty">
                {result.insight.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
              {result.notes.length ? (
                <ul className="mt-3 space-y-1 text-xs text-muted">
                  {result.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              ) : null}
              <CoinGeckoAttribution className="mt-4" />
            </section>

            <div className="mt-8 space-y-8">
              {result.cohorts.map((c) => (
                <CohortCard key={c.id} c={c} />
              ))}
            </div>

            <section
              className={`${PANEL} mt-8 p-5 sm:p-6`}
              aria-label="Today's Long Tail daily report"
            >
              <ArtBanner src="/token-check-art/check-liquidity.svg" />
              <h2 className="text-2xl font-extrabold tracking-tight">Today's Long Tail</h2>
              <pre className="mt-3 font-sans text-sm whitespace-pre-wrap text-muted">{report}</pre>
              <div className="mt-4 grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => void share()}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-control border-2 border-accent text-sm font-extrabold text-accent"
                >
                  <Share2 className="size-4" aria-hidden /> Share
                </button>
                <button
                  type="button"
                  onClick={() => void copy()}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-control border-2 border-accent/40 text-sm font-bold"
                >
                  <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={() => downloadCard(result)}
                  className="flex h-11 items-center justify-center gap-1.5 rounded-control border-2 border-accent/40 text-sm font-bold"
                >
                  <Download className="size-4" aria-hidden /> Card
                </button>
              </div>
              <CoinGeckoAttribution className="mt-4" />
            </section>

            <section className={`${PANEL} mt-8 p-5 sm:p-6`} aria-label="Explore the sample">
              <h2 className="text-2xl font-extrabold tracking-tight">Explore the sample</h2>
              <div className="mt-3 flex gap-2" role="tablist" aria-label="Cohort">
                {result.cohorts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={cohortId === c.id}
                    onClick={() => setCohortId(c.id)}
                    className={`h-11 rounded-full border-2 px-5 text-sm font-extrabold ${cohortId === c.id ? "border-accent bg-accent/[0.1] text-accent" : "border-line text-muted"}`}
                  >
                    {c.short}
                  </button>
                ))}
              </div>
              <ul className="mt-3 space-y-2">
                {(explorer?.pools ?? []).slice(0, 30).map((p) => (
                  <li
                    key={p.address}
                    className="rounded-2xl border-2 border-accent/30 bg-black/35 p-4"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{p.baseSymbol ?? p.name}</span>
                      <span className={`shrink-0 text-xs font-semibold ${STATE_TEXT[p.state]}`}>
                        {STATE_LABEL[p.state]}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {p.dexName ?? "DEX unknown"} · {ageLabel(p.createdAt, result.generatedAt)} ·
                      liquidity {usd0(p.liquidityUsd)} · 24h volume {usd0(p.volume24hUsd)}
                    </p>
                    {p.baseTokenAddress ? (
                      <a
                        href={`/token-check?address=${encodeURIComponent(p.baseTokenAddress)}`}
                        className="mt-1.5 inline-block text-xs font-medium text-accent"
                      >
                        Check this one token in Token Check →
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
              {explorer && explorer.pools.length > 30 ? (
                <p className="mt-2 text-xs text-muted">
                  Showing 30 of {explorer.pools.length} sampled pools. The counts above use the
                  whole sample.
                </p>
              ) : null}
              <CoinGeckoAttribution className="mt-3" />
            </section>
          </>
        ) : null}

        <section className={`${PANEL} mt-8 p-5 sm:p-6`} aria-labelledby="sr-method">
          <p className="font-mono text-[11px] font-medium tracking-[0.2em] text-accent uppercase">
            Methodology
          </p>
          <h2 id="sr-method" className="mt-2 text-2xl font-extrabold tracking-tight">
            Exactly what was counted
          </h2>
          <ul className="mt-4 space-y-2.5 text-sm text-pretty text-muted">
            {(result?.methodology ?? []).map((m) => (
              <li key={m}>{m}</li>
            ))}
            {!result ? (
              <li>
                CoinGecko Megafilter age cohorts at about 24 hours, 7 days and 30 days, six 4-hour
                slices each, at most 2 pages per slice, no liquidity or volume floor in the
                denominator, deduped by pool address, missing data unknown. The full methodology
                loads with the report.
              </li>
            ) : null}
          </ul>
          <p className="mt-4 text-sm">
            <a
              href="https://github.com/SolPortalWallet/solportal-wallet#methodology-and-limits"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-accent underline"
            >
              Full methodology and limits in the README
            </a>
          </p>
          <p className="mt-4 text-xs text-muted">
            {result?.disclaimer ??
              "Analytics, not financial advice. Survival states are SolPortal's own labels, not CoinGecko fields or a reason to buy anything."}
          </p>
          <CoinGeckoAttribution className="mt-3" />
        </section>
        <WalletCta />
      </main>
    </div>
  );
}
