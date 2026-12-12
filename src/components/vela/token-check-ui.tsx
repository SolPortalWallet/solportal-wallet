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
import { ShareVerdict, TokenCheckVisuals } from "@/components/vela/token-check-visuals";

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

export const LEVEL_STYLE: Record<TokenCheckLevel, { text: string; border: string; bg: string; dot: string }> = {
  ok: { text: "text-emerald-300", border: "border-emerald-400/40", bg: "bg-emerald-400/10", dot: "bg-emerald-400" },
  careful: { text: "text-amber-300", border: "border-amber-400/45", bg: "bg-amber-400/10", dot: "bg-amber-400" },
  high: { text: "text-danger", border: "border-danger/55", bg: "bg-danger/10", dot: "bg-danger" },
  unknown: { text: "text-muted", border: "border-line", bg: "bg-surface", dot: "bg-muted" },
};

const SEVERITY_ICON: Record<ReasonSeverity, { Icon: typeof Info; cls: string }> = {
  danger: { Icon: XCircle, cls: "text-danger" },
  warn: { Icon: AlertTriangle, cls: "text-amber-300" },
  info: { Icon: Info, cls: "text-accent" },
  good: { Icon: CheckCircle2, cls: "text-emerald-300" },
};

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
    <ul className="space-y-2.5">
      {reasons.map((r) => {
        const { Icon, cls } = SEVERITY_ICON[r.severity];
        return (
          <li key={r.key} className="flex items-start gap-2.5">
            <Icon className={`mt-0.5 size-4 shrink-0 ${cls}`} aria-hidden />
            <span className="min-w-0 text-sm text-pretty">
              <span className="font-medium text-fg">{r.title}</span>
              {detailed ? <span className="mt-0.5 block text-[13px] leading-snug text-muted">{r.detail}</span> : null}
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
      <div className="mt-3 rounded-card border border-line bg-surface p-3" aria-busy="true" aria-label="Token Check loading">
        <div className="flex items-center gap-2 text-sm text-muted">
          <ShieldQuestion className="size-4 animate-pulse text-accent" aria-hidden />
          Checking {symbol} before you swap…
        </div>
        <CoinGeckoAttribution className="mt-1.5" />
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="mt-3 flex items-center justify-between gap-3 rounded-card border border-line bg-surface p-3 text-sm">
        <span className="flex min-w-0 items-center gap-2 text-muted">
          <ShieldQuestion className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 text-pretty">Token Check unavailable. {state.message}</span>
        </span>
        {state.retryable ? (
          <button type="button" onClick={onRetry} className="shrink-0 text-xs font-medium text-accent">
            Retry
          </button>
        ) : null}
      </div>
    );
  }
  const { verdict } = state.result;
  const style = LEVEL_STYLE[verdict.level];
  return (
    <section className={`mt-3 rounded-card border ${style.border} ${style.bg} p-3`} aria-label={`Token Check: ${verdict.label}`}>
      <button type="button" onClick={onDetails} className="flex w-full items-center gap-2.5 text-left">
        <LevelIcon level={verdict.level} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`text-sm font-semibold ${style.text}`}>{verdict.label}</span>
            <span className="font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Token Check</span>
          </span>
          <span className="block truncate text-xs text-muted">{verdict.reasons[0]?.title ?? verdict.summary}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-accent">
          See details
          <ChevronRight className="size-3.5" aria-hidden />
        </span>
      </button>
      <CoinGeckoAttribution className="mt-1.5 pl-7.5" />
    </section>
  );
}

// ---------- full report (details sheet + standalone page) ----------

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-control border border-line bg-bg/40 p-3">
      <p className="text-[11px] text-muted">{label}</p>
      <p className="mt-0.5 text-base font-semibold tabular-nums">{value}</p>
      {sub ? <p className="text-[11px] text-muted">{sub}</p> : null}
    </div>
  );
}

function TokenImg({ symbol, src }: { symbol: string; src: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-full border border-line bg-surface-2 font-mono text-sm text-accent">
      {src && !failed ? <img src={src} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : symbol.slice(0, 1)}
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
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <TokenImg symbol={data.symbol ?? "?"} src={data.imageUrl} />
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">{data.name ?? "Unknown token"}</p>
          <p className="truncate font-mono text-xs text-muted">
            {data.symbol ? `${data.symbol} · ` : ""}
            {shortAddr(data.address)}
            {data.priceUsd !== null ? ` · ${priceText(data.priceUsd)}` : ""}
          </p>
        </div>
      </div>

      <div className={`rounded-card border ${style.border} ${style.bg} p-4`}>
        <div className="flex items-center gap-2">
          <LevelIcon level={verdict.level} className="size-6" />
          <p className={`text-xl font-semibold ${style.text}`}>{verdict.label}</p>
        </div>
        <p className="mt-1 text-sm text-pretty text-fg/90">{verdict.summary}</p>
      </div>

      <TokenCheckVisuals result={result} now={now} compact={compact} />
      <CoinGeckoAttribution />
      {!compact ? <ShareVerdict result={result} /> : null}
      {verdict.reasons.length ? (
        <section className="rounded-card border border-line bg-bg/30 p-4" aria-label="Why Token Check gave this verdict">
          <p className="mb-3 font-mono text-[10px] font-semibold tracking-[0.2em] text-accent uppercase">Why this verdict</p>
          <ReasonList reasons={verdict.reasons} detailed />
        </section>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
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
        <p className="text-xs text-pretty text-muted">
          Latest {data.trades.count} trades{data.trades.source === "pool" ? " in the top pool" : ""}: {data.trades.buys} buys ({usdShort(data.trades.buyUsd)}) vs{" "}
          {data.trades.sells} sells ({usdShort(data.trades.sellUsd)}).
        </p>
      ) : null}

      {pools.length ? (
        <div>
          <p className="mb-1.5 text-xs font-medium tracking-wide text-muted uppercase">Credible top pools</p>
          <ul className="divide-y divide-line rounded-card border border-line">
            {pools.slice(0, 3).map((p) => (
              <li key={p.address} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block truncate text-[11px] text-muted">
                    {p.dex ?? "DEX"}
                    {p.createdAt ? ` · ${ageText(Math.max(0, now - p.createdAt))} old` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="block">{p.liquidityUsd !== null ? usdShort(p.liquidityUsd) : "—"}</span>
                  <span className="block text-[11px] text-muted">liquidity</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {data.topHolders?.length ? (
        <div>
          <p className="mb-1.5 text-xs font-medium tracking-wide text-muted uppercase">Largest holders</p>
          <ul className="divide-y divide-line rounded-card border border-line">
            {data.topHolders.slice(0, 5).map((h) => (
              <li key={h.address} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 truncate font-mono text-xs">{h.label ?? shortAddr(h.address)}</span>
                <span className="shrink-0 tabular-nums">{pctText(h.pct)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.notes.length ? (
        <ul className="space-y-1 text-[11px] text-muted">
          {result.notes.map((n) => (
            <li key={n}>· {n}</li>
          ))}
        </ul>
      ) : null}

      <div className="border-t border-line pt-3">
        <CoinGeckoAttribution />
        <p className="mt-1 text-[11px] text-pretty text-muted">
          {result.disclaimer} Checked {new Date(result.generatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} · Solana mainnet.
        </p>
      </div>
    </div>
  );
}

export function TokenCheckSheet({ result, onClose }: { result: TokenCheckResponse; onClose: () => void }) {
  return (
    <Overlay label="Token Check details" onClose={onClose}>
      <TokenCheckReport result={result} compact />
      <a href={`/token-check?address=${encodeURIComponent(result.address)}`} className="mt-4 block text-center text-sm font-medium text-accent">
        Open full Token Check page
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
      <div className="flex items-center gap-2">
        <ShieldAlert className="size-6 text-danger" aria-hidden />
        <h2 className="text-xl font-semibold text-danger">High risk: {symbol}</h2>
      </div>
      <p className="mt-1 text-sm text-pretty text-muted">Token Check found serious warning signs. Read them before you swap.</p>
      <div className="mt-3 rounded-card border border-danger/40 bg-danger/10 p-3">
        <ReasonList reasons={result.verdict.reasons.filter((r) => r.severity === "danger" || r.severity === "warn")} detailed />
      </div>
      <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm text-pretty">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#ff6b4a]" />
        I understand I could lose everything I swap into {symbol}.
      </label>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} className="h-12 rounded-control border border-line text-base font-semibold">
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
