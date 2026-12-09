// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ClipboardPaste, Download, Flame, ImageDown, Link2, Check, RotateCcw, Sparkles } from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import type { XrayReport } from "@/lib/vela/xray";
import { WRAPPED_URL, buildWrapped, fmtDust, wrappedShareText, type Wrapped } from "@/lib/vela/wrapped";
import { GRADE_COLOR } from "@/components/vela/xray-shared";
import { renderWrappedCard } from "@/components/vela/wrapped-card";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; wrapped: Wrapped };

const LOGO_SRC = "/icons/icon-512.png";

function shareUrl(address: string): string {
  return `${WRAPPED_URL}?address=${encodeURIComponent(address)}`;
}

export function WrappedView({ initialAddress }: { initialAddress?: string }) {
  const [input, setInput] = useState(initialAddress ?? "");
  const [state, setState] = useState<State>({ kind: "idle" });
  const resultsRef = useRef<HTMLDivElement>(null);

  const run = useCallback(async (raw: string) => {
    const address = raw.trim();
    if (!isSolanaAddress(address)) {
      setState({ kind: "error", message: "That isn't a valid Solana address. Paste a public wallet address." });
      return;
    }
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/xray?address=${encodeURIComponent(address)}`);
      const body = (await res.json().catch(() => null)) as (XrayReport & { error?: string; code?: string }) | null;
      if (!res.ok || !body || body.error) {
        const busy = res.status === 429 || body?.code === "busy" || body?.code === "rate_limited";
        setState({ kind: "error", message: busy ? "Lots of people are unwrapping right now. Try again in a few seconds." : (body?.error ?? "Couldn't read that wallet. Try again in a moment.") });
        return;
      }
      if (body.kind === "inactive") {
        setState({ kind: "error", message: "This address has no activity yet, so there's nothing to wrap." });
        return;
      }
      setState({ kind: "done", wrapped: buildWrapped(body) });
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?address=${encodeURIComponent(address)}`);
    } catch {
      setState({ kind: "error", message: "Couldn't reach the scanner. Check your connection and try again." });
    }
  }, []);

  useEffect(() => {
    if (initialAddress && isSolanaAddress(initialAddress)) void run(initialAddress);
  }, [initialAddress, run]);

  useEffect(() => {
    if (state.kind === "loading" || state.kind === "done") resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [state.kind]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void run(input);
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setInput(text.trim());
    } catch {
      /* clipboard blocked */
    }
  };

  const reset = () => {
    setState({ kind: "idle" });
    setInput("");
    window.history.replaceState(window.history.state, "", window.location.pathname);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const loading = state.kind === "loading";

  return (
    <div className="app-frame min-h-dvh overflow-x-hidden text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__grain" />
      </div>

      <header className="safe-header sticky top-0 z-30 border-b border-white/[0.08] bg-[#070605]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between gap-3 px-5">
          <a href="/wrapped" className="flex min-w-0 items-center gap-2.5" aria-label="SolPortal Wallet Wrapped">
            <span className="relative block size-9 shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/40">
              <img src={LOGO_SRC} alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
            </span>
            <span className="text-[17px] font-bold tracking-tight text-white">SolPortal</span>
            <span className="hidden text-[15px] font-semibold text-accent min-[380px]:block">Wrapped</span>
          </a>
          <a
            href="/"
            className="flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3.5 text-sm font-semibold text-white transition hover:border-accent/60 hover:text-accent"
          >
            <ArrowLeft className="size-4" aria-hidden />
            Wallet
          </a>
        </div>
      </header>

      <main className="relative z-10">
        <section className="mx-auto w-full max-w-2xl px-5 pt-12 text-center sm:pt-20">
          <span className="inline-flex items-center gap-2 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-sm font-semibold text-accent">
            <Sparkles className="size-4" aria-hidden />
            Wallet Wrapped {new Date().getUTCFullYear()}
          </span>
          <h1 className="mt-5 text-[40px] leading-[1.05] font-bold tracking-[-0.03em] text-balance text-white sm:text-6xl">
            Your year on <span className="xray-gold-text">Solana</span>
          </h1>
          <p className="mx-auto mt-4 max-w-md text-lg leading-relaxed font-medium text-white/85 text-pretty">
            Paste any wallet. See your busiest month, top token, spam you were sent, SOL stuck in dust, and your wallet grade. Read-only. Free.
          </p>

          <form onSubmit={onSubmit} className="xray-glass mx-auto mt-8 rounded-[1.375rem] p-2 text-left sm:flex sm:items-center sm:gap-2">
            <label htmlFor="wrapped-address" className="sr-only">
              Solana wallet address
            </label>
            <div className="relative flex-1">
              <input
                id="wrapped-address"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Paste a Solana address"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="h-14 w-full rounded-2xl border border-transparent bg-black/50 pr-24 pl-4 font-mono text-[15px] text-white placeholder:font-sans placeholder:text-white/60 focus:border-accent/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void paste()}
                className="absolute top-1/2 right-2 flex h-9 -translate-y-1/2 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-white/80 hover:bg-white/5 hover:text-white"
              >
                <ClipboardPaste className="size-3.5" aria-hidden />
                Paste
              </button>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="xray-cta mt-2 flex h-14 w-full items-center justify-center gap-2 rounded-2xl px-7 text-base font-bold text-on-accent transition hover:brightness-105 disabled:opacity-50 sm:mt-0 sm:w-auto"
            >
              <Sparkles className="size-5" aria-hidden />
              {loading ? "Unwrapping…" : "Unwrap my year"}
            </button>
          </form>
          {state.kind === "error" ? (
            <p role="alert" className="mx-auto mt-4 max-w-md rounded-2xl border border-[#ff6b4a]/50 bg-[#ff6b4a]/10 px-4 py-3 text-sm font-semibold text-white">
              {state.message}
            </p>
          ) : null}
          <p className="mt-5 text-sm font-medium text-white/70">No wallet connect. No signing. Nothing leaves your wallet.</p>
        </section>

        <div ref={resultsRef} className="scroll-mt-20" />
        {loading ? (
          <section className="mx-auto mt-12 w-full max-w-md px-5 text-center" aria-live="polite">
            <div className="xray-glass rounded-card p-8">
              <Sparkles className="mx-auto size-8 animate-pulse text-accent" aria-hidden />
              <p className="mt-3 text-lg font-bold text-white">Reading your year on-chain…</p>
              <p className="mt-1 text-sm font-medium text-white/75">This takes a few seconds.</p>
            </div>
          </section>
        ) : null}
        {state.kind === "done" ? <WrappedReport wrapped={state.wrapped} onReset={reset} /> : null}
      </main>

      <footer className="relative z-10 mt-20 border-t border-white/[0.08] px-5 py-10 text-center text-sm font-medium text-white/70">
        <p>Read-only. A guide, not a security guarantee. Not financial advice.</p>
        <nav className="mt-3 flex flex-wrap justify-center gap-x-6 gap-y-2" aria-label="Footer">
          <a href="/" className="hover:text-accent">Wallet home</a>
          <a href="/xray" className="hover:text-accent">Wallet X-ray</a>
          <a href="/burn" className="hover:text-accent">Incinerator</a>
          <a href="/privacy.html" className="hover:text-accent">Privacy</a>
          <a href="/terms.html" className="hover:text-accent">Terms</a>
        </nav>
      </footer>
    </div>
  );
}

function WrappedReport({ wrapped, onReset }: { wrapped: Wrapped; onReset: () => void }) {
  const [cardUrl, setCardUrl] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [copied, setCopied] = useState(false);
  const gradeColor = wrapped.grade ? (GRADE_COLOR[wrapped.grade] ?? "#e0b86a") : "#e0b86a";
  const link = shareUrl(wrapped.address);
  const text = wrappedShareText(wrapped);

  useEffect(
    () => () => {
      if (cardUrl) URL.revokeObjectURL(cardUrl);
    },
    [cardUrl],
  );

  const postOnX = () => {
    const intent = new URL("https://x.com/intent/post");
    intent.searchParams.set("text", text);
    intent.searchParams.set("url", link);
    window.open(intent.toString(), "_blank", "noopener,noreferrer");
  };

  const share = async () => {
    const nav = navigator as Navigator;
    if (window.matchMedia?.("(pointer: coarse)").matches && typeof nav.share === "function") {
      try {
        await nav.share({ title: `Solana Wallet Wrapped ${wrapped.year}`, text, url: link });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link", link);
    }
  };

  const saveCard = async () => {
    setDrawing(true);
    try {
      setCardUrl(URL.createObjectURL(await renderWrappedCard(wrapped)));
    } finally {
      setDrawing(false);
    }
  };

  return (
    <section className="xray-fade-up mx-auto mt-12 w-full max-w-3xl px-5" aria-label={`Wallet Wrapped ${wrapped.year}`}>
      <div className="xray-glass relative overflow-hidden rounded-card border border-accent/40 p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-bold tracking-[0.18em] text-accent uppercase">Solana Wallet Wrapped</p>
            <p className="xray-gold-text mt-1 text-7xl leading-none font-extrabold tracking-tight sm:text-8xl">{wrapped.year}</p>
          </div>
          {wrapped.grade ? (
            <div className="flex flex-col items-center">
              <div
                className="flex size-24 items-center justify-center rounded-full border-[6px] text-4xl font-extrabold sm:size-28 sm:text-5xl"
                style={{ borderColor: gradeColor, color: gradeColor, background: `${gradeColor}22` }}
              >
                {wrapped.grade}
              </div>
              <p className="mt-2 text-xs font-bold tracking-wider text-white uppercase">Wallet grade</p>
            </div>
          ) : null}
        </div>
        <p className="mt-5 text-2xl font-bold text-white text-balance sm:text-3xl">{wrapped.headline}</p>
        {wrapped.gradeTitle ? <p className="mt-1 text-base font-semibold text-white/80">Grade title: {wrapped.gradeTitle}</p> : null}

        <dl className="mt-6 grid grid-cols-2 gap-3">
          {wrapped.tiles.map((tile) => (
            <div
              key={tile.key}
              className={`rounded-2xl border p-4 ${tile.key === "dust" || tile.key === "spam" ? "border-accent/60 bg-accent/[0.08]" : "border-white/15 bg-white/[0.05]"}`}
            >
              <dt className="text-xs font-bold tracking-wide text-accent uppercase">{tile.label}</dt>
              <dd className="mt-1 text-xl leading-tight font-extrabold break-words text-white sm:text-3xl">{tile.value}</dd>
              <dd className="mt-0.5 text-sm font-semibold text-white/75">{tile.sub}</dd>
            </div>
          ))}
        </dl>
        {wrapped.partial ? <p className="mt-4 text-sm font-semibold text-white/80">Part of the scan timed out, so some numbers may be low.</p> : null}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={postOnX}
          className="flex h-13 items-center justify-center gap-2 rounded-control border border-white/20 bg-black px-4 py-3 text-base font-bold text-white transition hover:border-accent/60"
        >
          Post on X
        </button>
        <button
          type="button"
          onClick={() => void share()}
          className="flex h-13 items-center justify-center gap-2 rounded-control border border-white/20 bg-white/[0.06] px-4 py-3 text-base font-bold text-white transition hover:border-accent/60"
        >
          {copied ? <Check className="size-5 text-[#14f195]" aria-hidden /> : <Link2 className="size-5" aria-hidden />}
          {copied ? "Link copied" : "Share link"}
        </button>
      </div>

      {wrapped.dustSol > 0 ? (
        <a href="/burn" className="xray-cta mt-3 flex h-13 items-center justify-center gap-2 rounded-control px-4 py-3 text-base font-bold text-on-accent">
          <Flame className="size-5" aria-hidden />
          Get your {fmtDust(wrapped.dustSol)} back
        </a>
      ) : null}

      <div className="mt-4 flex items-center justify-center gap-5 text-sm font-semibold text-white/80">
        <button type="button" onClick={() => void saveCard()} disabled={drawing} className="flex items-center gap-1.5 hover:text-accent disabled:opacity-50">
          <ImageDown className="size-4" aria-hidden />
          {drawing ? "Drawing…" : "Save card image"}
        </button>
        <span className="h-4 w-px bg-white/20" aria-hidden />
        <a href={`/xray?address=${encodeURIComponent(wrapped.address)}`} className="hover:text-accent">
          Full X-ray
        </a>
        <span className="h-4 w-px bg-white/20" aria-hidden />
        <button type="button" onClick={onReset} className="flex items-center gap-1.5 hover:text-accent">
          <RotateCcw className="size-4" aria-hidden />
          Another
        </button>
      </div>

      {cardUrl ? (
        <div className="xray-glass xray-fade-up mx-auto mt-4 max-w-sm rounded-card p-3">
          <img src={cardUrl} alt={`Wallet Wrapped ${wrapped.year} card`} className="w-full rounded-xl" />
          <a
            href={cardUrl}
            download={`solportal-wrapped-${wrapped.year}.png`}
            className="mt-3 flex h-11 items-center justify-center gap-2 rounded-xl border border-white/15 text-sm font-bold text-white hover:border-accent/60"
          >
            <Download className="size-4" aria-hidden />
            Download PNG
          </a>
        </div>
      ) : null}
    </section>
  );
}
