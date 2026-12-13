// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Standalone Token Check page (/token-check): paste any Solana token mint and get a plain-English
 * verdict from CoinGecko on-chain data. No wallet needed. Long Tail hackathon feature, built from Dec 1 2026.
 */
import { useState, type FormEvent } from "react";
import { Activity, AlertTriangle, ArrowLeft, ClipboardPaste, Droplets, Eye, Gift, Hourglass, KeyRound, Search, ShieldCheck, Users } from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import { CoinGeckoAttribution, TokenCheckReport, useTokenCheck } from "@/components/vela/token-check-ui";

const LOGO_SRC = "/icons/icon-512.png";

/** Well-known mints for one-tap examples. */
const EXAMPLES = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
];

/** The same five dimensions the Trap Map plots, in Trap Map order. */
const CHECKS = [
  { icon: Droplets, title: "Liquidity", art: "/token-check-art/check-liquidity.svg", body: "Where the depth sits, and a rough estimate of what a $50–$5,000 holding might get back before fees." },
  { icon: Users, title: "Holders", art: "/token-check-art/check-holders.svg", body: "How much of the supply the 10 biggest wallets own." },
  { icon: KeyRound, title: "Controls", art: "/token-check-art/check-controls.svg", body: "Mint and freeze authority, CoinGecko's reported honeypot field (missing stays unknown), and the mint account itself — including Token-2022 extensions." },
  { icon: Hourglass, title: "Age", art: "/token-check-art/check-age.svg", body: "How new the oldest pool retained after the reserve filter is." },
  { icon: Activity, title: "Trading", art: "/token-check-art/check-trading.svg", body: "Recent buys, sells and 24h activity — including whether more people are selling than buying." },
];

function Logo({ className }: { className?: string }) {
  return (
    <span className={`relative block shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35 ${className ?? ""}`}>
      <img src={LOGO_SRC} alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
    </span>
  );
}

/** Big engraved medallion for a landing check; the line icon is only a load-failure fallback. */
function CheckArt({ src, icon: Icon }: { src: string; icon: typeof Droplets }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="relative block size-28 shrink-0 overflow-hidden rounded-2xl border border-accent/35 bg-black shadow-[0_10px_30px_rgb(0_0_0/0.55),inset_0_0_0_1px_rgb(224_184_106/0.12)] min-[400px]:size-32 sm:size-36" aria-hidden="true">
      {failed ? (
        <span className="grid size-full place-items-center"><Icon className="size-10 text-accent" /></span>
      ) : (
        <img src={src} alt="" width={640} height={640} loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />
      )}
      <span className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-[#f6dea2]/15" />
    </span>
  );
}

/**
 * Engraved preview of the Trap Map: the five checks on a pentagon dial, logo at the hub.
 * Decoration only (the checks are spelled out in the ledger below), so it is hidden from AT.
 */
function TrapDial() {
  const c = 180;
  const polar = (i: number, r: number) => {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    return { x: c + Math.cos(a) * r, y: c + Math.sin(a) * r };
  };
  const ring = (r: number) => CHECKS.map((_, i) => polar(i, r)).map((p) => `${p.x},${p.y}`).join(" ");
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[300px] sm:max-w-[360px] lg:max-w-[400px]" aria-hidden="true">
      <svg viewBox="0 0 360 360" className="size-full">
        <defs>
          <radialGradient id="tc-dial-glow">
            <stop offset="0%" stopColor="#e0b86a" stopOpacity=".18" />
            <stop offset="100%" stopColor="#e0b86a" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={c} cy={c} r="172" fill="url(#tc-dial-glow)" />
        <circle cx={c} cy={c} r="158" fill="none" stroke="#e0b86a" strokeOpacity=".14" />
        <circle cx={c} cy={c} r="150" fill="none" stroke="#e0b86a" strokeOpacity=".28" strokeDasharray="1 7" strokeLinecap="round" />
        {[108, 82, 56].map((r) => (
          <polygon key={r} points={ring(r)} fill="none" stroke="#e0b86a" strokeOpacity={r === 108 ? 0.45 : 0.16} strokeLinejoin="round" />
        ))}
        {CHECKS.map((_, i) => {
          const p = polar(i, 108);
          return <line key={i} x1={c} y1={c} x2={p.x} y2={p.y} stroke="#e0b86a" strokeOpacity=".18" />;
        })}
        {CHECKS.map((check, i) => {
          const p = polar(i, 108);
          const l = [{x:180,y:44},{x:304,y:126},{x:246,y:294},{x:114,y:294},{x:56,y:126}][i];
          return (
            <g key={check.title}>
              <circle cx={p.x} cy={p.y} r="6.5" fill="#100d09" stroke="#e0b86a" strokeWidth="1.8" />
              <circle cx={p.x} cy={p.y} r="2.2" fill="#e0b86a" />
              <text
                x={l.x}
                y={l.y}
                textAnchor="middle"
                fill="#d8c9a8"
                fontSize="11.5"
                fontWeight="800"
                letterSpacing="1.5"
                style={{ fontFamily: "var(--font-mono)", textTransform: "uppercase" }}
              >
                {check.title.toUpperCase()}
              </text>
            </g>
          );
        })}
      </svg>
      <span className="absolute top-1/2 left-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-accent/40 bg-black/60 p-2 shadow-[0_0_36px_rgba(224,184,106,.18)]">
        <Logo className="size-14 sm:size-16" />
      </span>
    </div>
  );
}

type SearchProps = {
  slim?: boolean;
  input: string;
  loading: boolean;
  onInput: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onPaste: () => void;
};

/** One scanner bar, two sizes: the landing hero, and the slim bar that stays above a report. */
function ScannerBar({ slim = false, input, loading, onInput, onSubmit, onPaste }: SearchProps) {
  return (
    <form onSubmit={onSubmit} className={`tc-search-shell flex gap-1.5 p-1.5 text-left ${slim ? "items-stretch" : "flex-col sm:flex-row sm:items-stretch"}`}>
      <label htmlFor="tc-address" className="sr-only">
        Solana token mint address
      </label>
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-accent/80" aria-hidden />
        <input
          id="tc-address"
          value={input}
          onChange={(event) => onInput(event.target.value)}
          placeholder="Paste mint address"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className={`w-full min-w-0 rounded-2xl border border-transparent bg-black/40 pl-12 font-mono text-[15px] placeholder:font-sans placeholder:text-muted/80 focus:border-accent/60 focus:outline-none ${
            slim ? "h-12 pr-12" : "h-14 pr-24"
          }`}
        />
        <button
          type="button"
          onClick={onPaste}
          aria-label="Paste address from clipboard"
          className="absolute top-1/2 right-2 flex h-9 -translate-y-1/2 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-muted hover:bg-white/5 hover:text-fg"
        >
          <ClipboardPaste className="size-3.5" aria-hidden />
          {slim ? null : "Paste"}
        </button>
      </div>
      <button
        type="submit"
        disabled={loading}
        className={`xray-cta flex shrink-0 items-center justify-center gap-2 rounded-2xl font-bold text-on-accent disabled:opacity-50 ${
          slim ? "h-12 px-4 text-sm sm:px-6" : "h-14 px-7 text-base"
        }`}
      >
        <ShieldCheck className={slim ? "size-4" : "size-5"} aria-hidden />
        {loading ? "Checking…" : slim ? "Check" : "Check token"}
      </button>
    </form>
  );
}

export function TokenCheckView({ initialAddress }: { initialAddress?: string }) {
  const [input, setInput] = useState(initialAddress ?? "");
  const [mint, setMint] = useState<string | null>(initialAddress && isSolanaAddress(initialAddress) ? initialAddress : null);
  const [inputError, setInputError] = useState<string | null>(null);
  const state = useTokenCheck(mint);
  // Once a check starts the hero gives way to a slim scanner bar, so the report sits near the top.
  const active = state.kind !== "idle";

  function check(raw: string) {
    const value = raw.trim();
    if (!isSolanaAddress(value)) {
      setInputError("That isn't a valid Solana token address. Paste the token's mint address (32–44 characters).");
      return;
    }
    setInputError(null);
    setInput(value);
    setMint(value);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?address=${encodeURIComponent(value)}`);
    // The hero is about to collapse; land at the top instead of wherever the old scroll offset ends up.
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    check(input);
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setInput(text.trim());
    } catch {
      /* clipboard blocked; user can paste manually */
    }
  };

  const scanner = (slim: boolean) => (
    <ScannerBar slim={slim} input={input} loading={state.kind === "loading"} onInput={setInput} onSubmit={onSubmit} onPaste={() => void paste()} />
  );

  return (
    <div className="app-frame tc-type min-h-dvh overflow-x-hidden text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__grain" />
      </div>
      <header className="safe-header sticky top-0 z-30 border-b border-white/[0.06] bg-[#070605]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <a href="/token-check" className="flex min-w-0 items-center gap-2.5" aria-label="SolPortal Token Check">
            <Logo className="size-9" />
            <span className="text-[17px] font-bold tracking-tight">SolPortal</span>
            <span className="hidden h-4 w-px bg-white/15 min-[380px]:block" aria-hidden />
            <span className="hidden text-[15px] text-muted min-[380px]:block">Token Check</span>
          </a>
          <a
            href="/"
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 text-sm font-semibold transition hover:border-accent/50 hover:text-accent"
          >
            <ArrowLeft className="size-4" aria-hidden />
            Wallet
          </a>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6">
        {active ? (
          <section className="pt-5 sm:pt-7" aria-label="Token Check scanner">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
              <div className="min-w-0">
                <p className="tc-eyebrow">Check before you swap</p>
                <h1 className="mt-1 text-xl font-bold tracking-tight sm:text-2xl">{state.kind === "done" ? "Check another token" : "Token Check"}</h1>
              </div>
              <CoinGeckoAttribution className="hidden pb-0.5 sm:block" />
            </div>
            {scanner(true)}
            {inputError ? (
              <p role="alert" className="mt-3 text-sm text-danger">
                {inputError}
              </p>
            ) : null}
          </section>
        ) : (
          <section className="mt-5 grid items-stretch gap-5 sm:mt-10 sm:gap-6 lg:grid-cols-[1.12fr_0.88fr]" aria-label="Token Check scanner">
              <div className="tc-instrument min-w-0 overflow-hidden px-5 py-8 sm:px-10 sm:py-12">
                <p className="tc-eyebrow flex items-center gap-2">
                  <ShieldCheck className="size-3.5" aria-hidden />
                  Check before you swap
                </p>
                <h1 className="mt-4 text-[40px] leading-[1.02] font-bold tracking-[-0.035em] text-balance sm:text-6xl">
                  What could <span className="xray-gold-text">trap you?</span>
                </h1>
                <p className="mt-4 max-w-xl text-base leading-relaxed text-pretty text-muted sm:text-lg">
                  Paste a token's mint address. See its Trap Map, estimate what you might get out, and read the plain-English verdict in seconds. No wallet needed.
                </p>

                <div className="mt-7">{scanner(false)}</div>
                {inputError ? (
                  <p role="alert" className="mt-3 text-sm text-danger">
                    {inputError}
                  </p>
                ) : null}

                <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted">Try:</span>
                  {EXAMPLES.map((e) => (
                    <button key={e.mint} type="button" onClick={() => check(e.mint)} className="tc-chip px-3.5 py-1.5 text-xs font-bold tracking-wide">
                      {e.symbol}
                    </button>
                  ))}
                </div>

                <div className="tc-rule mt-7" aria-hidden="true" />
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
                  <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted">
                    <li className="flex items-center gap-1.5">
                      <Eye className="size-4 text-accent" aria-hidden /> Read-only
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Gift className="size-4 text-accent" aria-hidden /> Free
                    </li>
                    <li className="flex items-center gap-1.5">
                      <ShieldCheck className="size-4 text-accent" aria-hidden /> Solana mainnet
                    </li>
                  </ul>
                  <CoinGeckoAttribution className="text-xs" />
                </div>
              </div>
              <div className="tc-panel flex min-w-0 flex-col justify-center px-5 py-7 sm:px-8 sm:py-9">
                <p className="tc-eyebrow text-center">The Trap Map</p>
                <div className="mt-3"><TrapDial /></div>
                <p className="mx-auto mt-2 max-w-xs text-center text-[13px] leading-relaxed text-pretty text-muted">Five checks on one dial. No made-up safety score.</p>
              </div>
          </section>
        )}

        {state.kind === "loading" ? (
          <div className="tc-instrument mt-6 px-5 py-10 text-center sm:py-14" aria-busy="true" role="status">
            <div className="relative mx-auto size-28" aria-hidden="true">
              <span className="absolute inset-0 rounded-full border border-accent/25" />
              <span className="absolute inset-3 rounded-full border border-dashed border-accent/30" />
              <span className="xray-radar-sweep absolute inset-0 rounded-full opacity-60" />
              <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
                <Logo className="size-12" />
              </span>
            </div>
            <p className="tc-eyebrow mt-6">Scanning</p>
            <p className="mx-auto mt-2 max-w-sm text-sm text-pretty text-muted">Reading pools, holders and recent trades from CoinGecko…</p>
            <CoinGeckoAttribution className="mt-3 text-center" />
          </div>
        ) : null}

        {state.kind === "error" ? (
          <div role="alert" className="tc-panel mt-6 flex items-start gap-4 p-5 sm:p-6">
            <span className="tc-seal grid size-11 shrink-0 place-items-center" style={{ "--tc-tone": "#ff6b4a" } as React.CSSProperties} aria-hidden="true">
              <AlertTriangle className="size-5 text-danger" />
            </span>
            <div className="min-w-0">
              <p className="font-bold">Token Check couldn't finish</p>
              <p className="mt-1 text-sm text-pretty text-muted">{state.message}</p>
              {state.retryable ? (
                <button type="button" onClick={state.retry} className="tc-chip mt-3 px-4 py-2 text-xs font-bold tracking-wide">
                  Try again
                </button>
              ) : null}
              <CoinGeckoAttribution className="mt-3" />
            </div>
          </div>
        ) : null}

        {state.kind === "done" ? (
          <section className="mt-6" aria-label="Token Check result">
            <TokenCheckReport result={state.result} />
            <div className="tc-panel mt-5 flex flex-col sm:mt-6 gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div className="flex min-w-0 items-center gap-4">
                <span className="hidden shrink-0 min-[420px]:block">
                  <Logo className="size-12" />
                </span>
                <div className="min-w-0">
                  <p className="tc-eyebrow">SolPortal wallet</p>
                  <p className="mt-1 font-bold text-pretty">The same check, built into the swap.</p>
                  <p className="mt-0.5 text-sm text-pretty text-muted">Token Check runs before you swap, with wallet cleanup built in.</p>
                </div>
              </div>
              <a href="/" className="xray-cta flex h-12 shrink-0 items-center justify-center rounded-2xl px-6 text-sm font-bold text-on-accent">
                Open SolPortal
              </a>
            </div>
          </section>
        ) : null}

        {state.kind !== "done" ? (
          <section className="mt-12 sm:mt-16" aria-labelledby="tc-what">
            <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
              <div>
                <p className="tc-eyebrow">What we check</p>
                <h2 id="tc-what" className="mt-2 text-3xl font-bold tracking-tight text-balance sm:text-4xl">
                  Five checks. <span className="xray-gold-text">One Trap Map.</span>
                </h2>
              </div>
              <p className="max-w-xs text-sm leading-relaxed text-pretty text-muted">No made-up safety score. Each check shows its evidence — and says so when the data is missing.</p>
            </div>

            <ol className="mt-8 grid gap-5 sm:grid-cols-2 sm:gap-6">
              {CHECKS.map(({ icon, title, art, body }, i) => (
                <li key={title} className={`tc-panel p-4 sm:p-5 ${i === CHECKS.length - 1 ? "sm:col-span-2" : ""}`}>
                  <div className="flex items-center gap-4 sm:gap-5">
                    <CheckArt src={art} icon={icon} />
                    <div className="min-w-0">
                      <p className="font-mono text-[26px] leading-none font-bold tracking-[0.08em] text-accent" aria-hidden="true">
                        {String(i + 1).padStart(2, "0")}
                      </p>
                      <h3 className="mt-2 text-[22px] leading-tight font-bold tracking-tight">{title}</h3>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-pretty text-muted sm:text-sm">{body}</p>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <CoinGeckoAttribution className="mt-5" />
          </section>
        ) : null}
      </main>
    </div>
  );
}
