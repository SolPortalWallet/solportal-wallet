// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Explore astrolabe hero (Design 5, Joe 2026-12-30): a luxury chronometer
 * dial whose outer glowing ring is real Market Heat — the share of hot coins
 * up in 24h in the feed Explore already fetched — and whose inner segmented
 * ticks light in proportion to exact feed mints the feed actually checked.
 * No number here is decorative: an empty feed draws a dash and an unlit ring.
 * Scan progress is NOT wired: the X-ray button opens the separate X-ray page, and no
 * scan state lives in the Explore tree, so the ring never fakes progress.
 * Coin markers are the hot coins' real logos (exact-mint row only, initial
 * medallion fallback), hottest furthest out in Jupiter trending order.
 */
import { useMemo, useState } from "react";
import type { MemeCoin } from "@/lib/vela/memecoins";
import type { TrendingCoin } from "@/lib/vela/social";
import { astrolabeMarkers, checkedMintTicks, headlineCoins, marketHeat, marketHeatMood, staleDataLabel } from "@/lib/vela/explore-presentation";
import { PRACTICE_XRAY } from "@/lib/vela/practice-pitch";
import { engravedGoldCard } from "@/components/vela/ui";

const GOLD = "#e0b86a";

/** Engraved flame tongues, tallest at the plaque corners so the % reads first. */
const FLAMES: readonly { x: number; w: number; h: number; lean: number }[] = [
  { x: 2, w: 20, h: 96, lean: 7 }, { x: 18, w: 17, h: 76, lean: -5 }, { x: 32, w: 19, h: 88, lean: 6 },
  { x: 48, w: 15, h: 62, lean: -4 }, { x: 61, w: 17, h: 72, lean: 5 }, { x: 76, w: 14, h: 52, lean: -3 },
  { x: 88, w: 15, h: 58, lean: 4 }, { x: 101, w: 12, h: 40, lean: -2 }, { x: 112, w: 12, h: 34, lean: 3 },
];
const EMBERS: readonly [number, number, number][] = [[26, 34, 1.6], [58, 22, 1.2], [92, 40, 1.4], [130, 58, 1.1], [180, 44, 1], [230, 58, 1.1], [268, 40, 1.4], [302, 22, 1.2], [334, 34, 1.6]];

function flamePath(x: number, w: number, h: number, lean: number): string {
  const base = 140;
  return `M ${x} ${base} C ${x - 2} ${base - h * 0.45}, ${x + w * 0.18} ${base - h * 0.72}, ${x + w / 2 + lean} ${base - h} C ${x + w * 0.82} ${base - h * 0.7}, ${x + w + 2} ${base - h * 0.42}, ${x + w} ${base} Z`;
}

/** Frost fern: a stem with barbs, drawn from a plaque corner. */
function fern(x: number, y: number, dx: number, dy: number, len: number): string[] {
  const lines = [`M ${x} ${y} L ${x + dx * len} ${y + dy * len}`];
  for (let i = 1; i <= 5; i++) {
    const t = i / 6;
    const bx = x + dx * len * t;
    const by = y + dy * len * t;
    const barb = len * 0.22 * (1 - t * 0.55);
    lines.push(`M ${bx.toFixed(1)} ${by.toFixed(1)} L ${(bx - dy * barb + dx * barb * 0.5).toFixed(1)} ${(by + dx * barb + dy * barb * 0.5).toFixed(1)}`);
    lines.push(`M ${bx.toFixed(1)} ${by.toFixed(1)} L ${(bx + dy * barb + dx * barb * 0.5).toFixed(1)} ${(by - dx * barb + dy * barb * 0.5).toFixed(1)}`);
  }
  return lines;
}

function HeatPlaqueArt({ mood, intensity }: { mood: "hot" | "mid" | "cold" | "unknown"; intensity: number }) {
  if (mood === "unknown") return null;
  const scaleY = 0.45 + intensity * 0.62;
  const flames = (
    <g className="heat-flames" opacity={mood === "mid" ? 0.4 : 0.55 + intensity * 0.45}>
      {[false, true].map((mirror) => (
        <g key={String(mirror)} transform={mirror ? "translate(360 0) scale(-1 1)" : undefined}>
          {FLAMES.map((f, i) => (
            <path key={i} d={flamePath(f.x, f.w, f.h * scaleY, f.lean)} fill={i % 3 === 0 ? "#c96a1e" : i % 3 === 1 ? "#e08a2e" : "#f2b04a"} fillOpacity={0.5 + (i % 3) * 0.16} stroke="#f6dc9f" strokeOpacity="0.55" strokeWidth="0.8" />
          ))}
          {FLAMES.slice(0, 6).map((f, i) => (
            <path key={`core-${i}`} d={flamePath(f.x + f.w * 0.24, f.w * 0.52, f.h * scaleY * 0.58, f.lean * 0.6)} fill="#ffd98a" fillOpacity="0.75" />
          ))}
        </g>
      ))}
      {EMBERS.map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} fill="#f6c96a" fillOpacity="0.8" />)}
    </g>
  );
  const frost = (
    <g className="heat-frost" opacity={mood === "mid" ? 0.35 : 0.5 + intensity * 0.5} stroke="#e8e2d2" strokeWidth="1.1" strokeLinecap="round" fill="none">
      {[false, true].map((mirror) => (
        <g key={String(mirror)} transform={mirror ? "translate(360 0) scale(-1 1)" : undefined}>
          {fern(4, 138, 0.62, -0.78, 86 * (0.55 + intensity * 0.55)).map((d, i) => <path key={`a-${i}`} d={d} />)}
          {fern(2, 96, 0.85, -0.52, 58 * (0.55 + intensity * 0.55)).map((d, i) => <path key={`b-${i}`} d={d} />)}
          {fern(6, 8, 0.7, 0.72, 44 * (0.55 + intensity * 0.55)).map((d, i) => <path key={`c-${i}`} d={d} />)}
        </g>
      ))}
      {Array.from({ length: 18 }, (_, i) => {
        const x = 8 + i * 20;
        const h = 7 + ((i * 7) % 9) * (0.5 + intensity * 0.7);
        return <path key={i} d={`M ${x} 140 L ${x + 5} ${140 - h} L ${x + 10} 140`} strokeOpacity="0.7" />;
      })}
      {[[52, 30], [308, 30], [96, 52], [264, 52]].map(([x, y], i) => (
        <path key={`star-${i}`} d={`M ${x - 7} ${y} H ${x + 7} M ${x} ${y - 7} V ${y + 7} M ${x - 5} ${y - 5} L ${x + 5} ${y + 5} M ${x + 5} ${y - 5} L ${x - 5} ${y + 5}`} strokeOpacity="0.75" />
      ))}
    </g>
  );
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 360 140" preserveAspectRatio="xMidYMax slice" fill="none">
      {mood === "hot" ? flames : mood === "cold" ? frost : <>{flames}{frost}</>}
    </svg>
  );
}
const START = 225; // degrees clockwise from top: 0 at bottom-left, fill runs clockwise, gap at the bottom
const SWEEP = 270;

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function arc(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const [x1, y1] = polar(cx, cy, r, fromDeg);
  const [x2, y2] = polar(cx, cy, r, toDeg);
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

export function ExploreAstrolabe({
  trending,
  feedCoins,
  trendingStale,
  trendingUpdatedAt,
  practice = false,
}: {
  trending: readonly TrendingCoin[];
  feedCoins: readonly MemeCoin[];
  trendingStale?: boolean;
  trendingUpdatedAt?: number | null;
  practice?: boolean;
}) {
  const hot = useMemo(() => headlineCoins(trending), [trending]);
  const heat = useMemo(() => marketHeat(hot), [hot]);
  const ticks = useMemo(() => checkedMintTicks(feedCoins), [feedCoins]);
  const stale = staleDataLabel(trendingStale, trendingUpdatedAt);
  const pct = heat?.pct ?? null;
  const heatMood = marketHeatMood(pct);
  const needleDeg = START + ((pct ?? 0) / 100) * SWEEP;
  const [needleX, needleY] = polar(160, 160, 118, needleDeg);
  const [hubX, hubY] = polar(160, 160, 96, needleDeg);
  const markers = useMemo(() => astrolabeMarkers(hot), [hot]);
  const [brokenLogos, setBrokenLogos] = useState<ReadonlySet<string>>(new Set());

  return (
    <section aria-label="Market heat dial" className="relative overflow-hidden px-5 pt-3">
      <svg aria-hidden className="astrolabe-bg-arcs pointer-events-none absolute top-0 left-1/2 w-[560px] max-w-none -translate-x-1/2 opacity-70" viewBox="0 0 560 360" fill="none">
        {[268, 238, 208, 178].map((r) => <circle key={r} cx="280" cy="180" r={r} stroke="#e0b86a" strokeOpacity="0.16" strokeDasharray="2 5" />)}
        {[252, 222, 192].map((r) => <circle key={r} cx="280" cy="180" r={r} stroke="#e0b86a" strokeOpacity="0.22" />)}
        {Array.from({ length: 24 }, (_, i) => { const [x1, y1] = polar(280, 180, 258, i * 15); const [x2, y2] = polar(280, 180, 266, i * 15); return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#e0b86a" strokeOpacity="0.35" />; })}
      </svg>
      <div className="relative mx-auto w-full max-w-[268px]">
        <svg viewBox="0 0 320 320" className="block w-full" role="img" aria-label={heat ? `Market heat ${heat.pct} percent, ${heat.up} of ${heat.total} hot coins up in 24 hours${markers[0] ? `. Hottest coin ${markers[0].symbol} outermost` : ""}` : "Market heat unavailable right now"}>
          <defs>
            <radialGradient id="astrolabe-face" cx="50%" cy="42%" r="65%">
              <stop offset="0%" stopColor="#2a2010" />
              <stop offset="70%" stopColor="#171208" />
              <stop offset="100%" stopColor="#0d0a05" />
            </radialGradient>
            <linearGradient id="astrolabe-gold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f6dc9f" />
              <stop offset="55%" stopColor="#e0b86a" />
              <stop offset="100%" stopColor="#b98736" />
            </linearGradient>
            {markers.map((marker, i) => {
              const deg = START + (markers.length === 1 ? SWEEP / 2 : (i / (markers.length - 1)) * SWEEP);
              const [x, y] = polar(160, 160, marker.radius, deg);
              return (
                <clipPath key={marker.mint} id={`astrolabe-logo-${marker.mint}`}>
                  <circle cx={x} cy={y} r="10" />
                </clipPath>
              );
            })}
          </defs>
          <circle cx="160" cy="160" r="156" fill="url(#astrolabe-face)" stroke={GOLD} strokeOpacity="0.55" />
          {/* guilloché rings */}
          {[150, 144, 104, 98].map((r) => (
            <circle key={r} cx="160" cy="160" r={r} fill="none" stroke={GOLD} strokeOpacity="0.28" strokeDasharray="1.5 3" />
          ))}
          <circle cx="160" cy="160" r="138" fill="none" stroke={GOLD} strokeOpacity="0.35" />
          {/* minute track */}
          {Array.from({ length: 60 }, (_, i) => {
            const deg = START + (i / 59) * SWEEP;
            const [x1, y1] = polar(160, 160, 132, deg);
            const [x2, y2] = polar(160, 160, i % 5 === 0 ? 124 : 128, deg);
            return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={GOLD} strokeOpacity={i % 5 === 0 ? 0.75 : 0.35} strokeWidth={i % 5 === 0 ? 1.6 : 1} />;
          })}
          {/* gauge track + real fill */}
          <path d={arc(160, 160, 114, START, START + SWEEP)} fill="none" stroke="#3a2d16" strokeWidth="15" strokeLinecap="round" />
          {pct !== null && pct > 0 ? (
            <>
              <path className="astrolabe-glow astrolabe-glow-halo" d={arc(160, 160, 114, START, needleDeg)} fill="none" stroke="#e0b86a" strokeWidth="30" strokeLinecap="round" />
              <path className="astrolabe-glow" d={arc(160, 160, 114, START, needleDeg)} fill="none" stroke="#f6dc9f" strokeWidth="20" strokeLinecap="round" />
              <path d={arc(160, 160, 114, START, needleDeg)} fill="none" stroke="url(#astrolabe-gold)" strokeWidth="15" strokeLinecap="round" />
            </>
          ) : null}
          {/* inner checked-mint ticks */}
          {Array.from({ length: ticks.ticks }, (_, i) => {
            const deg = START + ((i + 0.5) / ticks.ticks) * SWEEP;
            const [x1, y1] = polar(160, 160, 88, deg);
            const [x2, y2] = polar(160, 160, 96, deg);
            const lit = i < ticks.litTicks;
            return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={lit ? "#f1d08e" : "#4a3a1e"} strokeWidth="4" strokeLinecap="round" />;
          })}
          {/* coin logo markers: hottest furthest out, cooler closer in */}
          {markers.map((marker, i) => {
            const deg = START + (markers.length === 1 ? SWEEP / 2 : (i / (markers.length - 1)) * SWEEP);
            const [x, y] = polar(160, 160, marker.radius, deg);
            const showLogo = marker.image !== null && !brokenLogos.has(marker.mint);
            return (
              <g key={marker.mint}>
                <circle cx={x} cy={y} r="11" fill="#171208" stroke={GOLD} strokeOpacity="0.9" strokeWidth="1.4" />
                {showLogo ? (
                  <image
                    href={marker.image!}
                    x={x - 10}
                    y={y - 10}
                    width="20"
                    height="20"
                    preserveAspectRatio="xMidYMid slice"
                    clipPath={`url(#astrolabe-logo-${marker.mint})`}
                    onError={() => setBrokenLogos((prev) => new Set(prev).add(marker.mint))}
                  />
                ) : (
                  <text x={x} y={y + 3.5} textAnchor="middle" fontSize="10" fontWeight="800" fill="#f3e3bd">{marker.initial}</text>
                )}
                <circle cx={x} cy={y} r="11" fill="none" stroke={GOLD} strokeOpacity="0.9" strokeWidth="1.4" />
              </g>
            );
          })}
          {/* scale numbers */}
          {[0, 25, 50, 75, 100].map((n) => {
            const [x, y] = polar(160, 160, 114, START + (n / 100) * SWEEP);
            return <text key={n} x={x} y={y + 3} textAnchor="middle" fontSize="9" fontWeight="700" fill={pct !== null && n <= pct ? "#1a1408" : "#cbb27f"}>{n}</text>;
          })}
          {/* needle matches the fill exactly */}
          {pct !== null ? (
            <g>
              <line x1={hubX} y1={hubY} x2={needleX} y2={needleY} stroke="#f6dc9f" strokeWidth="3" strokeLinecap="round" />
              <circle cx={needleX} cy={needleY} r="6" fill="#f6dc9f" stroke="#5a3f16" strokeWidth="2" />
              <g className="astrolabe-glint" aria-hidden>
                <circle cx={needleX} cy={needleY} r="3" fill="#fff7e0" />
                <path d={`M ${needleX} ${needleY - 11} L ${needleX + 2.2} ${needleY - 2.2} L ${needleX + 11} ${needleY} L ${needleX + 2.2} ${needleY + 2.2} L ${needleX} ${needleY + 11} L ${needleX - 2.2} ${needleY + 2.2} L ${needleX - 11} ${needleY} L ${needleX - 2.2} ${needleY - 2.2} Z`} fill="#fff3cf" />
              </g>
            </g>
          ) : null}
          <circle cx="160" cy="160" r="82" fill="none" stroke={GOLD} strokeOpacity="0.6" strokeWidth="2" />
        </svg>
        {/* real Solomon, unaltered, as the caseback medallion */}
        <img
          src="/explore-solomon-magnifier.svg"
          alt=""
          draggable={false}
          className="absolute top-1/2 left-1/2 aspect-square w-[50%] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#e0b86a]/70 object-cover shadow-[0_0_36px_rgba(224,184,106,0.35)]"
        />
      </div>

      <p className="relative mt-1 text-center text-[12px] text-muted">Fuller gauge = hotter market</p>
      <div data-heat-mood={heatMood.mood} className={`${engravedGoldCard} relative mt-3 overflow-hidden px-4 py-3.5 text-center`}>
        <HeatPlaqueArt mood={heatMood.mood} intensity={heatMood.intensity} />
        <div className="relative">
        <p className="font-mono text-[11px] font-black tracking-[0.32em] text-[#e0b86a]">MARKET HEAT</p>
        <p className="font-serif text-[44px] leading-none font-semibold text-[#f1d08e] [text-shadow:0_2px_14px_rgba(0,0,0,0.85)]">{heat ? `${heat.pct}%` : "—"}</p>
        <p className="mt-1 text-[13px] font-semibold text-[#f3e3bd] [text-shadow:0_1px_8px_rgba(0,0,0,0.9)]">
          {heat ? `${heat.up} of ${heat.total} hot coins up in 24h` : "Live market data is unavailable right now."}
        </p>
        {heat ? (
          <div aria-hidden className="mx-auto mt-2 h-1 w-full max-w-[300px] overflow-hidden rounded-full bg-[#3a2d16]">
            <div className={`h-full rounded-full ${heatMood.mood === "cold" ? "bg-[#e8e2d2]" : "bg-gradient-to-r from-[#c96a1e] via-[#e0b86a] to-[#f6dc9f]"}`} style={{ width: `${heat.pct}%` }} />
          </div>
        ) : null}
        <p className="mt-1.5 text-[11.5px] text-[#d8c9a3] [text-shadow:0_1px_8px_rgba(0,0,0,0.9)]">
          {ticks.total > 0 ? `Inner ticks: ${ticks.checked} of ${ticks.total} exact mints checked` : "Inner ticks: exact-mint checks unavailable right now"}
          {stale ? ` · ${stale}` : ""}
          {practice ? " · Practice, no real money" : ""}
        </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => window.location.assign(practice ? PRACTICE_XRAY : "/xray")}
        className="relative mt-2.5 block min-h-16 w-full overflow-hidden rounded-[20px] border border-[#e0b86a]/70 bg-black text-left shadow-[inset_0_1px_0_rgba(240,205,132,0.4),0_10px_28px_rgba(0,0,0,0.5)] transition-[filter,transform] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1d08e] active:scale-[0.99]"
      >
        <img src="/banners/xray-dragon.svg" alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-y-0 right-0 h-full w-[62%] object-cover object-[72%_50%] [mask-image:linear-gradient(90deg,transparent,black_42%)] [-webkit-mask-image:linear-gradient(90deg,transparent,black_42%)]" />
        <span aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(0,0,0,0.92)_0%,rgba(0,0,0,0.72)_52%,rgba(0,0,0,0.08)_100%)]" />
        <span className="relative block px-4 py-3">
          <span className="block font-mono text-[10px] font-black tracking-[0.24em] text-[#e0b86a]">FREE WALLET HEALTH CHECK</span>
          <span className="mt-0.5 block text-[19px] font-black text-white">X-ray any wallet — free</span>
          <span className="block text-[11.5px] text-[#f3e3bd]/85">See dust, spam and locked SOL</span>
        </span>
      </button>
    </section>
  );
}
