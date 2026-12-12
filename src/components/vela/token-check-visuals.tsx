// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Original CSS/SVG Trap Map visuals. No new data requests, dependencies, tracking or wallet data. */
import { useMemo, useState } from "react";
import { Check, Copy, Download, Share2 } from "lucide-react";
import { crediblePoolSelection, estimatedExit, pctText, totalLiquidity, usdShort, type TokenCheckResponse } from "@/lib/vela/token-check";
import { tokenCheckInsights, type TrapStatus } from "@/lib/vela/token-check-insights";

const STATUS: Record<TrapStatus, { label: string; color: string; text: string; border: string }> = {
  good: { label: "Looks stronger", color: "#5ee0a0", text: "text-emerald-300", border: "border-emerald-400/35" },
  info: { label: "Know this", color: "#e0b86a", text: "text-accent", border: "border-accent/40" },
  caution: { label: "Caution", color: "#f5c451", text: "text-amber-300", border: "border-amber-400/40" },
  danger: { label: "Danger", color: "#ff6b4a", text: "text-danger", border: "border-danger/45" },
  unknown: { label: "Unknown", color: "#8d8577", text: "text-muted", border: "border-line" },
};

function point(i: number, reach: number, radius = 88) {
  const angle = -Math.PI / 2 + (i * Math.PI * 2) / 5;
  return { x: 150 + Math.cos(angle) * radius * reach, y: 132 + Math.sin(angle) * radius * reach };
}
const polygon = (reach: number) => Array.from({ length: 5 }, (_, i) => point(i, reach)).map((p) => `${p.x},${p.y}`).join(" ");

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-card border border-accent/20 bg-[radial-gradient(circle_at_50%_0%,rgba(224,184,106,.12),transparent_55%),rgba(0,0,0,.28)] p-4 shadow-[inset_0_1px_0_rgba(224,184,106,.12)]">
      <p className="font-mono text-[10px] font-semibold tracking-[0.2em] text-accent uppercase">{title}</p>
      {sub ? <p className="mt-1 text-xs text-pretty text-muted">{sub}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function TokenCheckVisuals({ result, now, compact = false }: { result: TokenCheckResponse; now: number; compact?: boolean }) {
  const insights = useMemo(() => tokenCheckInsights(result.data, now), [result.data, now]);
  const { dimensions, coverage, flow, pools, whale, biggest } = insights;
  const [sell, setSell] = useState(500);
  const exit = biggest?.liquidityUsd ? estimatedExit(biggest.liquidityUsd, sell) : null;
  const exitTone = !exit ? "text-muted" : exit.priceDropPct < 2 ? "text-emerald-300" : exit.priceDropPct < 10 ? "text-accent" : exit.priceDropPct < 30 ? "text-amber-300" : "text-danger";
  const exitLabel = !exit ? "Cannot estimate" : exit.priceDropPct < 2 ? "Wide exit" : exit.priceDropPct < 10 ? "Noticeable squeeze" : exit.priceDropPct < 30 ? "Hard exit" : "Trap door";
  const flowTotal = flow ? flow.buyWeight + flow.sellWeight : 0;

  return (
    <div className="space-y-3">
      <style>{`
        @keyframes tc-sweep { to { transform: rotate(360deg) } }
        @keyframes tc-rise { from { opacity:0; transform:translateY(8px) } to { opacity:1; transform:none } }
        .tc-sweep { transform-origin:150px 132px; animation:tc-sweep 9s linear infinite }
        .tc-rise { animation:tc-rise .55s ease-out both }
        @media (prefers-reduced-motion: reduce) { .tc-sweep,.tc-rise { animation:none } }
      `}</style>

      <Section title="Trap Map" sub="Five checks, no made-up safety score. A short point means caution, danger or missing data.">
        <div className="tc-rise">
          <svg viewBox="0 0 300 264" className="mx-auto w-full max-w-[340px]" role="img" aria-label={dimensions.map((d) => `${d.label}: ${STATUS[d.status].label}, ${d.headline}`).join(". ")}>
            <defs>
              <radialGradient id="tc-glow"><stop offset="0%" stopColor="#e0b86a" stopOpacity=".2" /><stop offset="100%" stopColor="#e0b86a" stopOpacity="0" /></radialGradient>
              <linearGradient id="tc-beam" x1="0" x2="1"><stop offset="0%" stopColor="#e0b86a" stopOpacity="0" /><stop offset="100%" stopColor="#e0b86a" stopOpacity=".28" /></linearGradient>
            </defs>
            <circle cx="150" cy="132" r="108" fill="url(#tc-glow)" />
            {[1, 0.75, 0.5, 0.25].map((r) => <polygon key={r} points={polygon(r)} fill="none" stroke="#e0b86a" strokeOpacity={r === 1 ? 0.42 : 0.16} />)}
            {dimensions.map((_, i) => { const p = point(i, 1); return <line key={i} x1="150" y1="132" x2={p.x} y2={p.y} stroke="#e0b86a" strokeOpacity=".16" />; })}
            <path className="tc-sweep" d="M150 132 L150 38 A94 94 0 0 1 205 56 Z" fill="url(#tc-beam)" opacity=".55" />
            <polygon points={dimensions.map((d, i) => point(i, d.reach)).map((p) => `${p.x},${p.y}`).join(" ")} fill="#e0b86a" fillOpacity=".16" stroke="#e0b86a" strokeWidth="1.6" strokeLinejoin="round" />
            {dimensions.map((d, i) => {
              const p = point(i, d.reach); const l = point(i, 1.13);
              const anchor = i === 1 ? "start" : i === 4 ? "end" : "middle";
              const labelX = i === 1 ? l.x + 4 : i === 4 ? l.x - 4 : l.x;
              return (
                <g key={d.key}>
                  <circle cx={p.x} cy={p.y} r="7" fill="#100d09" stroke={STATUS[d.status].color} strokeWidth="2.4" strokeDasharray={d.status === "unknown" ? "2 2" : undefined} />
                  <circle cx={p.x} cy={p.y} r="2.4" fill={STATUS[d.status].color} />
                  <text x={labelX} y={l.y} textAnchor={anchor} dominantBaseline="middle" fill="#d8c9a8" fontSize="10" fontWeight="650">{d.label}</text>
                </g>
              );
            })}
            <circle cx="150" cy="132" r="17" fill="#17120b" stroke="#e0b86a" strokeOpacity=".65" />
            <path d="M150 120l8 3v6c0 6-3.5 10-8 13-4.5-3-8-7-8-13v-6z" fill="none" stroke="#e0b86a" strokeWidth="1.5" />
          </svg>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {dimensions.map((d) => (
              <li key={d.key} className={`rounded-control border bg-black/25 px-3 py-2 ${STATUS[d.status].border}`}>
                <span className="flex items-baseline justify-between gap-2"><span className="text-xs font-semibold">{d.label}</span><span className={`text-[10px] font-semibold tracking-wide uppercase ${STATUS[d.status].text}`}>{STATUS[d.status].label}</span></span>
                <span className="mt-0.5 block text-sm font-semibold tabular-nums">{d.headline}</span>
                <span className="block text-[11px] leading-snug text-muted">{d.detail}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-pretty text-muted">
            Data coverage: <span className="font-semibold text-fg">{coverage.level}</span> · {coverage.present.length}/5 core checks
            {coverage.missing.length ? ` · missing ${coverage.missing.join(", ")}` : " · every core check returned"}
          </p>
        </div>
      </Section>

      <Section title="Can I get out?" sub={biggest?.liquidityUsd ? `Exit Check uses the biggest credible returned pool (${usdShort(biggest.liquidityUsd)}${biggest.dex ? ` on ${biggest.dex}` : ""}), not all pools added together.` : "No credible pool liquidity was returned."}>
        {exit ? (
          <>
            <div className="flex items-end justify-between gap-3">
              <div><p className="text-xs text-muted">Holding worth</p><p className="text-2xl font-semibold tabular-nums">{usdShort(sell)}</p></div>
              <div className="text-right"><p className={`text-sm font-semibold ${exitTone}`}>{exitLabel}</p><p className="text-xs text-muted">roughly {usdShort(exit.proceedsUsd)} back</p></div>
            </div>
            <input aria-label="Holding value to test selling" type="range" min="50" max="5000" step="50" value={sell} onChange={(e) => setSell(Number(e.target.value))} className="mt-3 w-full accent-[#e0b86a]" />
            <div className="mt-1 flex gap-1.5">{[100, 500, 1000, 5000].map((n) => <button key={n} type="button" onClick={() => setSell(n)} className={`rounded-full border px-2.5 py-1 text-[11px] ${sell === n ? "border-accent text-accent" : "border-line text-muted"}`}>{usdShort(n)}</button>)}</div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-center">
              <div className="rounded-control bg-black/30 p-2.5"><p className={`text-lg font-semibold tabular-nums ${exitTone}`}>{pctText(exit.priceDropPct)}</p><p className="text-[11px] text-muted">estimated price drop</p></div>
              <div className="rounded-control bg-black/30 p-2.5"><p className="text-lg font-semibold tabular-nums">{pctText(exit.shortfallPct)}</p><p className="text-[11px] text-muted">less than starting value</p></div>
            </div>
            <p className="mt-2 text-[11px] leading-snug text-muted">Rough simple-pool math before fees. Real routing, concentrated liquidity, other traders and a changing pool can make the result better or worse.</p>
          </>
        ) : <p className="text-sm text-muted">Token Check cannot estimate an exit without a usable pool. That is not a green light.</p>}
      </Section>

      {!compact ? <div className="grid gap-3 sm:grid-cols-2">
        <Section title="Buyers vs sellers" sub={flow?.sourceLabel ?? "No usable recent trading sample returned."}>
          {flow && flowTotal > 0 ? (
            <>
              <div className="flex h-5 overflow-hidden rounded-full border border-line bg-black/40" role="img" aria-label={`${flow.buys} buys and ${flow.sells} sells, shown by ${flow.weightLabel}`}>
                <span className="bg-emerald-400/80" style={{ width: `${(flow.buyWeight / flowTotal) * 100}%` }} />
                <span className="bg-[#ff6b4a]/85" style={{ width: `${(flow.sellWeight / flowTotal) * 100}%` }} />
              </div>
              <div className="mt-2 flex justify-between gap-2 text-xs"><span><b className="text-emerald-300">{flow.buys.toLocaleString("en-US")} buys</b>{flow.buyUsd !== null ? <span className="block text-muted">{usdShort(flow.buyUsd)}</span> : null}</span><span className="text-right"><b className="text-danger">{flow.sells.toLocaleString("en-US")} sells</b>{flow.sellUsd !== null ? <span className="block text-muted">{usdShort(flow.sellUsd)}</span> : null}</span></div>
              <p className="mt-2 text-[11px] text-muted">Bar sized by {flow.weightLabel}.{flow.volume24hUsd !== null ? ` Credible returned pools traded ${usdShort(flow.volume24hUsd)} in 24h.` : ""}</p>
            </>
          ) : <p className="text-sm text-muted">Trading flow is unknown, not balanced.</p>}
        </Section>

        <Section title="Whale dump" sub="Concentration first. No fake crash number when the inputs do not support one.">
          <p className="text-2xl font-semibold tabular-nums">{whale.largestPct === null ? whale.top10Pct === null ? "Unknown" : `Top 10 ${pctText(whale.top10Pct)}` : pctText(whale.largestPct)}</p>
          <p className="text-xs text-pretty text-muted">
            {whale.largestPct !== null ? `Largest returned holder${whale.largestLabel ? ` (${whale.largestLabel})` : ""}. ` : ""}
            {whale.top10Pct !== null && whale.largestPct !== null ? `Top 10 hold ${pctText(whale.top10Pct)}. ` : ""}
            Holders can be pools, exchanges or treasuries.
          </p>
          {whale.markedUsd !== null ? <p className="mt-2 text-sm">Marked at about <b>{usdShort(whale.markedUsd)}</b> using FDV.</p> : null}
          {whale.estimate ? <p className="mt-1 text-xs leading-snug text-muted">Selling it all into the biggest simple pool could drop price about {pctText(whale.estimate.priceDropPct)} before fees and routing.</p> : whale.estimateWithheld ? <p className="mt-1 text-xs leading-snug text-muted">{whale.estimateWithheld}</p> : null}
        </Section>
      </div> : null}

      {!compact ? <Section title="Pool Map" sub={`${pools.biggestSharePct === null ? "No credible pool liquidity returned." : `Biggest pool holds ${pctText(pools.biggestSharePct)} of credible returned depth across ${pools.knownPools} pool${pools.knownPools === 1 ? "" : "s"}.`}${pools.excludedPools ? ` Excluded ${pools.excludedPools} implausible pool reserve${pools.excludedPools === 1 ? "" : "s"} unsupported by 24h trading.` : ""}`}>
        {pools.items.length ? (
          <ul className="space-y-2">
            {pools.items.map(({ pool, liquidityUsd, sharePct }) => {
              const size = 34 + Math.sqrt(sharePct / 100) * 54;
              return (
                <li key={pool.address} className="flex min-h-14 items-center gap-3">
                  <span aria-hidden className="grid shrink-0 place-items-center rounded-full border border-accent/55 bg-[radial-gradient(circle_at_35%_30%,rgba(224,184,106,.5),rgba(224,184,106,.08)_62%,rgba(0,0,0,.2))] shadow-[0_0_18px_rgba(224,184,106,.12)]" style={{ width: size, height: size }}><span className="size-1.5 rounded-full bg-accent" /></span>
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{pool.dex ?? pool.name}</span><span className="block truncate text-[11px] text-muted">{pool.name}</span></span>
                  <span className="shrink-0 text-right tabular-nums"><b className="block text-sm">{usdShort(liquidityUsd)}</b><span className="text-[11px] text-muted">{pctText(sharePct)}</span></span>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-muted">Pool depth is unknown.</p>}
      </Section> : null}
    </div>
  );
}

export function tokenCheckShareText(result: TokenCheckResponse, url: string): string {
  const d = result.data;
  const selection = crediblePoolSelection(d.pools);
  const liq = totalLiquidity(selection.credible);
  const dims = tokenCheckInsights(d, result.generatedAt).dimensions.map((x) => `${x.label}: ${STATUS[x.status].label}`).join(" · ");
  return [
    `SolPortal Token Check: ${d.symbol ?? d.name ?? "Solana token"} — ${result.verdict.label}`,
    result.verdict.summary,
    dims,
    `${liq === null ? "Credible pool liquidity: unknown" : `Credible returned pool liquidity: ${usdShort(liq)}`}${selection.excluded.length ? ` (${selection.excluded.length} implausible reserve${selection.excluded.length === 1 ? "" : "s"} excluded)` : ""}`,
    "Data provided by CoinGecko. Verdict labels are SolPortal's own. Not financial advice.",
    url,
  ].join("\n");
}

async function reportCard(result: TokenCheckResponse): Promise<Blob> {
  const canvas = document.createElement("canvas"); canvas.width = 1200; canvas.height = 630;
  const c = canvas.getContext("2d"); if (!c) throw new Error("Canvas unavailable");
  const d = result.data; const insights = tokenCheckInsights(d, result.generatedAt);
  const grad = c.createRadialGradient(600, 0, 50, 600, 0, 760); grad.addColorStop(0, "#2b2112"); grad.addColorStop(1, "#080604");
  c.fillStyle = grad; c.fillRect(0, 0, 1200, 630);
  c.strokeStyle = "rgba(224,184,106,.55)"; c.lineWidth = 2; c.strokeRect(28, 28, 1144, 574);
  c.fillStyle = "#e0b86a"; c.font = "600 24px system-ui, sans-serif"; c.fillText("SOLPORTAL  ·  TOKEN CHECK", 72, 86);
  c.fillStyle = "#f5ead2"; c.font = "700 58px system-ui, sans-serif"; c.fillText((d.symbol ?? d.name ?? "Solana token").slice(0, 24), 72, 164);
  c.font = "400 24px system-ui, sans-serif"; c.fillStyle = "#b9ab90"; c.fillText(`${d.address.slice(0, 8)}…${d.address.slice(-8)}  ·  Solana mainnet`, 72, 204);
  c.fillStyle = result.verdict.level === "high" ? "#ff6b4a" : result.verdict.level === "careful" ? "#f5c451" : result.verdict.level === "ok" ? "#5ee0a0" : "#b9ab90";
  c.font = "700 46px system-ui, sans-serif"; c.fillText(result.verdict.label, 72, 282);
  insights.dimensions.forEach((x, i) => {
    const y = 350 + i * 42;
    c.fillStyle = STATUS[x.status].color; c.beginPath(); c.arc(84, y - 8, 8, 0, Math.PI * 2); c.fill();
    c.fillStyle = "#f5ead2"; c.font = "600 24px system-ui, sans-serif"; c.fillText(x.label, 112, y);
    c.fillStyle = "#b9ab90"; c.font = "400 23px system-ui, sans-serif"; c.fillText(`${STATUS[x.status].label} — ${x.headline}`.slice(0, 58), 290, y);
  });
  c.strokeStyle = "rgba(224,184,106,.35)"; c.beginPath(); c.arc(950, 250, 132, 0, Math.PI * 2); c.stroke();
  c.beginPath(); c.arc(950, 250, 88, 0, Math.PI * 2); c.stroke();
  c.fillStyle = "#e0b86a"; c.font = "700 25px system-ui, sans-serif"; c.textAlign = "center"; c.fillText("TRAP", 950, 242); c.fillText("MAP", 950, 276); c.textAlign = "left";
  c.fillStyle = "#8d8577"; c.font = "400 18px system-ui, sans-serif";
  c.fillText("Data provided by CoinGecko · Verdict labels are SolPortal's own · Not financial advice", 72, 586);
  return new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Card failed")), "image/png"));
}

export function ShareVerdict({ result }: { result: TokenCheckResponse }) {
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
  return (
    <div>
      <div className="grid grid-cols-3 gap-2">
        <button type="button" onClick={() => void share()} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-accent/55 text-xs font-semibold text-accent"><Share2 className="size-4" /> Share</button>
        <button type="button" onClick={() => void copy()} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-line text-xs font-semibold"><Copy className="size-4" /> Copy</button>
        <button type="button" onClick={() => void save()} className="flex h-11 items-center justify-center gap-1.5 rounded-control border border-line text-xs font-semibold"><Download className="size-4" /> Card</button>
      </div>
      {note ? <p className="mt-1.5 flex items-center gap-1 text-[11px] text-muted" role="status"><Check className="size-3" />{note}</p> : null}
    </div>
  );
}
