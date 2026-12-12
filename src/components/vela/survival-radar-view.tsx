// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solana Survival Radar (/survival-radar): market-wide launch survival analytics from
 * CoinGecko's on-chain Megafilter. Long Tail Analytics, Data & Media, built Dec 11 2026.
 * Separate from Token Check: this page never grades one token and has no buy or swap action.
 * Original CSS/SVG only, dark engraved gold, reduced motion respected.
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, Download, Radar, Share2 } from "lucide-react";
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

const GOLD = "#e0b86a";
const STATE_COLOR: Record<SurvivalState, string> = { alive: GOLD, thin: "#a97c3f", dormant: "#5a4632", unknown: "#3a3630" };
const STATE_TEXT: Record<SurvivalState, string> = { alive: "text-accent", thin: "text-amber-200/80", dormant: "text-muted", unknown: "text-muted" };
const STATES: SurvivalState[] = ["alive", "thin", "dormant", "unknown"];

/** Engraved heartline: alive share at 24h, 7d and 30d. Categorical points, real percents. */
function Heartline({ cohorts }: { cohorts: CohortReport[] }) {
  const points = cohorts.map((c, i) => ({ c, x: 50 + i * 110, y: c.percents.alive === null ? null : 96 - (Math.min(100, c.percents.alive) / 100) * 76 }));
  const line = points.filter((p) => p.y !== null).map((p) => `${p.x},${p.y}`).join(" ");
  return (
    <svg viewBox="0 0 320 130" className="w-full" role="img" aria-label={`Alive share by cohort: ${cohorts.map((c) => `${c.short} ${pct1(c.percents.alive)}`).join(", ")}`}>
      {[20, 58, 96].map((y) => (
        <line key={y} x1="24" x2="296" y1={y} y2={y} stroke="rgba(224,184,106,0.14)" strokeDasharray="2 5" />
      ))}
      {line ? <polyline points={line} fill="none" stroke={GOLD} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /> : null}
      {points.map(({ c, x, y }) => (
        <g key={c.id}>
          {y !== null ? (
            <>
              <circle cx={x} cy={y} r="11" fill="rgba(224,184,106,0.12)" stroke="rgba(224,184,106,0.45)" />
              <circle cx={x} cy={y} r="4" fill={GOLD} />
              <text x={x} y={Math.max(12, y - 18)} textAnchor="middle" fill="#f6dea2" fontSize="14" fontWeight="700">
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
    <section className="xray-glass rounded-[1.375rem] p-5" aria-label={c.label}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-semibold tracking-tight">{c.label}</h3>
        <span className="font-mono text-xs text-accent">{c.short}</span>
      </div>
      <p className="mt-1 text-xs text-muted">
        {c.sampleSize} pools sampled · {c.slicesReturned}/{c.slicesRequested} slices · {c.pagesRead} pages{c.truncated ? " · truncated" : ""}
      </p>
      {c.sampleSize ? (
        <>
          <div className="mt-4 flex h-4 overflow-hidden rounded-full border border-white/10" role="img" aria-label={STATES.map((s) => `${STATE_LABEL[s]} ${pct1(c.percents[s])}`).join(", ")}>
            {STATES.map((s) => (
              <span key={s} style={{ width: `${c.percents[s] ?? 0}%`, background: STATE_COLOR[s] }} />
            ))}
          </div>
          <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            {STATES.map((s) => (
              <li key={s} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-muted">
                  <span className="size-2 rounded-full" style={{ background: STATE_COLOR[s] }} aria-hidden />
                  {STATE_LABEL[s]}
                </span>
                <span className={`font-semibold ${STATE_TEXT[s]}`}>
                  {pct1(c.percents[s])} <span className="font-normal text-muted">({c.counts[s]})</span>
                </span>
              </li>
            ))}
          </ul>
          <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-white/[0.07] pt-3 text-center">
            <div>
              <dt className="text-[11px] text-muted">Median liquidity</dt>
              <dd className="mt-0.5 font-semibold">{usd0(c.medianLiquidityUsd)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted">Median 24h volume</dt>
              <dd className="mt-0.5 font-semibold">{usd0(c.medianVolume24hUsd)}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted">Top 10 hold</dt>
              <dd className="mt-0.5 font-semibold">{pct1(c.top10SharePct)}</dd>
            </div>
          </dl>
          {c.dexes.length ? (
            <div className="mt-4 border-t border-white/[0.07] pt-3">
              <p className="text-[11px] font-medium tracking-[0.16em] text-accent uppercase">Where they trade</p>
              <ul className="mt-2 space-y-1.5 text-sm">
                {c.dexes.slice(0, 4).map((d) => (
                  <li key={d.dexId} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate">{d.dexName}</span>
                    <span className="shrink-0 text-muted">
                      {d.pools} pools · <span className="text-accent">{pct1(d.alivePct)} alive</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">CoinGecko returned no pools for this window in this sample.</p>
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
  ctx.fillText("What survives on Solana?", 80, 185);
  result.cohorts.forEach((c, i) => {
    const y = 285 + i * 82;
    ctx.fillStyle = GOLD;
    ctx.font = "700 44px system-ui, sans-serif";
    ctx.fillText(c.short, 80, y);
    ctx.fillStyle = "#e8dcc4";
    ctx.font = "500 32px system-ui, sans-serif";
    ctx.fillText(c.sampleSize ? `${pct1(c.percents.alive)} alive · ${pct1(c.percents.dormant)} dead or dormant · ${c.sampleSize} pools` : "no pools returned", 220, y);
  });
  ctx.fillStyle = "#a99a80";
  ctx.font = "400 24px system-ui, sans-serif";
  ctx.fillText("Pools CoinGecko still returns per age window, not every launch. Not financial advice.", 80, 545);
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
        const body = (await res.json().catch(() => null)) as (SurvivalRadarResponse & { error?: string }) | null;
        if (!res.ok || !body || body.error) throw new Error(body?.error ?? "Couldn't build the radar right now.");
        return body;
      })
      .then((r) => live && setResult(r))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Couldn't build the radar right now."));
    return () => {
      live = false;
    };
  }, [tick]);

  const explorer = useMemo(() => result?.cohorts.find((c) => c.id === cohortId) ?? null, [result, cohortId]);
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
        await navigator.share({ title: "Solana Survival Radar", text: report, url: "https://app.solportalwallet.com/survival-radar" });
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
        <div className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between gap-3 px-5">
          <a href="/survival-radar" className="flex min-w-0 items-center gap-2.5" aria-label="SolPortal Survival Radar">
            <span className="relative block size-9 shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35">
              <img src="/icons/icon-512.png" alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
            </span>
            <span className="text-[17px] font-semibold tracking-tight">SolPortal</span>
            <span className="hidden h-4 w-px bg-white/15 min-[380px]:block" aria-hidden />
            <span className="hidden text-[15px] text-muted min-[380px]:block">Survival Radar</span>
          </a>
          <a href="/" className="flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 text-sm font-medium transition hover:border-accent/50 hover:text-accent">
            <ArrowLeft className="size-4" aria-hidden /> Wallet
          </a>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-xl px-5 pb-16">
        <section className="pt-10 text-center sm:pt-14">
          <span className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/[0.07] px-3 py-1 text-xs font-medium text-accent">
            <Radar className="size-3.5" aria-hidden /> Solana launch survival, measured
          </span>
          <h1 className="mt-5 text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
            What actually <span className="xray-gold-text">survives</span> on Solana?
          </h1>
          <p className="mx-auto mt-3 max-w-md text-base text-pretty text-muted">
            Pools launched today, 7 days ago and 30 days ago, counted with no liquidity floor hiding the dead ones. A sample of what CoinGecko still returns, never a census.
          </p>
          <CoinGeckoAttribution className="mt-3 text-center text-xs" />
        </section>

        {!result && !error ? (
          <div className="mt-8 rounded-card border border-line bg-surface/80 p-5 text-center text-sm text-muted" aria-busy="true">
            <Radar className="mx-auto size-6 text-accent motion-safe:animate-pulse" aria-hidden />
            <p className="mt-2">Sweeping 18 age slices of Solana pools from CoinGecko…</p>
            <CoinGeckoAttribution className="mt-2 text-center" />
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="mt-8 rounded-card border border-accent/40 bg-accent/[0.06] p-5 text-sm">
            <p className="font-semibold">Radar unavailable</p>
            <p className="mt-1 text-muted">{error}</p>
            <p className="mt-2 text-muted">Nothing is faked while the data is away. The methodology below still says exactly what will be measured.</p>
            <button type="button" onClick={() => setTick((t) => t + 1)} className="mt-3 font-medium text-accent underline">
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
            <section className="xray-glass mt-3 rounded-[1.375rem] p-5" aria-label="Alive share heartline">
              <p className="text-[11px] font-medium tracking-[0.16em] text-accent uppercase">The heartline · alive share</p>
              <Heartline cohorts={result.cohorts} />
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

            <div className="mt-4 space-y-4">
              {result.cohorts.map((c) => (
                <CohortCard key={c.id} c={c} />
              ))}
            </div>

            <section className="xray-glass mt-4 rounded-[1.375rem] p-5" aria-label="Today's Long Tail daily report">
              <h2 className="font-semibold tracking-tight">Today's Long Tail</h2>
              <pre className="mt-3 font-sans text-sm whitespace-pre-wrap text-muted">{report}</pre>
              <div className="mt-4 grid grid-cols-3 gap-2">
                <button type="button" onClick={() => void share()} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-accent/50 text-sm font-semibold text-accent">
                  <Share2 className="size-4" aria-hidden /> Share
                </button>
                <button type="button" onClick={() => void copy()} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-line text-sm font-medium">
                  <Copy className="size-4" aria-hidden /> {copied ? "Copied" : "Copy"}
                </button>
                <button type="button" onClick={() => downloadCard(result)} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-line text-sm font-medium">
                  <Download className="size-4" aria-hidden /> Card
                </button>
              </div>
              <CoinGeckoAttribution className="mt-4" />
            </section>

            <section className="mt-8" aria-label="Explore the sample">
              <h2 className="text-xl font-semibold tracking-tight">Explore the sample</h2>
              <div className="mt-3 flex gap-2" role="tablist" aria-label="Cohort">
                {result.cohorts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={cohortId === c.id}
                    onClick={() => setCohortId(c.id)}
                    className={`h-10 rounded-full border px-4 text-sm font-semibold ${cohortId === c.id ? "border-accent bg-accent/[0.1] text-accent" : "border-line text-muted"}`}
                  >
                    {c.short}
                  </button>
                ))}
              </div>
              <ul className="mt-3 space-y-2">
                {(explorer?.pools ?? []).slice(0, 30).map((p) => (
                  <li key={p.address} className="rounded-card border border-line bg-surface/70 p-3.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate font-medium">{p.baseSymbol ?? p.name}</span>
                      <span className={`shrink-0 text-xs font-semibold ${STATE_TEXT[p.state]}`}>{STATE_LABEL[p.state]}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {p.dexName ?? "DEX unknown"} · {ageLabel(p.createdAt, result.generatedAt)} · liquidity {usd0(p.liquidityUsd)} · 24h volume {usd0(p.volume24hUsd)}
                    </p>
                    {p.baseTokenAddress ? (
                      <a href={`/token-check?address=${encodeURIComponent(p.baseTokenAddress)}`} className="mt-1.5 inline-block text-xs font-medium text-accent">
                        Check this one token in Token Check →
                      </a>
                    ) : null}
                  </li>
                ))}
              </ul>
              {explorer && explorer.pools.length > 30 ? <p className="mt-2 text-xs text-muted">Showing 30 of {explorer.pools.length} sampled pools. The counts above use the whole sample.</p> : null}
              <CoinGeckoAttribution className="mt-3" />
            </section>
          </>
        ) : null}

        <section className="mt-10" aria-labelledby="sr-method">
          <p className="font-mono text-[11px] font-medium tracking-[0.2em] text-accent uppercase">Methodology</p>
          <h2 id="sr-method" className="mt-2 text-2xl font-semibold tracking-tight">
            Exactly what was counted
          </h2>
          <ul className="mt-4 space-y-2.5 text-sm text-pretty text-muted">
            {(result?.methodology ?? []).map((m) => (
              <li key={m}>{m}</li>
            ))}
            {!result ? <li>CoinGecko Megafilter age cohorts at about 24 hours, 7 days and 30 days, six 4-hour slices each, at most 2 pages per slice, no liquidity or volume floor in the denominator, deduped by pool address, missing data unknown. Full methodology loads with the report and lives in the README.</li> : null}
          </ul>
          <p className="mt-4 text-xs text-muted">{result?.disclaimer ?? "Analytics, not financial advice. Survival states are SolPortal's own labels, not CoinGecko fields or a reason to buy anything."}</p>
          <CoinGeckoAttribution className="mt-3" />
        </section>
      </main>
    </div>
  );
}
