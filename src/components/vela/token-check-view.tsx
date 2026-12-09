// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Standalone Token Check page (/token-check): paste any Solana token mint and get a plain-English
 * verdict from CoinGecko on-chain data. No wallet needed. Long Tail hackathon feature, built from Dec 1 2026.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ClipboardPaste, Droplets, Eye, Gift, Hourglass, KeyRound, Search, ShieldCheck, Users } from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import { CoinGeckoAttribution, TokenCheckReport, useTokenCheck } from "@/components/vela/token-check-ui";

const LOGO_SRC = "/icons/icon-512.png";

/** Well-known mints for one-tap examples. */
const EXAMPLES = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
];

const CHECKS = [
  { icon: Droplets, title: "Liquidity", body: "How much money sits in its pools, and how far a $500 buy would move the price." },
  { icon: KeyRound, title: "Mint & freeze", body: "Whether someone can still create more tokens or freeze your balance." },
  { icon: Users, title: "Holders", body: "How much of the supply the 10 biggest wallets own." },
  { icon: Hourglass, title: "Age & selling", body: "How new the pool is, and whether more people are selling than buying." },
];

function Logo({ className }: { className?: string }) {
  return (
    <span className={`relative block shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35 ${className ?? ""}`}>
      <img src={LOGO_SRC} alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
    </span>
  );
}

export function TokenCheckView({ initialAddress }: { initialAddress?: string }) {
  const [input, setInput] = useState(initialAddress ?? "");
  const [mint, setMint] = useState<string | null>(initialAddress && isSolanaAddress(initialAddress) ? initialAddress : null);
  const [inputError, setInputError] = useState<string | null>(null);
  const state = useTokenCheck(mint);
  const resultsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.kind === "done" || state.kind === "loading") resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [state.kind]);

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

  return (
    <div className="app-frame min-h-dvh overflow-x-hidden text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__grain" />
      </div>
      <header className="safe-header sticky top-0 z-30 border-b border-white/[0.06] bg-[#070605]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between gap-3 px-5">
          <a href="/token-check" className="flex min-w-0 items-center gap-2.5" aria-label="SolPortal Token Check">
            <Logo className="size-9" />
            <span className="text-[17px] font-semibold tracking-tight">SolPortal</span>
            <span className="hidden h-4 w-px bg-white/15 min-[380px]:block" aria-hidden />
            <span className="hidden text-[15px] text-muted min-[380px]:block">Token Check</span>
          </a>
          <a
            href="/"
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 text-sm font-medium transition hover:border-accent/50 hover:text-accent"
          >
            <ArrowLeft className="size-4" aria-hidden />
            Wallet
          </a>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-xl px-5 pb-16">
        <section className="pt-10 text-center sm:pt-16">
          <span className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-accent/[0.07] px-3 py-1 text-xs font-medium text-accent">
            <ShieldCheck className="size-3.5" aria-hidden />
            Check before you swap
          </span>
          <h1 className="mt-5 text-[34px] leading-[1.08] font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
            Is this Solana token <span className="xray-gold-text">safe to buy?</span>
          </h1>
          <p className="mx-auto mt-3 max-w-md text-base text-pretty text-muted">
            Paste a token's mint address. Get a plain-English verdict on liquidity, holders, age and selling, in seconds. No wallet needed.
          </p>

          <form onSubmit={onSubmit} className="xray-glass mt-7 rounded-[1.375rem] p-2 text-left">
            <label htmlFor="tc-address" className="sr-only">
              Solana token mint address
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-accent/80" aria-hidden />
              <input
                id="tc-address"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Paste a token mint address"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="h-14 w-full rounded-2xl border border-transparent bg-black/40 pr-24 pl-12 font-mono text-[15px] placeholder:font-sans placeholder:text-muted/80 focus:border-accent/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void paste()}
                className="absolute top-1/2 right-2 flex h-9 -translate-y-1/2 items-center gap-1 rounded-xl px-2.5 text-xs font-medium text-muted hover:bg-white/5 hover:text-fg"
              >
                <ClipboardPaste className="size-3.5" aria-hidden />
                Paste
              </button>
            </div>
            <button
              type="submit"
              disabled={state.kind === "loading"}
              className="xray-cta mt-2 flex h-14 w-full items-center justify-center gap-2 rounded-2xl text-base font-semibold text-on-accent disabled:opacity-50"
            >
              <ShieldCheck className="size-5" aria-hidden />
              {state.kind === "loading" ? "Checking…" : "Check token"}
            </button>
          </form>
          {inputError ? (
            <p role="alert" className="mt-3 text-sm text-danger">
              {inputError}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-sm">
            <span className="text-muted">Try:</span>
            {EXAMPLES.map((e) => (
              <button key={e.mint} type="button" onClick={() => check(e.mint)} className="rounded-full border border-line px-3 py-1 text-xs font-medium hover:border-accent hover:text-accent">
                {e.symbol}
              </button>
            ))}
          </div>
          <ul className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-muted">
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
          <CoinGeckoAttribution className="mt-3 text-center text-xs" />
        </section>

        <div ref={resultsRef} className="scroll-mt-20" />
        {state.kind === "loading" ? (
          <div className="mt-8 rounded-card border border-line bg-surface/80 p-5 text-center text-sm text-muted" aria-busy="true">
            <ShieldCheck className="mx-auto size-6 animate-pulse text-accent" aria-hidden />
            <p className="mt-2">Reading pools, holders and recent trades from CoinGecko…</p>
            <CoinGeckoAttribution className="mt-2 text-center" />
          </div>
        ) : null}
        {state.kind === "error" ? (
          <div role="alert" className="mt-8 rounded-card border border-danger/50 bg-danger/10 p-4 text-sm text-danger">
            {state.message}
            {state.retryable ? (
              <button type="button" onClick={state.retry} className="ml-2 font-medium text-accent underline">
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
        {state.kind === "done" ? (
          <section className="mt-8 rounded-card border border-line bg-surface/85 p-4 backdrop-blur sm:p-5" aria-label="Token Check result">
            <TokenCheckReport result={state.result} />
            <a href="/" className="mt-4 flex h-12 items-center justify-center rounded-control border border-accent/50 text-sm font-semibold text-accent">
              Swap safely in SolPortal
            </a>
          </section>
        ) : null}

        {state.kind !== "done" ? (
          <section className="mt-12" aria-labelledby="tc-what">
            <p className="text-center font-mono text-[11px] font-medium tracking-[0.2em] text-accent uppercase">What we check</p>
            <h2 id="tc-what" className="mt-2 text-center text-2xl font-semibold tracking-tight">
              Four things that catch most bad tokens
            </h2>
            <ul className="mt-6 grid gap-3 sm:grid-cols-2">
              {CHECKS.map(({ icon: Icon, title, body }) => (
                <li key={title} className="rounded-card border border-line bg-surface/70 p-4">
                  <Icon className="size-5 text-accent" aria-hidden />
                  <p className="mt-2 font-semibold">{title}</p>
                  <p className="mt-1 text-sm text-pretty text-muted">{body}</p>
                </li>
              ))}
            </ul>
            <CoinGeckoAttribution className="mt-4 text-center" />
          </section>
        ) : null}
      </main>
    </div>
  );
}
