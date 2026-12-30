// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Original CSS/SVG Trap Map instruments: engraved gold, drawn from the data Token Check already
 * returned. No new data requests, dependencies, tracking, wallet data, images or safety score.
 * The tc-* shells live in styles.css (components layer, no padding/width of their own).
 */
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Check, Copy, Download, Share2 } from "lucide-react";
import { crediblePoolSelection, creditedPools, estimatedExit, pctText, totalLiquidity, usdShort, type TokenCheckResponse } from "@/lib/vela/token-check";
import { tokenCheckInsights, type TrapStatus } from "@/lib/vela/token-check-insights";
import { tokenCheckXIntentUrl } from "@/lib/vela/token-check-share";
import { useVisibility } from "@/lib/telegram/mode";
import { geckoPoolUrl, solscanAccountUrl, solscanTokenUrl, trapSectionId } from "@/lib/vela/token-check-links";
import { TC_LINK, TcChip, TcCopy, TcExt, tcScrollTo } from "@/components/vela/token-check-link";

/** The real SolPortal logo, same asset as the landing/scanning dial. Still, never spinning. */
export const SOLPORTAL_LOGO = "/icons/icon-512.png";

const STATUS: Record<TrapStatus, { label: string; color: string; text: string; border: string }> = {
  good: { label: "Looks stronger", color: "#5ee0a0", text: "text-emerald-300", border: "border-emerald-400/35" },
  info: { label: "Know this", color: "#e0b86a", text: "text-accent", border: "border-accent/40" },
  caution: { label: "Caution", color: "#f5c451", text: "text-amber-300", border: "border-amber-400/40" },
  danger: { label: "Danger", color: "#ff6b4a", text: "text-danger", border: "border-danger/45" },
  unknown: { label: "Unknown", color: "#8d8577", text: "text-muted", border: "border-line" },
};

/* Radar geometry. The viewBox is deliberately wider than the engraved dial (rings end at
 * r=126 around 180,172) so every label sits in clear space: Liquidity centred at the top,
 * Trading/Holders hard against the left/right edges at dial height, Age/Controls below.
 * At a 320px phone the dial still renders ~200px across and the 13.5px labels ~11px. */
const CX = 180;
const CY = 172;
const R = 98;
const LABELS: { x: number; y: number; anchor: "start" | "middle" | "end" }[] = [
  { x: CX, y: 28, anchor: "middle" },
  { x: 354, y: 124, anchor: "end" },
  { x: 268, y: 320, anchor: "middle" },
  { x: 92, y: 320, anchor: "middle" },
  { x: 6, y: 124, anchor: "start" },
];
const NUMERALS = ["I", "II", "III", "IV", "V"];

function point(i: number, reach: number, radius = R) {
  const angle = -Math.PI / 2 + (i * Math.PI * 2) / 5;
  return { x: CX + Math.cos(angle) * radius * reach, y: CY + Math.sin(angle) * radius * reach };
}
const pentagon = (reach: number) => Array.from({ length: 5 }, (_, i) => point(i, reach)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/** Original engraved section art. Decorative: if it fails to load the data carries on alone. */
function ArtBanner({ src, children }: { src: string; children?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return children ? <div className="mb-4">{children}</div> : null;
  return (
    <div className="relative -mx-5 -mt-5 mb-4 overflow-hidden sm:-mx-6 sm:-mt-6">
      <img src={src} alt="" width={800} height={500} loading="lazy" decoding="async" onError={() => setFailed(true)} className="aspect-[16/9] max-h-80 w-full object-cover object-center" />
      <span aria-hidden className="absolute inset-0 bg-[linear-gradient(180deg,rgb(7_5_4/0.08),transparent_38%,rgb(10_8_6/0.72)_82%,rgb(10_8_6)_100%)]" />
      <span aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-accent/35" />
      {children ? <div className="absolute right-4 bottom-3">{children}</div> : null}
    </div>
  );
}

function Section({ title, sub, art, artChip, id, children }: { title: string; sub?: string; art?: string; artChip?: ReactNode; id?: string; children: ReactNode }) {
  return (
    <section id={id} className="tc-panel min-w-0 scroll-mt-24 p-5 sm:p-6">
      {art ? <ArtBanner src={art}>{artChip}</ArtBanner> : null}
      <div className="flex items-center gap-3">
        <h3 className="shrink-0 text-lg font-bold tracking-tight sm:text-xl">{title}</h3>
        <span aria-hidden className="h-px min-w-6 flex-1 bg-gradient-to-r from-accent/45 via-accent/15 to-transparent" />
        <span aria-hidden className="size-1.5 shrink-0 rotate-45 bg-accent/70" />
      </div>
      {sub ? <p className="mt-2 text-[13px] leading-relaxed text-pretty text-muted">{sub}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/**
 * The Trap Map as two clear cards — the dial on its own, then the five-check evidence and
 * coverage — so the report never reads as one giant slab (Joe's phone check, Dec 11).
 */
export function TrapMapInstrument({ result, now, compact = false }: { result: TokenCheckResponse; now: number; compact?: boolean }) {
  const { dimensions, coverage } = useMemo(() => tokenCheckInsights(result.data, now), [result.data, now]);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [logoFailed, setLogoFailed] = useState(false);
  const id = (name: string) => `tc-${uid}-${name}`;

  return (
    <div className={`tc-rise grid grid-cols-[minmax(0,1fr)] items-stretch ${compact ? "gap-4" : "gap-5 sm:gap-6 lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)]"}`}>
      <section className={`tc-instrument min-w-0 ${compact ? "p-4" : "p-5 sm:p-7"}`} aria-label="Trap Map">
      <div className="flex items-center gap-3">
        <span aria-hidden className="h-px min-w-6 flex-1 bg-gradient-to-r from-transparent to-accent/45" />
        <p className="tc-eyebrow shrink-0">Trap Map</p>
        <span aria-hidden className="h-px min-w-6 flex-1 bg-gradient-to-l from-transparent to-accent/45" />
      </div>
      <p className="mx-auto mt-2 max-w-sm text-center text-xs leading-relaxed text-pretty text-muted">
        Five checks, no made-up safety score. A short point means caution, danger or missing data.
      </p>

      <svg
        viewBox="0 0 360 334"
        className={`mx-auto mt-1 w-full ${compact ? "max-w-[330px]" : "max-w-[460px]"}`}
        role="img"
        aria-label={dimensions.map((d) => `${d.label}: ${STATUS[d.status].label}, ${d.headline}`).join(". ")}
      >
        <defs>
          <radialGradient id={id("glow")}>
            <stop offset="0%" stopColor="#e0b86a" stopOpacity=".22" />
            <stop offset="55%" stopColor="#e0b86a" stopOpacity=".07" />
            <stop offset="100%" stopColor="#e0b86a" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={id("face")}>
            <stop offset="0%" stopColor="#241a0e" />
            <stop offset="62%" stopColor="#140f08" />
            <stop offset="100%" stopColor="#0a0705" />
          </radialGradient>
          <linearGradient id={id("beam")} x1="0" y1="1" x2="0.7" y2="0">
            <stop offset="0%" stopColor="#e0b86a" stopOpacity="0" />
            <stop offset="100%" stopColor="#f6dea2" stopOpacity=".3" />
          </linearGradient>
          <linearGradient id={id("foil")} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#f6dea2" stopOpacity=".34" />
            <stop offset="38%" stopColor="#e0b86a" stopOpacity=".12" />
            <stop offset="68%" stopColor="#b8893a" stopOpacity=".2" />
            <stop offset="100%" stopColor="#f6dea2" stopOpacity=".3" />
          </linearGradient>
          {(Object.entries(STATUS) as [TrapStatus, (typeof STATUS)[TrapStatus]][]).map(([status, s]) => (
            <radialGradient key={status} id={id(`jewel-${status}`)} cx="36%" cy="30%" r="78%">
              <stop offset="0%" stopColor="#fff8e6" />
              <stop offset="34%" stopColor={s.color} />
              <stop offset="100%" stopColor="#17120b" />
            </radialGradient>
          ))}
          <clipPath id={id("hub")}><circle cx={CX} cy={CY} r="29" /></clipPath>
          <filter id={id("soft")} x="-70%" y="-70%" width="240%" height="240%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <circle cx={CX} cy={CY} r="146" fill={`url(#${id("glow")})`} />
        <circle cx={CX} cy={CY} r="126" fill={`url(#${id("face")})`} stroke="#e0b86a" strokeOpacity=".5" />
        {/* Guilloche: two families of rotated ellipses, cut faint enough to read as engraving. */}
        {Array.from({ length: 12 }, (_, i) => (
          <ellipse key={`g1-${i}`} cx={CX} cy={CY} rx="124" ry="47" fill="none" stroke="#e0b86a" strokeOpacity=".055" transform={`rotate(${i * 15} ${CX} ${CY})`} />
        ))}
        {Array.from({ length: 12 }, (_, i) => (
          <ellipse key={`g2-${i}`} cx={CX} cy={CY} rx="96" ry="66" fill="none" stroke="#f6dea2" strokeOpacity=".04" transform={`rotate(${i * 15 + 7.5} ${CX} ${CY})`} />
        ))}
        <circle cx={CX} cy={CY} r="121" fill="none" stroke="#e0b86a" strokeOpacity=".22" />
        <circle cx={CX} cy={CY} r="108" fill="none" stroke="#e0b86a" strokeOpacity=".3" strokeDasharray="1 4" />
        {/* Minute track. */}
        {Array.from({ length: 60 }, (_, i) => {
          const a = (i * Math.PI) / 30;
          const major = i % 5 === 0;
          const r1 = major ? 114 : 117.5;
          return (
            <line
              key={`t-${i}`}
              x1={CX + Math.cos(a) * r1}
              y1={CY + Math.sin(a) * r1}
              x2={CX + Math.cos(a) * 121}
              y2={CY + Math.sin(a) * 121}
              stroke="#e0b86a"
              strokeOpacity={major ? 0.55 : 0.24}
              strokeWidth={major ? 1.1 : 0.7}
            />
          );
        })}

        {[1, 0.75, 0.5, 0.25].map((r) => (
          <polygon key={r} points={pentagon(r)} fill={r === 1 ? "#e0b86a" : "none"} fillOpacity={r === 1 ? 0.035 : 0} stroke="#e0b86a" strokeOpacity={r === 1 ? 0.46 : 0.17} strokeLinejoin="round" />
        ))}
        {dimensions.map((_, i) => {
          const p = point(i, 1.1);
          return <line key={`s-${i}`} x1={CX} y1={CY} x2={p.x} y2={p.y} stroke="#e0b86a" strokeOpacity=".18" />;
        })}
        <path className="tc-sweep" d={`M${CX} ${CY} L${CX} ${CY - 106} A106 106 0 0 1 ${CX + 65} ${CY - 84} Z`} fill={`url(#${id("beam")})`} opacity=".6" />

        {/* The reading itself: soft under-glow, then gold foil. */}
        <polygon points={dimensions.map((d, i) => point(i, d.reach)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} fill="none" stroke="#e0b86a" strokeOpacity=".35" strokeWidth="5" strokeLinejoin="round" filter={`url(#${id("soft")})`} />
        <polygon points={dimensions.map((d, i) => point(i, d.reach)).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} fill={`url(#${id("foil")})`} stroke="#f0d18c" strokeWidth="1.8" strokeLinejoin="round" />

        {dimensions.map((d, i) => {
          const p = point(i, d.reach);
          const rim = point(i, 1.1);
          const l = LABELS[i];
          const s = STATUS[d.status];
          return (
            <g key={d.key} onClick={() => tcScrollTo(trapSectionId(d.key, compact))} className="cursor-pointer">
              <circle cx={rim.x} cy={rim.y} r="2" fill="#0d0a07" stroke="#e0b86a" strokeOpacity=".7" />
              {d.status === "danger" || d.status === "caution" ? (
                <circle className="tc-halo" cx={p.x} cy={p.y} r={d.status === "danger" ? 16 : 14} fill="none" stroke={s.color} strokeOpacity=".65" strokeWidth="1.2" />
              ) : null}
              <circle cx={p.x} cy={p.y} r="9" fill="#100d09" stroke={s.color} strokeWidth="2" strokeDasharray={d.status === "unknown" ? "2.5 2.5" : undefined} />
              <circle cx={p.x} cy={p.y} r="5.4" fill={d.status === "unknown" ? "none" : `url(#${id(`jewel-${d.status}`)})`} filter={d.status === "unknown" ? undefined : `url(#${id("soft")})`} />
              {d.status === "unknown" ? <circle cx={p.x} cy={p.y} r="1.8" fill={s.color} /> : <circle cx={p.x - 1.8} cy={p.y - 2} r="1.5" fill="#fff8e6" opacity=".9" />}
              <text x={l.x} y={l.y} textAnchor={l.anchor} dominantBaseline="middle" fill="#e6d5ae" fontSize="14.5" fontWeight="800" letterSpacing="0.02em">
                {d.label}
              </text>
            </g>
          );
        })}

        {/* The real SolPortal logo at the hub — landing, scanning and the finished report all
            carry it. The engraved arch stays underneath only as a load-failure fallback. */}
        <circle cx={CX} cy={CY} r="31" fill="#0b0806" stroke="#e0b86a" strokeOpacity=".85" strokeWidth="1.6" />
        {logoFailed ? (
          <g>
            <circle cx={CX} cy={CY} r="25" fill="none" stroke="#e0b86a" strokeOpacity=".35" strokeDasharray="2 3" />
            <path d={`M${CX - 10} ${CY + 14} V${CY + 1} a10 12 0 0 1 20 0 V${CY + 14}`} fill="#e0b86a" fillOpacity=".1" stroke="#f0d18c" strokeWidth="1.6" />
            <line x1={CX - 14} y1={CY + 14} x2={CX + 14} y2={CY + 14} stroke="#e0b86a" strokeOpacity=".7" />
          </g>
        ) : (
          <image
            href={SOLPORTAL_LOGO}
            x={CX - 37}
            y={CY - 37}
            width="74"
            height="74"
            clipPath={`url(#${id("hub")})`}
            preserveAspectRatio="xMidYMid slice"
            onError={() => setLogoFailed(true)}
          />
        )}
        <circle cx={CX} cy={CY} r="29" fill="none" stroke="#f0d18c" strokeOpacity=".55" />
      </svg>
      </section>

      <section className={`tc-panel min-w-0 ${compact ? "p-4" : "p-5 sm:p-7"}`} aria-label="The five checks">
      <div className="flex items-center gap-3">
        <h3 className="shrink-0 text-lg font-bold tracking-tight sm:text-xl">The five checks</h3>
        <span aria-hidden className="h-px min-w-6 flex-1 bg-gradient-to-r from-accent/45 via-accent/15 to-transparent" />
        <span aria-hidden className="size-1.5 shrink-0 rotate-45 bg-accent/70" />
      </div>
      {/* Evidence ledger: ruled rows with a numeral and jewel, inside its own card. */}
      <ul className={`mt-3 grid gap-x-7 sm:grid-cols-2 ${compact ? "" : "lg:grid-cols-1"}`}>
        {dimensions.map((d, i) => (
          <li key={d.key} className={`border-t border-accent/15 ${i === dimensions.length - 1 ? (compact ? "sm:col-span-2" : "sm:col-span-2 lg:col-span-1") : ""}`}>
            <button type="button" onClick={() => tcScrollTo(trapSectionId(d.key, compact))} className="block w-full py-3 text-left" aria-label={`${d.label} details`}>
            <span className="flex items-center gap-2">
              <span aria-hidden className="w-6 shrink-0 font-mono text-[10px] tracking-[0.14em] text-accent/70">{NUMERALS[i]}</span>
              <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: `radial-gradient(circle at 36% 30%, #fff8e6, ${STATUS[d.status].color} 45%, #17120b)`, boxShadow: `0 0 8px ${STATUS[d.status].color}66` }} />
              <span className="min-w-0 flex-1 truncate text-xs font-bold tracking-wide">{d.label}</span>
              <span className={`shrink-0 text-[10px] font-bold tracking-[0.12em] uppercase ${STATUS[d.status].text}`}>{STATUS[d.status].label}</span>
            </span>
            <span className="mt-1 block pl-8 text-[17px] leading-tight font-bold tabular-nums">{d.headline}</span>
            <span className="mt-0.5 block pl-8 text-[11px] leading-snug text-pretty text-muted">{d.detail} <span className="font-bold text-accent">Details ↓</span></span>
            </button>
          </li>
        ))}
      </ul>

      <div className="tc-stat mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5">
        <span aria-hidden className="flex shrink-0 gap-1">
          {Array.from({ length: coverage.present.length + coverage.missing.length }, (_, i) => (
            <span key={i} className={`h-1.5 w-5 rounded-full ${i < coverage.present.length ? "bg-gradient-to-r from-[#b8893a] to-[#f6dea2] shadow-[0_0_8px_rgb(224_184_106/0.45)]" : "bg-white/10"}`} />
          ))}
        </span>
        <p className="min-w-0 flex-1 text-[11px] leading-snug text-pretty text-muted">
          Data coverage: <span className="font-bold text-fg">{coverage.level}</span> · {coverage.present.length}/{coverage.present.length + coverage.missing.length} core checks
          {coverage.missing.length ? ` · missing ${coverage.missing.join(", ")}` : " · every core check returned"}
        </p>
      </div>
      </section>
    </div>
  );
}

/** Real destinations for a pool: GeckoTerminal chart, Solscan account, copy address. */
function PoolLinks({ address, label = "Biggest pool" }: { address: string; label?: string }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <span className="basis-full text-[11px] font-bold tracking-[0.12em] text-muted uppercase sm:basis-auto">{label}</span>
      <TcChip href={geckoPoolUrl(address)}>GeckoTerminal</TcChip>
      <TcChip href={solscanAccountUrl(address)}>Solscan</TcChip>
      <TcCopy value={address} label="pool address" />
    </div>
  );
}

export function TokenCheckVisuals({
  result,
  now,
  compact = false,
  includeTrapMap = true,
}: {
  result: TokenCheckResponse;
  now: number;
  compact?: boolean;
  includeTrapMap?: boolean;
}) {
  const insights = useMemo(() => tokenCheckInsights(result.data, now), [result.data, now]);
  const { flow, pools, whale, biggest, exitPool } = insights;
  const [sell, setSell] = useState(500);
  const exit = exitPool?.liquidityUsd ? estimatedExit(exitPool.liquidityUsd, sell) : null;
  const exitTone = !exit ? "text-muted" : exit.priceDropPct < 2 ? "text-emerald-300" : exit.priceDropPct < 10 ? "text-accent" : exit.priceDropPct < 30 ? "text-amber-300" : "text-danger";
  const exitHex = !exit ? "#8d8577" : exit.priceDropPct < 2 ? "#5ee0a0" : exit.priceDropPct < 10 ? "#e0b86a" : exit.priceDropPct < 30 ? "#f5c451" : "#ff6b4a";
  const exitLabel = !exit ? "Cannot estimate" : exit.priceDropPct < 2 ? "Wide exit" : exit.priceDropPct < 10 ? "Noticeable squeeze" : exit.priceDropPct < 30 ? "Hard exit" : "Trap door";
  const flowTotal = flow ? flow.buyWeight + flow.sellWeight : 0;
  const biggestPoolUsd = pools.items[0]?.liquidityUsd ?? 0;

  return (
    <div className={compact ? "space-y-4" : "space-y-5 sm:space-y-6"}>
      {includeTrapMap ? <TrapMapInstrument result={result} now={now} compact={compact} /> : null}

      <Section id="tc-exit" title="Can I get out?" art={compact ? undefined : "/token-check-art/exit.svg"} sub={exitPool?.liquidityUsd ? `Exit Check uses the biggest credited simple pool (${usdShort(exitPool.liquidityUsd)}${exitPool.dex ? ` on ${exitPool.dex}` : ""}), not all pools added together.` : biggest ? "No credited simple pool was retained. A concentrated or unknown venue's total reserve does not prove in-range depth, so the exit is unknown." : "No credited pool liquidity."}>
        {exit ? (
          <>
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] tracking-[0.14em] text-muted uppercase">Holding worth</p>
                <p className="xray-gold-text mt-0.5 text-[42px] leading-none font-bold tracking-tight tabular-nums sm:text-5xl">{usdShort(sell)}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className={`tc-readout text-sm font-bold ${exitTone}`}>{exitLabel}</p>
                <p className="mt-0.5 text-2xl leading-none font-bold tabular-nums">{usdShort(exit.proceedsUsd)}</p>
                <p className="mt-1 text-[11px] text-muted">roughly back</p>
              </div>
            </div>
            <input
              aria-label="Holding value for the exit estimate"
              type="range"
              min="50"
              max="5000"
              step="50"
              value={sell}
              onChange={(e) => setSell(Number(e.target.value))}
              className="tc-range mt-3"
              style={{ "--tc-fill": `${((sell - 50) / 4950) * 100}%` } as CSSProperties}
            />
            <div aria-hidden className="relative mx-[15px] h-2">
              {[50, 100, 500, 1000, 2500, 5000].map((n) => (
                <span key={n} className={`absolute top-0 w-px -translate-x-1/2 bg-accent/40 ${n === 50 || n === 5000 ? "h-2" : "h-1.5"}`} style={{ left: `${((n - 50) / 4950) * 100}%` }} />
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[100, 500, 1000, 5000].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={sell === n}
                  onClick={() => setSell(n)}
                  className={`rounded-full border px-3 py-1.5 text-[11px] font-bold tabular-nums transition ${sell === n ? "border-accent bg-accent text-on-accent shadow-[0_4px_16px_-6px_rgb(224_184_106/0.8)]" : "border-accent/30 bg-black/30 text-muted hover:border-accent/60 hover:text-accent"}`}
                >
                  {usdShort(n)}
                </button>
              ))}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              {[
                { value: exit.priceDropPct, label: "estimated price drop", tone: exitTone, hex: exitHex },
                { value: exit.shortfallPct, label: "less than starting value", tone: "text-fg", hex: "#e0b86a" },
              ].map((r) => (
                <div key={r.label} className="tc-stat px-3.5 py-3">
                  <p className={`tc-readout text-[26px] leading-none font-bold tabular-nums ${r.tone}`}>{pctText(r.value)}</p>
                  <span aria-hidden className="mt-2.5 block h-1 overflow-hidden rounded-full bg-black/60">
                    <span className="tc-bar block h-full rounded-full" style={{ width: `${clampPct(r.value)}%`, background: `linear-gradient(90deg, ${r.hex}88, ${r.hex})` }} />
                  </span>
                  <p className="mt-2 text-[11px] leading-snug text-muted">{r.label}</p>
                </div>
              ))}
            </div>
            {exitPool ? <PoolLinks address={exitPool.address} /> : null}
            <p className="mt-3 text-[11px] leading-relaxed text-pretty text-muted">Rough simple-pool math before fees. Real routing, concentrated liquidity, other traders and a changing pool can make the result better or worse.</p>
          </>
        ) : <p className="text-sm text-muted">Token Check cannot estimate an exit without a usable pool. That is not a green light.</p>}
      </Section>

      {!compact ? <div className="grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2 sm:gap-6">
        <Section id="tc-flow" title="Buyers vs sellers" art="/token-check-art/flow.svg" sub={flow?.sourceLabel ?? "No usable recent trading sample returned."}>
          {flow && flowTotal > 0 ? (
            <>
              <p className="text-center text-lg font-bold tracking-tight">
                {Math.abs(flow.buyWeight - flow.sellWeight) / flowTotal < 0.04 ? (
                  <span className="text-accent">Dead even</span>
                ) : flow.buyWeight > flow.sellWeight ? (
                  <span className="text-emerald-300">Buyers ahead</span>
                ) : (
                  <span className="text-danger">Sellers ahead</span>
                )}
              </p>
              {/* Engraved pressure rail: thin brass track, jewel needle at the real split,
                  dead-even rule in the middle. No glossy pill. */}
              <div className="relative mt-4 px-1 pt-3 pb-3">
                <div className="relative h-3 overflow-hidden rounded-full border border-accent/40 bg-black/70 shadow-[inset_0_2px_5px_rgb(0_0_0/0.9)]" role="img" aria-label={`${flow.buys} buys and ${flow.sells} sells, shown by ${flow.weightLabel}`}>
                  <span className="tc-bar absolute inset-y-0 left-0 bg-[linear-gradient(90deg,#14532d,#2fae72_70%,#5ee0a0)]" style={{ width: `${(flow.buyWeight / flowTotal) * 100}%` }} />
                  <span className="tc-bar absolute inset-y-0 right-0 bg-[linear-gradient(270deg,#5f1d10,#c74324_70%,#ff6b4a)]" style={{ width: `${(flow.sellWeight / flowTotal) * 100}%` }} />
                  {Array.from({ length: 19 }, (_, i) => (
                    <span key={i} aria-hidden className="absolute inset-y-0 w-px bg-black/45" style={{ left: `${(i + 1) * 5}%` }} />
                  ))}
                </div>
                <span aria-hidden className="absolute top-1 bottom-1 left-1/2 w-px -translate-x-1/2 bg-[#f6dea2]/70" />
                <span
                  aria-hidden
                  className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-[#8a6526] bg-[linear-gradient(135deg,#fff3d2,#e0b86a_55%,#b8893a)] shadow-[0_2px_10px_rgb(0_0_0/0.8),0_0_16px_rgb(224_184_106/0.45)]"
                  style={{ left: `${(flow.buyWeight / flowTotal) * 100}%` }}
                />
              </div>
              <div className="mt-1 flex items-start justify-between gap-2">
                <span>
                  <b className="block text-xl font-bold text-emerald-300 tabular-nums">{flow.buys.toLocaleString("en-US")} buys</b>
                  {flow.buyUsd !== null ? <span className="text-[13px] font-bold text-muted tabular-nums">{usdShort(flow.buyUsd)}</span> : null}
                </span>
                <span className="text-right">
                  <b className="block text-xl font-bold text-danger tabular-nums">{flow.sells.toLocaleString("en-US")} sells</b>
                  {flow.sellUsd !== null ? <span className="text-[13px] font-bold text-muted tabular-nums">{usdShort(flow.sellUsd)}</span> : null}
                </span>
              </div>
              <p className="mt-3 text-[12px] leading-relaxed text-pretty text-muted">Needle sized by {flow.weightLabel}.{flow.source === "recent-trades" && flow.volume24hUsd !== null ? ` Separate 24h scope: credited pools traded ${usdShort(flow.volume24hUsd)}${flow.buys24h !== null && flow.sells24h !== null ? ` (${flow.buys24h.toLocaleString("en-US")} buys / ${flow.sells24h.toLocaleString("en-US")} sells)` : ""}.` : ""}</p>
              {biggest ? <PoolLinks address={biggest.address} label="Pool trades" /> : null}
            </>
          ) : <p className="text-sm font-bold text-muted">Trading flow is unknown, not balanced.</p>}
        </Section>

        <Section
          id="tc-whale"
          title="Whale dump"
          art="/token-check-art/whale.svg"
          sub="Concentration first. No fake crash number when the inputs do not support one."
        >
          <div className="grid grid-cols-3 gap-2.5">
            {[
              { label: "Largest holder", value: whale.largestPct === null ? "—" : pctText(whale.largestPct) },
              { label: "Top 10 hold", value: whale.top10Pct === null ? "—" : pctText(whale.top10Pct) },
              { label: "Biggest credited pool", value: biggest?.liquidityUsd ? usdShort(biggest.liquidityUsd) : "—" },
            ].map((x) => (
              <div key={x.label} className="tc-stat min-w-0 px-3 py-3 text-center">
                <p className="text-[22px] leading-none font-bold tabular-nums">{x.value}</p>
                <p className="mt-1.5 text-[11px] leading-snug font-bold text-muted">{x.label}</p>
              </div>
            ))}
          </div>
          {whale.largestPct !== null ? (
            <span aria-hidden className="mt-3.5 block h-2 overflow-hidden rounded-full border border-accent/30 bg-black/70">
              <span className="block h-full rounded-full bg-gradient-to-r from-[#b8893a] to-[#f6dea2]" style={{ width: `${clampPct(whale.largestPct)}%` }} />
            </span>
          ) : null}
          <p className="mt-3 text-[13px] leading-relaxed text-pretty text-muted">
            {whale.largestPct === null && whale.top10Pct === null ? "Holder concentration is unknown. " : ""}
            {whale.largestLabel ? `Largest returned holder: ${whale.largestLabel}. ` : ""}
            Holders can be pools, exchanges or treasuries.
          </p>
          {(() => { const largest = result.data.topHolders?.length ? [...result.data.topHolders].sort((a, b) => b.pct - a.pct)[0] : null; return (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {largest ? <><TcChip href={solscanAccountUrl(largest.address)}>Largest holder</TcChip><TcCopy value={largest.address} label="largest holder address" /></> : null}
              <TcChip href={solscanTokenUrl(result.data.address)}>All holders on Solscan</TcChip>
              {biggest ? <TcChip href={geckoPoolUrl(biggest.address)}>Biggest pool</TcChip> : null}
            </div> ); })()}
          {whale.markedUsd !== null ? <p className="mt-2 text-sm font-bold">Marked at about <b className="tabular-nums">{usdShort(whale.markedUsd)}</b> using FDV.</p> : null}
          {whale.estimate ? <p className="mt-1.5 text-[13px] leading-relaxed text-pretty text-muted">Selling it all into the biggest simple pool could drop price about {pctText(whale.estimate.priceDropPct)} before fees and routing.</p> : whale.estimateWithheld ? <p className="mt-1.5 text-[13px] leading-relaxed text-pretty text-muted">{whale.estimateWithheld}</p> : null}
        </Section>
      </div> : null}

      {!compact ? <Section id="tc-pool-map" title="Pool Map" art="/token-check-art/pools.svg" sub={pools.biggestSharePct === null ? (pools.unverifiedItems.length ? `No credited pool depth. ${result.data.marketSource === "dexscreener" ? "DexScreener" : "CoinGecko"}-reported unverified pools are shown separately below and never counted.` : "No credited pool depth.") : `Biggest credited pool is ${pctText(pools.biggestSharePct)} of ${result.data.marketSource === "dexscreener" ? "DexScreener" : "CoinGecko"}-reported credited depth across ${pools.creditedPoolCount} credited pool${pools.creditedPoolCount === 1 ? "" : "s"}. Reserves are reported, not read on-chain by Token Check.`}>
        {pools.items.length ? (
          <ul className="grid gap-x-9 lg:grid-cols-2">
            {pools.items.map(({ pool, liquidityUsd, sharePct }) => {
              /* Credited pools only, sized against the biggest credited pool, not the
                 absolute share, so a 60/30/10 split actually looks like one. The floor
                 keeps the smallest coin readable. Unverified pools get no coin, bar or
                 share at all (separate list below). */
              const relative = biggestPoolUsd > 0 ? liquidityUsd / biggestPoolUsd : 0;
              const size = 38 + Math.sqrt(relative) * 44;
              const initials = (pool.dex ?? pool.name).split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "S";
              return (
                <li key={pool.address} className="flex min-h-16 min-w-0 items-center gap-3.5 border-t border-accent/10 py-2.5">
                  <span aria-hidden className="tc-coin shrink-0" style={{ width: size, height: size }}>
                    <span className="font-mono text-[11px] font-bold tracking-[0.08em] text-[#f0d18c]">{initials}</span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <TcExt href={geckoPoolUrl(pool.address)} className={`block truncate text-sm font-semibold ${TC_LINK}`} label={`${pool.name} pool on GeckoTerminal`}>{pool.dex ?? pool.name}</TcExt>
                    <span className="flex items-center gap-1.5"><span className="min-w-0 truncate text-[11px] text-muted">{pool.name}</span><TcCopy value={pool.address} label="pool address" /></span>
                    <span aria-hidden className="mt-1.5 block h-1 overflow-hidden rounded-full bg-black/60">
                      <span className="block h-full rounded-full bg-gradient-to-r from-[#b8893a] to-[#f6dea2]" style={{ width: `${clampPct(relative * 100)}%` }} />
                    </span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums"><TcExt href={solscanAccountUrl(pool.address)} className={`block text-[15px] font-bold ${TC_LINK}`} label={`${pool.name} pool on Solscan`}>{usdShort(liquidityUsd)}</TcExt><span className="text-[11px] text-muted">{pctText(sharePct)} of credited</span></span>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-muted">{pools.unverifiedItems.length ? "No credited pool depth, so there is no share or bar to draw." : "Pool depth is unknown."}</p>}
        {pools.unverifiedItems.length ? (
          <div className="mt-4 border-t border-accent/10 pt-3">
            <h4 className="tc-eyebrow">Unverified reported pools — not counted</h4>
            <p className="mt-1.5 text-[11px] leading-relaxed text-pretty text-muted">
              {result.data.marketSource === "dexscreener" ? "DexScreener" : "CoinGecko"} reports {pools.unverifiedUsd !== null ? usdShort(pools.unverifiedUsd) : "depth"} across {pools.unverifiedPoolCount} pool{pools.unverifiedPoolCount === 1 ? "" : "s"} whose other side is not a known or listed coin. No share, no bar, and none of it is in the verdict, the headline or the exit estimate.
            </p>
            <ul className="mt-1 grid gap-x-9 lg:grid-cols-2">
              {pools.unverifiedItems.map(({ pool, liquidityUsd }) => (
                <li key={pool.address} className="flex min-w-0 items-center gap-3 border-t border-accent/10 py-2.5 opacity-75">
                  <span aria-hidden className="size-1.5 shrink-0 rotate-45 bg-muted/70" />
                  <span className="min-w-0 flex-1">
                    <TcExt href={geckoPoolUrl(pool.address)} className={`block truncate text-sm font-semibold ${TC_LINK}`} label={`${pool.name} pool on GeckoTerminal`}>{pool.dex ?? pool.name}</TcExt>
                    <span className="flex items-center gap-1.5"><span className="min-w-0 truncate text-[11px] text-muted">{pool.name}</span><TcCopy value={pool.address} label="pool address" /></span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums"><TcExt href={solscanAccountUrl(pool.address)} className={`block text-[15px] font-bold ${TC_LINK}`} label={`${pool.name} pool on Solscan`}>{usdShort(liquidityUsd)}</TcExt><span className="text-[11px] text-muted">unverified · not counted</span></span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {pools.excludedPools ? (
          <p className="tc-stat mt-3 px-3.5 py-2.5 text-[11px] leading-snug text-pretty text-muted">
            <span aria-hidden className="mr-1.5 inline-block size-1.5 rotate-45 bg-accent/80 align-middle" />
            Excluded {pools.excludedPools} pool reserve{pools.excludedPools === 1 ? "" : "s"} that failed the identity or reserve filter (missing or wrong mint, invalid pool address, missing, non-positive, unsupported by 24h trading, or an unlisted concentrated-liquidity reserve). Unverified pools are shown separately and never counted as credited depth.
          </p>
        ) : null}
      </Section> : null}
    </div>
  );
}

export function tokenCheckShareText(result: TokenCheckResponse, url: string): string {
  const d = result.data;
  const selection = crediblePoolSelection(d.pools);
  const liq = totalLiquidity(creditedPools(d.pools));
  const dims = tokenCheckInsights(d, result.generatedAt).dimensions.map((x) => `${x.label}: ${STATUS[x.status].label}`).join(" · ");
  return [
    `SolPortal Token Check: ${d.symbol ?? d.name ?? "Solana token"} — ${result.verdict.label}`,
    result.verdict.summary,
    dims,
    `${liq === null ? "Credited pool liquidity (known or listed coin on the other side): unknown" : `Credited pool liquidity (known or listed coin on the other side): ${usdShort(liq)}`}${selection.excluded.length ? ` (${selection.excluded.length} reserve${selection.excluded.length === 1 ? "" : "s"} failed the filter)` : ""}`,
    `${(result.attributions?.length ? result.attributions : [result.attribution]).map((a) => a.text).join(" · ")}. Verdict labels are SolPortal's own. Not financial advice.`,
    url,
  ].join("\n");
}

/** Trim to a measured pixel width, so a long token name never runs under the dial. */
function fit(c: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (c.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && c.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

async function reportCard(result: TokenCheckResponse): Promise<Blob> {
  const canvas = document.createElement("canvas"); canvas.width = 1200; canvas.height = 630;
  const c = canvas.getContext("2d"); if (!c) throw new Error("Canvas unavailable");
  const d = result.data; const insights = tokenCheckInsights(d, result.generatedAt);
  const logo = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = SOLPORTAL_LOGO;
  });
  const tone = result.verdict.level === "high" ? "#ff6b4a" : result.verdict.level === "careful" ? "#f5c451" : result.verdict.level === "ok" ? "#5ee0a0" : "#b9ab90";

  const grad = c.createRadialGradient(600, -40, 50, 600, -40, 860); grad.addColorStop(0, "#2e2211"); grad.addColorStop(0.55, "#141009"); grad.addColorStop(1, "#070504");
  c.fillStyle = grad; c.fillRect(0, 0, 1200, 630);
  // Engraved rings falling from the top edge, behind everything.
  c.strokeStyle = "rgba(224,184,106,.07)"; c.lineWidth = 1;
  for (let r = 60; r <= 760; r += 26) { c.beginPath(); c.arc(600, -60, r, 0, Math.PI * 2); c.stroke(); }
  c.strokeStyle = "rgba(224,184,106,.6)"; c.lineWidth = 2; c.strokeRect(26, 26, 1148, 578);
  c.strokeStyle = "rgba(224,184,106,.24)"; c.lineWidth = 1; c.strokeRect(36, 36, 1128, 558);
  for (const [x, y] of [[26, 26], [1174, 26], [26, 604], [1174, 604]] as const) {
    c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillStyle = "#e0b86a"; c.fillRect(-6, -6, 12, 12); c.restore();
  }

  c.fillStyle = "#e0b86a"; c.font = "700 23px system-ui, sans-serif"; c.fillText("S O L P O R T A L   ·   T O K E N   C H E C K", 72, 88);
  c.fillStyle = "#f5ead2"; c.font = "700 58px system-ui, sans-serif"; c.fillText(fit(c, d.symbol ?? d.name ?? "Solana token", 620), 72, 166);
  c.font = "600 23px system-ui, sans-serif"; c.fillStyle = "#b9ab90"; c.fillText(`${d.address.slice(0, 8)}…${d.address.slice(-8)}  ·  Solana mainnet`, 72, 206);

  // Verdict seal: reeded rim, dashed inner rule, one glyph in the verdict's own colour.
  c.save(); c.translate(104, 268);
  c.strokeStyle = tone; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, 32, 0, Math.PI * 2); c.stroke();
  c.strokeStyle = "rgba(224,184,106,.45)"; c.lineWidth = 1;
  for (let i = 0; i < 36; i++) { const a = (i * Math.PI) / 18; c.beginPath(); c.moveTo(Math.cos(a) * 35, Math.sin(a) * 35); c.lineTo(Math.cos(a) * 39, Math.sin(a) * 39); c.stroke(); }
  c.setLineDash([3, 4]); c.strokeStyle = tone; c.beginPath(); c.arc(0, 0, 25, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  c.fillStyle = tone; c.font = "700 32px system-ui, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle";
  c.fillText(result.verdict.level === "ok" ? "✓" : result.verdict.level === "unknown" ? "?" : "!", 0, 1);
  c.restore(); c.textAlign = "left"; c.textBaseline = "alphabetic";
  c.fillStyle = tone; c.font = "700 45px system-ui, sans-serif"; c.fillText(fit(c, result.verdict.label, 540), 162, 284);

  insights.dimensions.forEach((x, i) => {
    const y = 356 + i * 42;
    c.strokeStyle = "rgba(224,184,106,.14)"; c.lineWidth = 1; c.beginPath(); c.moveTo(72, y - 30); c.lineTo(692, y - 30); c.stroke();
    c.fillStyle = STATUS[x.status].color; c.shadowColor = STATUS[x.status].color; c.shadowBlur = x.status === "unknown" ? 0 : 12;
    c.beginPath(); c.arc(84, y - 8, 8, 0, Math.PI * 2); c.fill(); c.shadowBlur = 0;
    c.fillStyle = "#f5ead2"; c.font = "700 24px system-ui, sans-serif"; c.fillText(x.label, 112, y);
    c.fillStyle = "#b9ab90"; c.font = "600 23px system-ui, sans-serif"; c.fillText(fit(c, `${STATUS[x.status].label} — ${x.headline}`, 400), 292, y);
  });

  // The real Trap Map reading, same geometry as the page dial.
  const px = 950, py = 322, pr = 116;
  const at = (i: number, reach: number, radius = pr) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    return { x: px + Math.cos(a) * radius * reach, y: py + Math.sin(a) * radius * reach };
  };
  const halo = c.createRadialGradient(px, py, 10, px, py, 190); halo.addColorStop(0, "rgba(224,184,106,.2)"); halo.addColorStop(1, "rgba(224,184,106,0)");
  c.fillStyle = halo; c.beginPath(); c.arc(px, py, 190, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#120e08"; c.strokeStyle = "rgba(224,184,106,.55)"; c.lineWidth = 1.5;
  c.beginPath(); c.arc(px, py, 150, 0, Math.PI * 2); c.fill(); c.stroke();
  c.strokeStyle = "rgba(224,184,106,.07)"; c.lineWidth = 1;
  for (let i = 0; i < 12; i++) { c.save(); c.translate(px, py); c.rotate((i * Math.PI) / 12); c.beginPath(); c.ellipse(0, 0, 148, 56, 0, 0, Math.PI * 2); c.stroke(); c.restore(); }
  for (let i = 0; i < 60; i++) {
    const a = (i * Math.PI) / 30; const major = i % 5 === 0;
    c.strokeStyle = major ? "rgba(224,184,106,.6)" : "rgba(224,184,106,.26)";
    c.beginPath(); c.moveTo(px + Math.cos(a) * (major ? 136 : 140), py + Math.sin(a) * (major ? 136 : 140)); c.lineTo(px + Math.cos(a) * 145, py + Math.sin(a) * 145); c.stroke();
  }
  for (const r of [1, 0.75, 0.5, 0.25]) {
    c.strokeStyle = r === 1 ? "rgba(224,184,106,.5)" : "rgba(224,184,106,.18)"; c.beginPath();
    for (let i = 0; i < 5; i++) { const p = at(i, r); if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y); }
    c.closePath(); c.stroke();
  }
  c.strokeStyle = "rgba(224,184,106,.2)";
  insights.dimensions.forEach((_, i) => { const p = at(i, 1.1); c.beginPath(); c.moveTo(px, py); c.lineTo(p.x, p.y); c.stroke(); });
  const foil = c.createLinearGradient(px - pr, py - pr, px + pr, py + pr);
  foil.addColorStop(0, "rgba(246,222,162,.36)"); foil.addColorStop(0.45, "rgba(224,184,106,.13)"); foil.addColorStop(1, "rgba(246,222,162,.3)");
  c.beginPath();
  insights.dimensions.forEach((x, i) => { const p = at(i, x.reach); if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y); });
  c.closePath(); c.fillStyle = foil; c.fill(); c.strokeStyle = "#f0d18c"; c.lineWidth = 2.4; c.lineJoin = "round"; c.stroke();
  const cardLabels: { x: number; y: number; align: CanvasTextAlign }[] = [
    { x: px, y: py - 172, align: "center" },
    { x: 1162, y: py - 44, align: "right" },
    { x: px + 88, y: py + 188, align: "center" },
    { x: px - 88, y: py + 188, align: "center" },
    { x: 716, y: py - 44, align: "left" },
  ];
  insights.dimensions.forEach((x, i) => {
    const p = at(i, x.reach); const s = STATUS[x.status];
    if (x.status === "danger" || x.status === "caution") { c.strokeStyle = s.color; c.lineWidth = 1.4; c.beginPath(); c.arc(p.x, p.y, 19, 0, Math.PI * 2); c.stroke(); }
    c.fillStyle = "#100d09"; c.strokeStyle = s.color; c.lineWidth = 2.4; c.setLineDash(x.status === "unknown" ? [3, 3] : []);
    c.beginPath(); c.arc(p.x, p.y, 11, 0, Math.PI * 2); c.fill(); c.stroke(); c.setLineDash([]);
    c.fillStyle = s.color; c.shadowColor = s.color; c.shadowBlur = x.status === "unknown" ? 0 : 14;
    c.beginPath(); c.arc(p.x, p.y, x.status === "unknown" ? 2.4 : 6, 0, Math.PI * 2); c.fill(); c.shadowBlur = 0;
    c.fillStyle = "#e6d5ae"; c.font = "700 18px system-ui, sans-serif"; c.textAlign = cardLabels[i].align;
    c.fillText(x.label, cardLabels[i].x, cardLabels[i].y);
  });
  c.textAlign = "left";
  c.fillStyle = "#0b0806"; c.strokeStyle = "rgba(224,184,106,.9)"; c.lineWidth = 2;
  c.beginPath(); c.arc(px, py, 36, 0, Math.PI * 2); c.fill(); c.stroke();
  if (logo) {
    // The real SolPortal logo stays in the finished report card too.
    c.save(); c.beginPath(); c.arc(px, py, 34, 0, Math.PI * 2); c.clip();
    c.drawImage(logo, px - 43, py - 43, 86, 86); c.restore();
    c.strokeStyle = "rgba(240,209,140,.6)"; c.lineWidth = 1.4;
    c.beginPath(); c.arc(px, py, 34, 0, Math.PI * 2); c.stroke();
  } else {
    c.strokeStyle = "#f0d18c"; c.beginPath();
    c.moveTo(px - 12, py + 16); c.lineTo(px - 12, py + 1); c.ellipse(px, py + 1, 12, 14, 0, Math.PI, 0); c.lineTo(px + 12, py + 16); c.stroke();
    c.beginPath(); c.moveTo(px - 17, py + 16); c.lineTo(px + 17, py + 16); c.stroke();
  }
  c.fillStyle = "#8d8577"; c.font = "700 18px system-ui, sans-serif";
  c.fillText(`${(result.attributions?.length ? result.attributions : [result.attribution]).map((a) => a.text).join(" · ")} · Verdict labels are SolPortal's own · Not financial advice`, 72, 586);
  return new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Card failed")), "image/png"));
}

function XLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
    </svg>
  );
}

export function ShareVerdict({ result, primary = false }: { result: TokenCheckResponse; primary?: boolean }) {
  const show = useVisibility();
  const [note, setNote] = useState<string | null>(null);
  const url = () => `${window.location.origin}/token-check?address=${encodeURIComponent(result.address)}`;
  async function copy() {
    try { await navigator.clipboard.writeText(tokenCheckShareText(result, url())); setNote("Report copied"); }
    catch { setNote("Copy was blocked by the browser"); }
  }
  async function share() {
    const text = tokenCheckShareText(result, url());
    try {
      const blob = await reportCard(result);
      const file = new File([blob], "solportal-token-check.png", { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ title: "SolPortal Token Check", text, files: [file] });
      else if (navigator.share) await navigator.share({ title: "SolPortal Token Check", text, url: url() });
      else await copy();
    } catch (e) { if (!(e instanceof DOMException && e.name === "AbortError")) setNote("Share was blocked; use Copy report"); }
  }
  async function save() {
    try {
      const blob = await reportCard(result); const href = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = href; a.download = "solportal-token-check.png"; a.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000); setNote("Report card saved");
    } catch { setNote("Could not make the report card"); }
  }
  // Like Wallet X-ray: the user reviews the prefilled post and posts it themselves.
  const postOnX = () => window.open(tokenCheckXIntentUrl(result), "_blank", "noopener,noreferrer");
  if (primary) {
    return (
      <div>
        <div className={`grid gap-2.5 ${show.outboundLinks ? "grid-cols-2" : "grid-cols-1"}`}>
          <button type="button" onClick={() => void share()} className="xray-cta flex h-12 items-center justify-center gap-2 rounded-control px-3 text-[15px] font-bold text-on-accent"><Share2 className="size-4 shrink-0" /> Share verdict</button>
          {show.outboundLinks ? (
            <button type="button" onClick={postOnX} className="flex h-12 items-center justify-center gap-2 rounded-control border border-white/15 bg-black px-3 text-[15px] font-bold text-fg transition hover:border-accent/50"><XLogo className="size-4 shrink-0" /> Post on X</button>
          ) : null}
        </div>
        {note ? <p className="mt-1.5 flex items-center gap-1 text-[11px] font-bold text-muted" role="status"><Check className="size-3" />{note}</p> : null}
      </div>
    );
  }
  return (
    <div>
      <div className="grid grid-cols-3 gap-2.5">
        <button type="button" onClick={() => void share()} className="xray-cta flex h-12 items-center justify-center gap-1.5 rounded-control text-[13px] font-bold text-on-accent"><Share2 className="size-4" /> Share</button>
        <button type="button" onClick={() => void copy()} className="tc-stat flex h-12 items-center justify-center gap-1.5 text-[13px] font-bold transition hover:border-accent/55 hover:text-accent"><Copy className="size-4" /> Copy</button>
        <button type="button" onClick={() => void save()} className="tc-stat flex h-12 items-center justify-center gap-1.5 text-[13px] font-bold transition hover:border-accent/55 hover:text-accent"><Download className="size-4" /> Card</button>
      </div>
      {note ? <p className="mt-1.5 flex items-center gap-1 text-[11px] text-muted" role="status"><Check className="size-3" />{note}</p> : null}
    </div>
  );
}
