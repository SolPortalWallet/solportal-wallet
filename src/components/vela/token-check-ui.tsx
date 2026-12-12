// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Token Check UI ("Check before you swap"), Long Tail hackathon feature built from Dec 1 2026.
 * Shared by the Swap screen (compact card + details sheet + high-risk confirm) and the standalone /token-check page.
 * Every surface that shows CoinGecko data renders <CoinGeckoAttribution />.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Info, ShieldAlert, ShieldCheck, ShieldQuestion, XCircle } from "lucide-react";
import {
  COINGECKO_ATTRIBUTION,
  ageText,
  crediblePoolSelection,
  firstPoolAt,
  pctText,
  totalLiquidity,
  usdShort,
  type ReasonSeverity,
  type TokenCheckLevel,
  type TokenCheckReason,
  type TokenCheckResponse,
} from "@/lib/vela/token-check";
import { isSolanaAddress } from "@/lib/vela/address";
import { DangerButton, Overlay } from "@/components/vela/ui";
import { useVisibility } from "@/lib/telegram/mode";
import { ShareVerdict, TokenCheckVisuals, TrapMapInstrument } from "@/components/vela/token-check-visuals";

// ---------- data hook ----------

export type TokenCheckState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string; retryable: boolean }
  | { kind: "done"; result: TokenCheckResponse };

const CLIENT_CACHE_MS = 120_000;
const clientCache = new Map<string, { at: number; result: TokenCheckResponse }>();

export async function fetchTokenCheck(mint: string): Promise<TokenCheckResponse> {
  const hit = clientCache.get(mint);
  if (hit && Date.now() - hit.at < CLIENT_CACHE_MS) return hit.result;
  let res: Response;
  try {
    res = await fetch(`/api/token-check?address=${encodeURIComponent(mint)}`);
  } catch {
    throw new TokenCheckFetchError("Couldn't reach Token Check. Check your connection.", true);
  }
  const body = (await res.json().catch(() => null)) as (TokenCheckResponse & { error?: string; code?: string }) | null;
  if (!res.ok || !body || body.error) {
    throw new TokenCheckFetchError(body?.error ?? "Couldn't check this token right now.", body?.code !== "invalid_address");
  }
  clientCache.set(mint, { at: Date.now(), result: body });
  return body;
}

export class TokenCheckFetchError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export function useTokenCheck(mint: string | null): TokenCheckState & { retry: () => void } {
  const [state, setState] = useState<TokenCheckState>({ kind: "idle" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!mint || !isSolanaAddress(mint)) {
      setState({ kind: "idle" });
      return;
    }
    let live = true;
    setState({ kind: "loading" });
    fetchTokenCheck(mint).then(
      (result) => live && setState({ kind: "done", result }),
      (e: unknown) =>
        live &&
        setState({
          kind: "error",
          message: e instanceof Error ? e.message : "Couldn't check this token right now.",
          retryable: e instanceof TokenCheckFetchError ? e.retryable : true,
        }),
    );
    return () => {
      live = false;
    };
  }, [mint, tick]);
  const retry = useCallback(() => {
    if (mint) clientCache.delete(mint);
    setTick((t) => t + 1);
  }, [mint]);
  return { ...state, retry };
}

// ---------- pieces ----------

export const LEVEL_STYLE: Record<TokenCheckLevel, { text: string; border: string; bg: string; dot: string; tone: string }> = {
  ok: { text: "text-emerald-300", border: "border-emerald-400/40", bg: "bg-emerald-400/10", dot: "bg-emerald-400", tone: "#5ee0a0" },
  careful: { text: "text-amber-300", border: "border-amber-400/45", bg: "bg-amber-400/10", dot: "bg-amber-400", tone: "#f5c451" },
  high: { text: "text-danger", border: "border-danger/55", bg: "bg-danger/10", dot: "bg-danger", tone: "#ff6b4a" },
  unknown: { text: "text-muted", border: "border-line", bg: "bg-surface", dot: "bg-muted", tone: "#8d8577" },
};

const SEVERITY_ICON: Record<ReasonSeverity, { Icon: typeof Info; cls: string; tone: string }> = {
  danger: { Icon: XCircle, cls: "text-danger", tone: "#ff6b4a" },
  warn: { Icon: AlertTriangle, cls: "text-amber-300", tone: "#f5c451" },
  info: { Icon: Info, cls: "text-accent", tone: "#e0b86a" },
  good: { Icon: CheckCircle2, cls: "text-emerald-300", tone: "#5ee0a0" },
};

/** Tone for the engraved `.tc-seal` ring; the colour is the accent, never a flat verdict box. */
const toneStyle = (tone: string) => ({ "--tc-tone": tone }) as React.CSSProperties;

export function LevelIcon({ level, className }: { level: TokenCheckLevel; className?: string }) {
  const cls = `${LEVEL_STYLE[level].text} ${className ?? "size-5"}`;
  if (level === "ok") return <ShieldCheck className={cls} aria-hidden />;
  if (level === "unknown") return <ShieldQuestion className={cls} aria-hidden />;
  return <ShieldAlert className={cls} aria-hidden />;
}

export function CoinGeckoAttribution({ className }: { className?: string }) {
  // Telegram mode: attribution stays, but as plain text (no links out to other sites there).
  const show = useVisibility();
  if (!show.outboundLinks)
    return (
      <p className={`text-[11px] text-muted ${className ?? ""}`}>
        <span className="inline-flex items-center gap-1.5 align-middle" aria-label={COINGECKO_ATTRIBUTION.text}>
          <span>Data provided by</span>
          <img src="/brand/coingecko-lockup-dark-bg.svg" alt="CoinGecko" width={73} height={16} className="h-4 w-auto" loading="lazy" decoding="async" />
        </span>
      </p>
    );
  // Official CoinGecko lockup from their Brand Kit (unaltered), per brand.coingecko.com/resources/attribution-guide.
  return (
    <p className={`text-[11px] text-muted ${className ?? ""}`}>
      <a
        href={COINGECKO_ATTRIBUTION.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={COINGECKO_ATTRIBUTION.text}
        className="inline-flex items-center gap-1.5 align-middle hover:text-accent"
      >
        <span>Data provided by</span>
        <img src="/brand/coingecko-lockup-dark-bg.svg" alt="CoinGecko" width={73} height={16} className="h-4 w-auto" loading="lazy" decoding="async" />
      </a>
    </p>
  );
}

export function ReasonList({ reasons, detailed }: { reasons: TokenCheckReason[]; detailed?: boolean }) {
  return (
    <ul className={detailed ? "divide-y divide-accent/10" : "space-y-2.5"}>
      {reasons.map((r) => {
        const { Icon, cls, tone } = SEVERITY_ICON[r.severity];
        return (
          <li key={r.key} className={`flex items-start ${detailed ? "gap-3.5 py-3.5 first:pt-1 last:pb-1" : "gap-2.5"}`}>
            {detailed ? (
              <span className="tc-seal grid size-9 shrink-0 place-items-center" style={toneStyle(tone)} aria-hidden="true">
                <Icon className={`size-4 ${cls}`} />
              </span>
            ) : (
              <Icon className={`mt-0.5 size-4 shrink-0 ${cls}`} aria-hidden />
            )}
            <span className="min-w-0 pt-0.5 text-sm text-pretty">
              <span className="font-bold break-words text-fg">{r.title}</span>
              {detailed ? <span className="mt-0.5 block max-w-3xl text-[13px] leading-relaxed break-words text-muted">{r.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// ---------- compact card (Swap) ----------

export function TokenCheckCard({ state, symbol, onDetails, onRetry }: { state: TokenCheckState; symbol: string; onDetails: () => void; onRetry: () => void }) {
  if (state.kind === "idle") return null;
  if (state.kind === "loading") {
    return (
      <div className="tc-panel mt-3 p-3.5" aria-busy="true" aria-label="Token Check loading">
        <div className="flex items-center gap-2.5 text-sm text-muted">
          <span className="tc-seal grid size-8 shrink-0 place-items-center" style={toneStyle("#e0b86a")} aria-hidden="true">
            <ShieldQuestion className="size-4 animate-pulse text-accent" />
          </span>
          <span className="min-w-0 truncate">Checking {symbol} before you swap…</span>
        </div>
        <CoinGeckoAttribution className="mt-2 pl-10.5" />
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="tc-panel mt-3 flex items-center justify-between gap-3 p-3.5 text-sm">
        <span className="flex min-w-0 items-center gap-2 text-muted">
          <ShieldQuestion className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 text-pretty">Token Check unavailable. {state.message}</span>
        </span>
        {state.retryable ? (
          <button type="button" onClick={onRetry} className="shrink-0 text-xs font-semibold text-accent">
            Retry
          </button>
        ) : null}
      </div>
    );
  }
  const { verdict } = state.result;
  const style = LEVEL_STYLE[verdict.level];
  return (
    <section className="tc-panel relative mt-3 overflow-hidden p-3.5" aria-label={`Token Check: ${verdict.label}`}>
      <span className="absolute inset-y-0 left-0 w-0.5" style={{ background: style.tone }} aria-hidden="true" />
      <button type="button" onClick={onDetails} className="flex w-full items-center gap-3 text-left">
        <span className="tc-seal grid size-10 shrink-0 place-items-center" style={toneStyle(style.tone)} aria-hidden="true">
          <LevelIcon level={verdict.level} className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className={`truncate text-sm font-bold ${style.text}`}>{verdict.label}</span>
            <span className="shrink-0 font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Token Check</span>
          </span>
          <span className="block truncate text-xs text-muted">{verdict.reasons[0]?.title ?? verdict.summary}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold text-accent">
          See details
          <ChevronRight className="size-3.5" aria-hidden />
        </span>
      </button>
      <CoinGeckoAttribution className="mt-2 pl-13" />
    </section>
  );
}

// ---------- full report (details sheet + standalone page) ----------

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tc-stat min-w-0 p-3.5 sm:p-4">
      <p className="font-mono text-[10px] leading-snug font-semibold tracking-[0.14em] text-muted uppercase">{label}</p>
      <p className="mt-1.5 text-lg font-bold tracking-tight break-words tabular-nums">{value}</p>
      {sub ? <p className="mt-0.5 text-[11px] leading-snug text-pretty text-muted">{sub}</p> : null}
    </div>
  );
}

/** Token art in an engraved double ring; a missing or broken image falls back to the symbol's initial. */
function TokenImg({ symbol, src, compact = false }: { symbol: string; src: string | null; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={`relative grid shrink-0 place-items-center rounded-full border border-accent/45 bg-black/50 p-1 shadow-[0_0_28px_rgba(224,184,106,.14)] ${
        compact ? "size-14" : "size-16 sm:size-20"
      }`}
    >
      <span className="absolute -inset-1.5 rounded-full border border-dashed border-accent/25" aria-hidden="true" />
      <span className="grid size-full place-items-center overflow-hidden rounded-full border border-accent/20 bg-surface-2 font-mono text-lg text-accent">
        {src && !failed ? <img src={src} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : symbol.slice(0, 1)}
      </span>
    </span>
  );
}

function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

function priceText(p: number): string {
  if (p >= 1) return `$${p.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  if (p >= 0.0001) return `$${p.toPrecision(4)}`;
  return `$${p.toExponential(2)}`;
}

export function TokenCheckReport({ result, now = Date.now(), compact = false }: { result: TokenCheckResponse; now?: number; compact?: boolean }) {
  const { data, verdict } = result;
  const style = LEVEL_STYLE[verdict.level];
  const { credible: pools, excluded: excludedPools } = crediblePoolSelection(data.pools);
  const liq = totalLiquidity(pools);
  const first = firstPoolAt(pools);
  const buys = pools.reduce((s, p) => s + (p.buys24h ?? 0), 0);
  const sells = pools.reduce((s, p) => s + (p.sells24h ?? 0), 0);
  const vol = pools.reduce((s, p) => s + (p.volume24hUsd ?? 0), 0);
  return (
    <div className={`tc-type ${compact ? "space-y-3.5" : "space-y-4 sm:space-y-5"}`}>
      {/*
        One instrument: identity and verdict share the top band, then the Trap Map runs the full
        width underneath. TrapMapInstrument carries its own evidence list, so squeezing it into a
        half column would cramp the very thing people came to read.
      */}
      <section className={`tc-instrument overflow-hidden ${compact ? "p-4" : "p-5 sm:p-7 lg:p-8"}`} aria-label="Token Check report">
        <div className={compact ? "" : "grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-center lg:gap-10"}>
          <div className="flex min-w-0 items-center gap-4 sm:gap-5">
            <TokenImg symbol={data.symbol ?? "?"} src={data.imageUrl} compact={compact} />
            <div className="min-w-0">
              <p className="tc-eyebrow">Token Check report</p>
              <h2 className={`mt-1.5 font-bold tracking-[-0.02em] break-words text-balance ${compact ? "text-xl" : "text-2xl sm:text-[32px] sm:leading-[1.1]"}`}>
                {data.name ?? "Unknown token"}
              </h2>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted">
                {data.symbol ? <span className="max-w-full truncate font-semibold text-accent">{data.symbol}</span> : null}
                <span title={data.address}>{shortAddr(data.address)}</span>
                {data.priceUsd !== null ? <span className="tabular-nums text-fg/85">{priceText(data.priceUsd)}</span> : null}
              </p>
            </div>
          </div>

          <div className={compact ? "mt-5" : "lg:border-l lg:border-accent/15 lg:pl-10"}>
            <div className="flex items-start gap-4">
              <span className={`tc-seal grid shrink-0 place-items-center ${compact ? "size-12" : "size-14 sm:size-16"}`} style={toneStyle(style.tone)} aria-hidden="true">
                <LevelIcon level={verdict.level} className={compact ? "size-6" : "size-7"} />
              </span>
              <div className="min-w-0 pt-0.5">
                <p className="tc-eyebrow">Verdict</p>
                <p className={`mt-1 font-bold tracking-tight break-words ${style.text} ${compact ? "text-xl" : "text-2xl sm:text-[28px] sm:leading-[1.15]"}`}>{verdict.label}</p>
                <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-pretty text-fg/85">{verdict.summary}</p>
              </div>
            </div>
          </div>
        </div>

        {/* No extra rule here: the Trap Map brings its own hairline title. */}
        <div className={compact ? "mt-5" : "mt-7 sm:mt-8"}>
          <TrapMapInstrument result={result} now={now} compact={compact} />
        </div>
        {!compact ? (
          <div className="mt-6 flex flex-col gap-3 border-t border-accent/15 pt-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div className="min-w-0">
              <p className="tc-eyebrow">Share the verdict</p>
              <CoinGeckoAttribution className="mt-1.5" />
            </div>
            <div className="w-full shrink-0 sm:w-96">
              <ShareVerdict result={result} primary />
            </div>
          </div>
        ) : null}
      </section>

      <TokenCheckVisuals result={result} now={now} compact={compact} includeTrapMap={false} />

      {compact ? (
        <CoinGeckoAttribution />
      ) : (
        <div className="tc-panel flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-5">
          <div className="min-w-0">
            <p className="tc-eyebrow">Share the verdict</p>
            <CoinGeckoAttribution className="mt-1.5" />
          </div>
          <div className="shrink-0 sm:w-80">
            <ShareVerdict result={result} />
          </div>
        </div>
      )}

      {verdict.reasons.length ? (
        <section className={`tc-panel ${compact ? "p-4" : "p-5 sm:p-7"}`} aria-label="Why Token Check gave this verdict">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <h3 className="text-lg font-bold tracking-tight">Why this verdict</h3>
            <p className="tc-eyebrow">The evidence</p>
          </div>
          <div className="tc-rule mt-3 mb-2" aria-hidden="true" />
          <ReasonList reasons={verdict.reasons} detailed />
        </section>
      ) : null}

      <section aria-label="Token numbers">
        {compact ? null : <p className="tc-eyebrow mb-3">The numbers</p>}
        <div className={`grid grid-cols-2 gap-2.5 ${compact ? "" : "sm:gap-3 lg:grid-cols-3"}`}>
          <Stat label="Liquidity (credible pools)" value={liq !== null ? usdShort(liq) : "—"} sub={excludedPools.length ? `${excludedPools.length} implausible reserve${excludedPools.length === 1 ? "" : "s"} excluded` : "Credible returned top pools"} />
          <Stat label="Pool age" value={first !== null ? ageText(Math.max(0, now - first)) : "—"} sub={first !== null ? "Age of oldest credible top pool" : undefined} />
          <Stat label="24h buys / sells" value={pools.length ? `${buys.toLocaleString("en-US")} / ${sells.toLocaleString("en-US")}` : "—"} sub={pools.length ? `${usdShort(vol)} volume` : undefined} />
          <Stat
            label="Top 10 holders"
            value={data.top10Pct !== null ? pctText(data.top10Pct) : "—"}
            sub={data.holderCount !== null ? `${data.holderCount.toLocaleString("en-US")} holders` : undefined}
          />
          <Stat label="Mint authority" value={data.mintAuthority === "yes" ? "On" : data.mintAuthority === "no" ? "Off" : "—"} sub="Can more be created?" />
          <Stat label="Freeze authority" value={data.freezeAuthority === "yes" ? "On" : data.freezeAuthority === "no" ? "Off" : "—"} sub="Can balances be frozen?" />
        </div>
        {data.trades ? (
          <p className="tc-panel mt-2.5 px-4 py-3 text-xs leading-relaxed text-pretty text-muted sm:mt-3">
            Latest {data.trades.count} trades{data.trades.source === "pool" ? " in the top pool" : ""}: {data.trades.buys} buys ({usdShort(data.trades.buyUsd)}) vs{" "}
            {data.trades.sells} sells ({usdShort(data.trades.sellUsd)}).
          </p>
        ) : null}
      </section>

      {pools.length || data.topHolders?.length ? (
        <div className={`grid items-start gap-3.5 ${!compact && pools.length && data.topHolders?.length ? "sm:gap-4 lg:grid-cols-2" : ""}`}>
          {pools.length ? (
            <section className={`tc-panel min-w-0 ${compact ? "p-4" : "p-5 sm:p-6"}`} aria-label="Credible top pools">
              <h3 className="tc-eyebrow">Credible top pools</h3>
              <ul className="mt-2 divide-y divide-accent/10">
                {pools.slice(0, 3).map((p, i) => (
                  <li key={p.address} className="flex items-center gap-3 py-3 text-sm last:pb-1">
                    <span className="shrink-0 font-mono text-[11px] tracking-[0.14em] text-accent/70" aria-hidden="true">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold" title={p.name}>
                        {p.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted">
                        {p.dex ?? "DEX"}
                        {p.createdAt ? ` · ${ageText(Math.max(0, now - p.createdAt))} old` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block font-bold">{p.liquidityUsd !== null ? usdShort(p.liquidityUsd) : "—"}</span>
                      <span className="block text-[11px] text-muted">liquidity</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {data.topHolders?.length ? (
            <section className={`tc-panel min-w-0 ${compact ? "p-4" : "p-5 sm:p-6"}`} aria-label="Largest holders">
              <h3 className="tc-eyebrow">Largest holders</h3>
              <ul className="mt-2 divide-y divide-accent/10">
                {data.topHolders.slice(0, 5).map((h) => (
                  <li key={h.address} className="py-2.5 text-sm last:pb-1">
                    <span className="flex items-center justify-between gap-3">
                      <span className="min-w-0 truncate font-mono text-xs" title={h.address}>
                        {h.label ?? shortAddr(h.address)}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{pctText(h.pct)}</span>
                    </span>
                    <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true">
                      <span className="block h-full rounded-full bg-accent/70" style={{ width: `${Math.max(0, Math.min(100, h.pct))}%` }} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}

      {result.notes.length ? (
        <section className={`tc-panel ${compact ? "p-4" : "p-5 sm:p-6"}`} aria-label="Data notes">
          <h3 className="tc-eyebrow">Data notes</h3>
          <ul className="mt-2.5 space-y-1.5 text-[11px] leading-relaxed text-muted">
            {result.notes.map((n) => (
              <li key={n} className="flex gap-2">
                <span className="text-accent/70" aria-hidden="true">
                  ·
                </span>
                <span className="min-w-0 text-pretty break-words">{n}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <footer>
        <div className="tc-rule" aria-hidden="true" />
        <div className="pt-3.5">
          <CoinGeckoAttribution />
          <p className="mt-1.5 max-w-3xl text-[11px] leading-relaxed text-pretty text-muted">
            {result.disclaimer} Checked {new Date(result.generatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · Solana mainnet.
          </p>
        </div>
      </footer>
    </div>
  );
}

export function TokenCheckSheet({ result, onClose }: { result: TokenCheckResponse; onClose: () => void }) {
  return (
    <Overlay label="Token Check details" onClose={onClose}>
      <TokenCheckReport result={result} compact />
      <a
        href={`/token-check?address=${encodeURIComponent(result.address)}`}
        className="tc-panel mt-3.5 flex h-12 items-center justify-center gap-1 px-4 text-center text-sm font-bold text-accent"
      >
        Open full Token Check page
        <ChevronRight className="size-4" aria-hidden />
      </a>
    </Overlay>
  );
}

/** Extra step before a High-risk swap: the user must tick that they read the warning. */
export function HighRiskConfirm({ result, onCancel, onConfirm }: { result: TokenCheckResponse; onCancel: () => void; onConfirm: () => void }) {
  const [ack, setAck] = useState(false);
  const symbol = result.data.symbol ?? "this token";
  return (
    <Overlay label="High risk token" onClose={onCancel}>
      <div className="flex items-center gap-3.5">
        <span className="tc-seal grid size-12 shrink-0 place-items-center" style={toneStyle("#ff6b4a")} aria-hidden="true">
          <ShieldAlert className="size-6 text-danger" />
        </span>
        <div className="min-w-0">
          <p className="tc-eyebrow">Token Check</p>
          <h2 className="mt-0.5 text-xl font-bold tracking-tight break-words text-danger">High risk: {symbol}</h2>
        </div>
      </div>
      <p className="mt-3 text-sm text-pretty text-muted">Token Check found serious warning signs. Read them before you swap.</p>
      <div className="tc-panel relative mt-3 overflow-hidden p-4">
        <span className="absolute inset-y-0 left-0 w-0.5 bg-danger" aria-hidden="true" />
        <ReasonList reasons={result.verdict.reasons.filter((r) => r.severity === "danger" || r.severity === "warn")} detailed />
      </div>
      <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm text-pretty">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#ff6b4a]" />
        I understand I could lose everything I swap into {symbol}.
      </label>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} className="h-12 rounded-control border border-line text-base font-bold">
          Go back
        </button>
        <DangerButton disabled={!ack} onClick={onConfirm}>
          Swap anyway
        </DangerButton>
      </div>
      <CoinGeckoAttribution className="mt-3 text-center" />
    </Overlay>
  );
}
