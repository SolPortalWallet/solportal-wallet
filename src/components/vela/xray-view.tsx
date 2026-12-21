// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Archive,
  ArrowRight,
  BadgeAlert,
  CalendarCheck,
  Coins,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  Flame,
  Gift,
  ImageDown,
  KeyRound,
  Link2,
  PenOff,
  Radar,
  RotateCcw,
  ScanLine,
  Unplug,
  Wrench,
} from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import { XRAY_DISCLAIMER, XRAY_FEE_TX_LIMIT, XRAY_PARTIAL_COPY, displayScore, permanentDelegateCount, permanentDelegateFinding, truncateAddress, validPermanentDelegateRows, xraySafetyPartial, xraySafetyUnchecked, type XrayReport, type XrayScore } from "@/lib/vela/xray";
import { XRAY_SHARE_ORIGIN, shareQuery, shareScanDate, shareUrl, type XrayShareParams } from "@/lib/vela/xray-share";
import { SEVERITY_COLOR, checkSummaries, fmtSol, type Severity } from "@/components/vela/xray-shared";
import { renderShareCard } from "@/components/vela/xray-share-card";
import { isMobileBrowser, walletBrowseLinks } from "@/lib/vela/wallet-browse";
import { importFresh } from "@/lib/vela/chunk-reload";
import type { ConnectedWallet } from "@/lib/vela/external-wallets";
import {
  PERMANENT_DELEGATE_NOTE,
  READ_ONLY_HINT,
  REVOKE_LIMIT_NOTE,
  actionMode,
  claimActionFor,
  ownerActions,
  revokeActionFor,
  withdrawActionFor,
  type XrayAction,
} from "@/lib/vela/xray-action-rules";
import type { XrayStakeAccount, XrayUnstakeTicket } from "@/lib/vela/xray";
import { reviewStat, type StatKind } from "@/lib/vela/xray-stat-review";
import { useVisibility } from "@/lib/telegram/mode";
import { StatButton, XrayStatSheet } from "@/components/vela/xray-stat-sheet";
import {
  CHECK_RING_STROKE,
  MEDAL_CX,
  MEDAL_CY,
  MEDAL_H,
  MEDAL_W,
  arcPath,
  checkSegments,
  medalGradeColor,
  medalTarget,
  ringPoint,
  type MedalCheck,
} from "@/components/vela/xray-medal";
import { PracticeReturnBar, ToolWalletBack } from "@/components/vela/tool-wallet-back";
import { xrayScrollBehavior, xrayScrollTarget, xrayScrollTop } from "@/lib/vela/xray-scroll";
import { DragonVideo } from "@/components/vela/dragon-video";

// Wallet connect + transaction review load only when someone uses them; the scan page stays light.
// A failed chunk load renders nothing (the report stays usable, read-only) instead of breaking the page.
type OwnerActionsModule = typeof import("@/components/vela/xray-owner-actions");
const loadOwnerActions = (): Promise<OwnerActionsModule> =>
  importFresh(() => import("@/components/vela/xray-owner-actions")).catch(() => ({ XrayOwnerConnect: () => null, XrayActionSheet: () => null }) as unknown as OwnerActionsModule);
const XrayOwnerConnect = lazy(() => loadOwnerActions().then((m) => ({ default: m.XrayOwnerConnect })));
const XrayActionSheet = lazy(() => loadOwnerActions().then((m) => ({ default: m.XrayActionSheet })));

type ScanResult = XrayReport & { share?: XrayShareParams | null };
type GradedResult = ScanResult & { score: XrayScore };
/** Error codes from /api/xray (see xray-api.server.ts), plus "network" for a failed fetch. */
type ScanErrorCode = "invalid_address" | "not_a_wallet" | "rate_limited" | "busy" | "scan_failed" | "unavailable" | "network";
type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string; code: ScanErrorCode; address?: string }
  | { kind: "done"; report: ScanResult };

function isGraded(report: ScanResult): report is GradedResult {
  return report.kind === "wallet" && report.score !== null;
}

const LOGO_SRC = "/icons/icon-512.png";

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function walletAge(report: XrayReport): { value: string; sub: string } {
  const { oldestTxAt, oldestIsFirst, scannedTxs } = report.stats;
  if (!oldestTxAt) return { value: "—", sub: "No transactions yet" };
  const days = Math.max(0, Math.floor((Date.now() - oldestTxAt) / 86_400_000));
  const span = days >= 365 ? `${(days / 365).toFixed(1)} yrs` : `${days} day${days === 1 ? "" : "s"}`;
  return oldestIsFirst ? { value: span, sub: `First tx ${fmtDate(oldestTxAt)}` } : { value: `${span}+`, sub: `From last ${scannedTxs.toLocaleString()} txs` };
}

// ---------- brand pieces ----------

function Logo({ className }: { className?: string }) {
  return (
    <span className={`relative block shrink-0 overflow-hidden rounded-full bg-black ring-1 ring-accent/35 ${className ?? ""}`}>
      <img src={LOGO_SRC} alt="" width={512} height={512} className="size-full scale-[1.3] object-cover" />
    </span>
  );
}

function Header() {
  return (
    <>
    <header className="safe-header sticky top-0 z-30 border-b border-white/[0.07] bg-[#070605]/80 backdrop-blur-xl">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-5">
        <a href="/xray" className="flex min-w-0 items-center gap-2.5" aria-label="SolPortal Wallet X-ray">
          <Logo className="size-9" />
          <span className="truncate text-[18px] font-semibold tracking-tight text-fg">
            SolPortal <span className="xray-gold-text">X-ray</span>
          </span>
        </a>
        <ToolWalletBack wideLabel="Back to wallet" />
      </div>
    </header>
    <PracticeReturnBar />
    </>
  );
}

const FOOTER_LINKS = [
  { href: "/", label: "Wallet home" },
  { href: "/xray", label: "Wallet X-ray" },
  { href: "/privacy.html", label: "Privacy" },
  { href: "/terms.html", label: "Terms" },
];

function Footer() {
  return (
    <footer className="relative z-10 mt-16 border-t border-white/[0.07] bg-black/30 pb-[env(safe-area-inset-bottom)] sm:mt-24">
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-6 px-5 pt-12 pb-10 text-center sm:flex-row sm:items-start sm:justify-between sm:text-left">
        <div className="flex max-w-md flex-col items-center gap-3 sm:flex-row sm:items-start sm:gap-4">
          <Logo className="size-12" />
          <div>
            <p className="text-lg font-semibold tracking-tight">
              SolPortal <span className="xray-gold-text">X-ray</span>
            </p>
            <p className="mt-1 text-[15px] leading-relaxed text-balance text-fg/75">{XRAY_DISCLAIMER}</p>
          </div>
        </div>
        <nav className="grid w-full max-w-xs grid-cols-2 gap-2 sm:flex sm:w-auto sm:max-w-none sm:gap-x-7" aria-label="Footer">
          {FOOTER_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 text-[15px] font-medium text-fg/85 transition hover:border-accent/40 hover:text-accent sm:border-0 sm:bg-transparent sm:p-0"
            >
              {link.label}
            </a>
          ))}
        </nav>
      </div>
      <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-3 border-t border-white/[0.05] px-5 pt-6 pb-10 text-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/[0.06] px-3.5 py-1.5 text-sm font-medium text-accent">
          <span className="size-1.5 rounded-full bg-accent" aria-hidden />
          Wallet X-ray is in beta
        </span>
        <p className="text-sm text-muted">Data from Helius. The public address goes to SolPortal and Helius; never enter a recovery phrase.</p>
        <p className="text-sm text-muted">© {new Date().getFullYear()} SolPortal · Non-custodial Solana wallet</p>
      </div>
    </footer>
  );
}

/** Result dragon: same realistic video as the website, natural aspect so
 * wings and vault are not cropped. Loading keeps its still and sprites. */
function ResultDragon() {
  return <DragonVideo />;
}

// ---------- page ----------

export function XrayView({ initialAddress }: { initialAddress?: string }) {
  const [input, setInput] = useState(initialAddress ?? "");
  const [state, setState] = useState<State>({ kind: "idle" });
  const resultsRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const scan = useCallback(async (raw: string) => {
    const address = raw.trim();
    if (!isSolanaAddress(address)) {
      setState({ kind: "error", code: "invalid_address", message: "That isn't a valid Solana address. Paste a public wallet address (32–44 characters)." });
      return;
    }
    setState({ kind: "loading" });
    let res: Response;
    try {
      res = await fetch(`/api/xray?address=${encodeURIComponent(address)}`);
    } catch {
      setState({ kind: "error", code: "network", address, message: "Couldn't reach the scanner. Check your connection and try again." });
      return;
    }
    const body = (await res.json().catch(() => null)) as (ScanResult & { error?: string; code?: ScanErrorCode }) | null;
    if (!res.ok || !body || body.error) {
      const code: ScanErrorCode = body?.code ?? (res.status === 429 ? "busy" : "scan_failed");
      const message = code === "busy" ? "Busy, try again in a few seconds." : (body?.error ?? "Couldn't scan that wallet. Try again in a moment.");
      setState({ kind: "error", code, address, message });
      return;
    }
    setState({ kind: "done", report: body });
    // The address bar becomes the share link (signed summary when available), so copying it shares the card too.
    const query = body.share ? shareQuery(body.share) : shareQuery({ address });
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${query}`);
  }, []);

  useEffect(() => {
    if (initialAddress && isSolanaAddress(initialAddress)) void scan(initialAddress);
  }, [initialAddress, scan]);

  // The old same-frame scrollIntoView failed on iPhone (Joe's video, 2026-12-15):
  // the Explainer swaps for the shorter Scanning card in the same commit, and a
  // focused input/keyboard can cancel the scroll. Wait two frames for layout to
  // settle, then scroll the window to the measured anchor. A touch or wheel in
  // the meantime cancels it, so we never fight a finger already moving.
  useEffect(() => {
    const target = xrayScrollTarget(state);
    if (!target) return;
    let raf = 0;
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
    };
    window.addEventListener("touchstart", cancel, { passive: true, once: true });
    window.addEventListener("wheel", cancel, { passive: true, once: true });
    raf = window.requestAnimationFrame(() => {
      raf = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const anchor = target === "results" ? resultsRef.current : formRef.current;
        if (!anchor) return;
        window.scrollTo({
          top: xrayScrollTop(anchor.getBoundingClientRect().top, window.scrollY),
          behavior: xrayScrollBehavior(prefersReducedMotion()),
        });
      });
    });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("wheel", cancel);
    };
  }, [state]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // Valid submit drops the keyboard before the page scrolls to the scan;
    // an invalid address keeps focus and does not jump.
    if (isSolanaAddress(input.trim())) inputRef.current?.blur();
    void scan(input);
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setInput(text.trim());
    } catch {
      /* clipboard blocked; user can paste manually */
    }
  };

  const reset = () => {
    setState({ kind: "idle" });
    setInput("");
    window.history.replaceState(window.history.state, "", window.location.pathname);
    window.scrollTo({ top: 0, behavior: xrayScrollBehavior(prefersReducedMotion()) });
  };

  const focusInput = () => {
    window.scrollTo({ top: 0, behavior: xrayScrollBehavior(prefersReducedMotion()) });
    inputRef.current?.focus({ preventScroll: true });
  };

  const loading = state.kind === "loading";

  return (
    <div className="app-frame min-h-dvh overflow-x-clip text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__orb app-atmosphere__orb--teal" />
        <div className="app-atmosphere__grain" />
      </div>
      <Header />

      <main className="relative z-10">
        {/* Hero */}
        <section className="relative">
          <div className="xray-grid-bg pointer-events-none absolute inset-x-0 top-0 h-[560px]" aria-hidden />
          <div className="xray-hero-glow pointer-events-none absolute inset-x-0 top-0 h-[420px]" aria-hidden />
          <div className="relative mx-auto w-full max-w-2xl px-5 pt-5 text-center sm:pt-12">
            <DragonVideo variant="landing" />
            <p className="mt-4 text-[13px] font-semibold tracking-[0.2em] text-accent uppercase">Free wallet health check</p>
            <h1 className="mt-3 text-[44px] leading-[1.02] font-semibold tracking-[-0.035em] text-balance sm:text-6xl">
              <span className="xray-gold-text">X-ray</span> any Solana wallet
            </h1>
            <p className="mx-auto mt-4 max-w-md text-[17px] leading-relaxed text-fg/80 text-pretty sm:text-lg">
              Spot risky delegates, spam tokens and wasted rent in seconds. Read-only. No wallet connect.
            </p>

            <form ref={formRef} onSubmit={onSubmit} className="xray-glass xray-form-card mx-auto mt-8 rounded-[1.75rem] p-3 text-left sm:p-4">
              <label htmlFor="xray-address" className="block px-1.5 pt-0.5 pb-2.5 text-[15px] font-medium text-fg/85">
                Solana wallet address
              </label>
              <div className="sm:flex sm:items-center sm:gap-2">
                <div className="relative flex-1">
                  <ScanLine className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-accent" aria-hidden />
                  <input
                    ref={inputRef}
                    id="xray-address"
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    placeholder="Paste a Solana address"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className="h-[60px] w-full rounded-2xl border border-white/[0.1] bg-black/55 pr-[6.5rem] pl-12 font-mono text-base text-fg shadow-[inset_0_2px_8px_rgba(0,0,0,0.45)] placeholder:font-sans placeholder:text-fg/55 focus:border-accent/70 focus:ring-4 focus:ring-accent/15 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void paste()}
                    className="absolute top-1/2 right-2 flex h-11 -translate-y-1/2 items-center gap-1.5 rounded-xl border border-white/[0.1] bg-white/[0.06] px-3 text-[15px] font-medium text-fg hover:border-accent/40 hover:text-accent"
                  >
                    <ClipboardPaste className="size-4" aria-hidden />
                    Paste
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="xray-cta mt-3 flex h-[60px] w-full items-center justify-center gap-2 rounded-2xl px-7 text-[17px] font-semibold text-on-accent transition hover:brightness-105 active:scale-[0.99] disabled:opacity-50 sm:mt-0 sm:w-auto"
                >
                  <ScanLine className="size-5" aria-hidden />
                  {loading ? "Scanning…" : "Run X-ray"}
                  {loading ? null : <ArrowRight className="size-5" aria-hidden />}
                </button>
              </div>
            </form>
            {state.kind === "error" ? (
              <ScanError
                code={state.code}
                message={state.message}
                onRetry={state.address && RETRYABLE.has(state.code) ? () => void scan(state.address!) : undefined}
              />
            ) : null}

            <ul className="mx-auto mt-6 flex max-w-md flex-wrap items-center justify-center gap-2 sm:max-w-none" aria-label="How X-ray works">
              <TrustBadge icon={<Eye className="size-4" aria-hidden />} label="Read-only" />
              <TrustBadge icon={<Unplug className="size-4" aria-hidden />} label="No wallet connect" />
              <TrustBadge icon={<PenOff className="size-4" aria-hidden />} label="No signing" />
              <TrustBadge icon={<Gift className="size-4" aria-hidden />} label="Free" />
            </ul>
          </div>
        </section>

        <div ref={resultsRef} className="scroll-mt-20" />
        {state.kind === "loading" ? <ScanningState /> : null}
        {state.kind === "done" ? (
          isGraded(state.report) ? <Report report={state.report} onReset={reset} /> : <NoGradeReport report={state.report} onReset={reset} />
        ) : null}
        {state.kind === "idle" || state.kind === "error" ? <Explainer onStart={focusInput} /> : null}
      </main>

      <Footer />
    </div>
  );
}

function TrustBadge({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <li className="flex items-center gap-2 rounded-full border border-white/[0.09] bg-white/[0.04] py-2 pr-4 pl-2.5 text-[15px] font-medium text-fg/90">
      <span className="grid size-6 place-items-center rounded-full bg-accent/15 text-accent">{icon}</span>
      {label}
    </li>
  );
}

// ---------- empty state ----------

function SectionHeading({ id, eyebrow, title, sub }: { id: string; eyebrow: string; title: ReactNode; sub?: string }) {
  return (
    <div className="text-center">
      <p className="text-[13px] font-semibold tracking-[0.2em] text-accent uppercase">{eyebrow}</p>
      <h2 id={id} className="mt-2.5 text-[30px] leading-tight font-semibold tracking-[-0.02em] text-balance sm:text-4xl">
        {title}
      </h2>
      {sub ? <p className="mx-auto mt-3 max-w-md text-base leading-relaxed text-fg/75 text-pretty sm:text-lg">{sub}</p> : null}
    </div>
  );
}

function Emblem({ src, className }: { src: string; className?: string }) {
  return (
    <img
      src={src}
      alt=""
      width={128}
      height={128}
      loading="lazy"
      decoding="async"
      className={`shrink-0 rounded-[22%] shadow-[0_12px_32px_-12px_rgba(232,190,110,0.55)] ${className ?? ""}`}
    />
  );
}

const STEPS = [
  { art: "/more-art/wallets.webp", title: "Paste an address", body: "Any public Solana wallet. Yours, a friend's, or one you're about to trust." },
  { art: "/more-art/watch.webp", title: "We scan it on-chain", body: "Token accounts, approvals, metadata and recent transactions. Usually a few seconds." },
  { art: "/more-art/learn.webp", title: "Get a report card", body: "A 0–100 score, a grade, and exactly what to clean up." },
];

const CHECKS = [
  { art: "/more-art/security.webp", title: "Risky delegates", body: "Token approvals that let another address move your tokens without asking again." },
  { art: "/more-art/tokencheck.webp", title: "Spam tokens", body: "Unknown tokens with no metadata or price, or names pushing links, claims and airdrops." },
  { art: "/more-art/incinerator.webp", title: "Empty accounts", body: "Zero-balance token accounts still holding a rent deposit you can reclaim." },
  { art: "/more-art/revenue.webp", title: "Fees paid", body: `Network fees this wallet paid across its last ${XRAY_FEE_TX_LIMIT} transactions.` },
];

function Explainer({ onStart }: { onStart: () => void }) {
  return (
    <div className="mx-auto mt-20 w-full max-w-5xl space-y-20 px-5 sm:mt-28 sm:space-y-28">
      <section aria-labelledby="how-heading">
        <SectionHeading id="how-heading" eyebrow="How it works" title={
            <>
              Three steps. <span className="whitespace-nowrap">No wallet connect.</span>
            </>
          }
        />
        <ol className="relative mt-9 space-y-3 sm:grid sm:grid-cols-3 sm:gap-4 sm:space-y-0">
          <span
            className="pointer-events-none absolute top-10 bottom-10 left-[3rem] w-px bg-gradient-to-b from-accent/0 via-accent/45 to-accent/0 sm:hidden"
            aria-hidden
          />
          {STEPS.map((step, i) => (
            <li key={step.title} className="xray-glass relative flex items-center gap-4 rounded-[1.5rem] p-4 sm:block sm:p-6">
              <div className="relative shrink-0">
                <Emblem src={step.art} className="size-16 sm:size-[72px]" />
                <span className="xray-cta absolute -top-2 -left-2 grid size-7 place-items-center rounded-full text-sm font-bold text-on-accent ring-2 ring-[#0b0a09]">
                  {i + 1}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-lg font-semibold tracking-tight sm:mt-5 sm:text-xl">{step.title}</p>
                <p className="mt-1 text-[15px] leading-relaxed text-fg/75 sm:text-base">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="checks-heading">
        <SectionHeading
          id="checks-heading"
          eyebrow="What we check"
          title="The four things that matter"
          sub="Each check is read straight from the chain. Nothing is signed or sent."
        />
        <ul className="xray-glass mt-9 divide-y divide-white/[0.07] overflow-hidden rounded-[1.75rem] sm:grid sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4">
          {CHECKS.map((check) => (
            <li key={check.title} className="flex items-start gap-4 p-5 sm:block sm:p-6">
              <Emblem src={check.art} className="size-14 sm:size-16" />
              <div className="min-w-0">
                <p className="text-lg font-semibold tracking-tight sm:mt-4">{check.title}</p>
                <p className="mt-1 text-[15px] leading-relaxed text-fg/75 sm:text-base">{check.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="xray-glass xray-cta-panel relative overflow-hidden rounded-[2rem] px-6 py-10 text-center sm:px-12 sm:py-14" aria-labelledby="cta-heading">
        <div className="xray-hero-glow pointer-events-none absolute inset-0" aria-hidden />
        <div className="relative">
          <Emblem src="/more-art/xray-dragon.svg" className="mx-auto size-[72px]" />
          <h2 id="cta-heading" className="mt-5 text-[28px] leading-tight font-semibold tracking-[-0.02em] text-balance sm:text-4xl">
            Check a wallet <span className="xray-gold-text">before you trust it</span>
          </h2>
          <p className="mx-auto mt-3 max-w-sm text-base leading-relaxed text-fg/75 sm:text-lg">Paste any public address. Free, read-only, nothing to sign.</p>
          <button
            type="button"
            onClick={onStart}
            className="xray-cta mx-auto mt-7 flex h-14 w-full max-w-xs items-center justify-center gap-2 rounded-2xl px-7 text-[17px] font-semibold text-on-accent transition hover:brightness-105 active:scale-[0.99]"
          >
            <ScanLine className="size-5" aria-hidden />
            Run X-ray
            <ArrowRight className="size-5" aria-hidden />
          </button>
        </div>
      </section>
    </div>
  );
}

// ---------- loading ----------

/** Decorative dragon-fire loading scene. The request controls when it disappears: no timer,
 * percentage or staged line pretends to know server progress. Art fails soft to the dark card. */
function DragonFire() {
  const [failed, setFailed] = useState(false);
  const [fireFailed, setFireFailed] = useState(false);
  return (
    <div className="xray-dragon relative aspect-[1000/558] w-full max-w-md overflow-hidden rounded-2xl border border-accent/25 bg-[#070504]" aria-hidden>
      {!failed ? (
        <img
          src="/banners/xray-dragon.svg"
          alt=""
          width={1000}
          height={558}
          decoding="async"
          onError={() => setFailed(true)}
          ref={(node) => {
            if (node?.complete && node.currentSrc && node.naturalWidth === 0) setFailed(true);
          }}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
      {!fireFailed ? (
        <>
          <img src="/brand/xray-dragon-fire.svg" alt="" width={760} height={281} decoding="async" onError={() => setFireFailed(true)} className="xray-fire xray-fire--outer" />
          <img src="/brand/xray-dragon-fire.svg" alt="" width={760} height={281} decoding="async" onError={() => setFireFailed(true)} className="xray-fire xray-fire--core" />
        </>
      ) : null}
      <span className="xray-dragon-glow absolute inset-0" />
    </div>
  );
}

function ScanningState() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <section className="xray-fade-up mx-auto mt-12 w-full max-w-2xl px-5" role="status" aria-live="polite" aria-busy="true">
      <div className="xray-glass overflow-hidden rounded-card p-6 sm:p-8">
        <div className="flex flex-col items-center text-center">
          <DragonFire />
          <p className="mt-6 text-lg font-semibold tracking-tight">Scanning wallet</p>
          <p className="mt-1 text-sm text-muted">Reading public on-chain data…</p>
          <p className="mt-2 font-mono text-xs text-muted/70 tabular-nums" aria-hidden>{seconds}s · usually 15–25s</p>
        </div>
        <div className="mt-8 grid gap-3 sm:grid-cols-3" aria-hidden>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-2xl border border-white/[0.06] p-4">
              <div className="xray-shimmer size-9 rounded-xl" />
              <div className="xray-shimmer mt-3 h-3 w-3/4 rounded" />
              <div className="xray-shimmer mt-2 h-3 w-1/2 rounded" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------- results ----------

const REVEAL_MS = 1750;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Ease-out with a soft landing, so the sweep decelerates into the final score. */
function easeOutQuart(t: number): number {
  return 1 - (1 - t) ** 4;
}

/** Percent of the medal box, for HTML overlays that sit on the artwork. */
const pctX = (x: number) => `${((x / MEDAL_W) * 100).toFixed(3)}%`;
const pctY = (y: number) => `${((y / MEDAL_H) * 100).toFixed(3)}%`;

/**
 * Flame medal grade badge. The medal is artwork; the grade, the score and the per-check ring are live overlays, so
 * every grade and check result renders without new art. One rAF loop counts the score up, lights the check
 * segments in order and writes straight to the DOM (no React re-render per frame), then flips `landed` once, which
 * CSS turns into the grade pop, glow pulse and title fade (see .xray-grade / .xray-after-reveal). Reduced motion
 * lands immediately.
 */
function ScoreMedal({
  score,
  color,
  grade,
  checks,
  onLanded,
}: {
  score: number;
  color: string;
  grade: string;
  checks: MedalCheck[];
  onLanded: () => void;
}) {
  const target = medalTarget(score);
  const segments = checkSegments(checks.length);
  const passed = checks.filter((c) => c.ok).length;
  const bigRef = useRef<HTMLSpanElement>(null);
  const smallRef = useRef<HTMLSpanElement>(null);
  const segRef = useRef<SVGGElement>(null);
  const landedRef = useRef(onLanded);
  landedRef.current = onLanded;

  useEffect(() => {
    const big = bigRef.current;
    const small = smallRef.current;
    const lit = segRef.current ? Array.from(segRef.current.querySelectorAll<SVGGElement>("[data-seg]")) : [];
    if (!big || !small) return;
    const n = Math.max(1, lit.length);
    const paint = (t: number) => {
      const e = easeOutQuart(t);
      const value = Math.round(target * e);
      big.textContent = String(value);
      small.textContent = `${value}/100`;
      lit.forEach((el, i) => {
        // Each segment fades in over its own slice of the reveal, in ring order.
        const local = Math.max(0, Math.min(1, (e - i / (n + 1)) * (n + 1) * 0.9));
        el.style.opacity = String(local);
      });
    };
    if (prefersReducedMotion()) {
      paint(1);
      landedRef.current();
      return;
    }
    let raf = 0;
    let start = 0;
    let done = false;
    const tick = (now: number) => {
      if (!start) start = now;
      const t = Math.min(1, (now - start) / REVEAL_MS);
      paint(t);
      if (t < 1) raf = window.requestAnimationFrame(tick);
      else if (!done) {
        done = true;
        landedRef.current();
      }
    };
    paint(0);
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [target, checks.length]);

  const checkText = checks.length ? `, ${passed} of ${checks.length} safety checks passed` : "";

  return (
    <div
      className="xray-medal relative mx-auto w-full max-w-[320px]"
      style={{ aspectRatio: `${MEDAL_W} / ${MEDAL_H}`, containerType: "inline-size" }}
      role="img"
      aria-label={`Grade ${grade}, ${target} out of 100${checkText}`}
    >
      <div
        className="xray-ring-glow absolute rounded-full"
        style={{
          left: pctX(MEDAL_CX - 230),
          top: pctY(MEDAL_CY - 230),
          width: pctX(460),
          height: pctY(460),
          background: `radial-gradient(circle, ${color}40 0%, ${color}18 45%, transparent 70%)`,
        }}
        aria-hidden
      />
      {/* Engraved-gold coin, website medal style (Joe, 2026-12-15): dark disc, double gold rim,
          hanger and flame. Drawn, not artwork, so the live grade/score/check ring stay exact. */}
      <svg viewBox={`0 0 ${MEDAL_W} ${MEDAL_H}`} className="relative block h-full w-full" aria-hidden>
        <defs>
          <linearGradient id="xray-coin-rim" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#f6dea2" />
            <stop offset="35%" stopColor="#e0b86a" />
            <stop offset="62%" stopColor="#a37f38" />
            <stop offset="100%" stopColor="#e8c37c" />
          </linearGradient>
          <radialGradient id="xray-coin-face" cx="50%" cy="38%" r="72%">
            <stop offset="0%" stopColor="#241a0d" />
            <stop offset="55%" stopColor="#120d07" />
            <stop offset="100%" stopColor="#070504" />
          </radialGradient>
        </defs>
        <rect x={MEDAL_CX - 17} y={6} width={34} height={52} rx={7} fill="#171008" stroke="url(#xray-coin-rim)" strokeWidth={4} />
        <circle cx={MEDAL_CX} cy={72} r={21} fill="none" stroke="url(#xray-coin-rim)" strokeWidth={8} />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={242} fill="#5d471c" />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={234} fill="url(#xray-coin-rim)" />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={216} fill="#171008" />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={208} fill="url(#xray-coin-face)" stroke="#c9a054" strokeWidth={3} />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={194} fill="none" stroke="rgb(224 184 106 / 0.55)" strokeWidth={4} strokeDasharray="0.1 13" strokeLinecap="round" />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={180} fill="none" stroke="rgb(224 184 106 / 0.22)" strokeWidth={2} />
        <circle cx={MEDAL_CX} cy={MEDAL_CY} r={225} fill="none" stroke="rgb(23 16 8 / 0.55)" strokeWidth={9} strokeDasharray="3 11" />
      </svg>
      <span className="absolute inset-x-0 flex justify-center" style={{ top: pctY(238), transform: "translateY(-50%)" }} aria-hidden>
        <Flame style={{ width: "13cqw", height: "13cqw" }} fill="#e0b86a" stroke="#f6dea2" strokeWidth={1.2} />
      </span>
      <svg viewBox={`0 0 ${MEDAL_W} ${MEDAL_H}`} className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
        <g>
          {segments.map((s, i) => (
            <path key={`t${i}`} d={arcPath(s.start, s.end)} fill="none" stroke="rgb(255 255 255 / 0.14)" strokeWidth={CHECK_RING_STROKE} strokeLinecap="round" />
          ))}
        </g>
        <g ref={segRef}>
          {segments.map((s, i) => {
            const check = checks[i];
            // A passed check stays gold even on an F coin; only the failed segment warns.
            const segColor = check.ok ? "#e0b86a" : check.color;
            const m = ringPoint(s.mid);
            return (
              <g key={`s${i}`} data-seg="" data-ok={check.ok ? "true" : "false"} style={{ opacity: 0 }}>
                <path
                  d={arcPath(s.start, s.end)}
                  fill="none"
                  stroke={segColor}
                  strokeOpacity={check.ok ? 1 : 0.75}
                  strokeWidth={CHECK_RING_STROKE}
                  strokeLinecap="round"
                  style={{ filter: `drop-shadow(0 0 6px ${segColor}aa)` }}
                />
                <circle cx={m.x} cy={m.y} r={17} fill="#0b0a08" stroke={segColor} strokeWidth={4} />
                {check.ok ? (
                  <path
                    d={`M ${m.x - 8} ${m.y + 0.5} l 5.5 6 l 10.5 -12`}
                    fill="none"
                    stroke={segColor}
                    strokeWidth={4.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <path d={`M ${m.x} ${m.y - 9} v 10 M ${m.x} ${m.y + 8} v 0.5`} fill="none" stroke={segColor} strokeWidth={4.5} strokeLinecap="round" />
                )}
                <title>{`${check.label}: ${check.ok ? "passed" : "needs a look"}`}</title>
              </g>
            );
          })}
        </g>
      </svg>
      <div className="absolute inset-x-0 flex justify-center" style={{ top: pctY(372), transform: "translateY(-50%)" }} aria-hidden>
        <span className="relative grid place-items-center">
          <span
            ref={bigRef}
            className="xray-count col-start-1 row-start-1 leading-none font-bold tracking-tight text-white tabular-nums"
            style={{ fontSize: "13cqw", textShadow: "0 2px 10px rgb(0 0 0 / 0.9)" }}
          >
            0
          </span>
          <span
            className="xray-grade col-start-1 row-start-1 leading-none font-black tracking-tight"
            style={{ color, fontSize: "16.5cqw", ["--grade-glow" as string]: `${color}cc` }}
          >
            {grade}
          </span>
        </span>
      </div>
      <span
        ref={smallRef}
        className="absolute inset-x-0 text-center leading-none font-bold tracking-wide tabular-nums"
        style={{ top: pctY(466), transform: "translateY(-50%)", fontSize: "5.4cqw", color, textShadow: "0 1px 6px rgb(0 0 0 / 0.95)" }}
        aria-hidden
      >
        0/100
      </span>
    </div>
  );
}

function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked */
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={address}
      className="inline-flex h-9 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 font-mono text-sm text-muted transition hover:border-accent/40 hover:text-fg"
    >
      {truncateAddress(address)}
      {copied ? <Check className="size-4 text-[#14f195]" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      <span className="sr-only">{copied ? "Copied" : "Copy full address"}</span>
    </button>
  );
}

function XLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
    </svg>
  );
}

/** The link to post: signed (so its preview shows this grade card) when the server could sign it. */
/** Always the public app link (not the current host, e.g. a vercel.app preview), with the same signed query. */
function shareLinkFor(report: GradedResult): string {
  return shareUrl(report.share ?? { address: report.address });
}

const RETRYABLE = new Set<ScanErrorCode>(["busy", "rate_limited", "scan_failed", "unavailable", "network"]);

const ERROR_TITLES: Record<ScanErrorCode, string> = {
  invalid_address: "Not a Solana address",
  not_a_wallet: "That's not a wallet",
  rate_limited: "Slow down a little",
  busy: "Scanner is busy",
  scan_failed: "Scan didn't finish",
  unavailable: "Live data is offline",
  network: "Connection problem",
};

function ScanError({ code, message, onRetry }: { code: ScanErrorCode; message: string; onRetry?: () => void }) {
  const warn = code === "busy" || code === "rate_limited";
  return (
    <div
      role="alert"
      className={`mx-auto mt-3 flex max-w-md items-start gap-3 rounded-2xl border px-4 py-3 text-left text-sm ${
        warn ? "border-accent/35 bg-accent/[0.07]" : "border-danger/35 bg-danger/[0.07]"
      }`}
    >
      <BadgeAlert className={`mt-0.5 size-4 shrink-0 ${warn ? "text-accent" : "text-danger"}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-fg">{ERROR_TITLES[code]}</p>
        <p className="mt-0.5 text-muted">{message}</p>
      </div>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-lg border border-white/12 px-2.5 py-1 text-xs font-medium text-fg hover:border-accent/50">
          Try again
        </button>
      ) : null}
    </div>
  );
}

/**
 * Weekly Checkup opt-in: asks the server for a 15-minute, single-use bot link for this public address, then shows
 * "Open in Telegram". Read-only; only the address (and the scan's signed summary, for "what changed") is sent.
 */
function WeeklyCheckupBox({ address, share }: { address: string; share: XrayShareParams | null }) {
  const [state, setState] = useState<{ kind: "idle" | "loading" } | { kind: "ready"; url: string } | { kind: "error"; message: string }>({ kind: "idle" });

  const getLink = async () => {
    setState({ kind: "loading" });
    try {
      const res = await fetch("/api/checkup/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, share }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (res.ok && typeof body.url === "string" && body.url.startsWith("https://t.me/SolPortalWalletbot?start=chk_")) {
        setState({ kind: "ready", url: body.url });
      } else {
        setState({ kind: "error", message: body.error ?? "Couldn't make the link. Try again in a moment." });
      }
    } catch {
      setState({ kind: "error", message: "Couldn't reach SolPortal. Check your connection and try again." });
    }
  };

  return (
    <div className="xray-glass rounded-card p-4" aria-label="Weekly Checkup">
      <div className="flex items-start gap-3">
        <CalendarCheck className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Weekly Checkup</p>
          <p className="mt-0.5 text-sm text-muted">Get this scan every week on Telegram.</p>
        </div>
      </div>
      {state.kind === "ready" ? (
        <>
          <a
            href={state.url}
            target="_blank"
            rel="noreferrer"
            className="mt-3 flex h-11 items-center justify-center gap-2 rounded-control border border-accent/50 bg-accent/10 px-3 text-[15px] font-semibold text-fg hover:bg-accent/20"
          >
            Open in Telegram
          </a>
          <p className="mt-2 text-xs text-muted">The link works once, for 15 minutes. Send /stop to the bot anytime to turn it off.</p>
        </>
      ) : (
        <button
          type="button"
          onClick={() => void getLink()}
          disabled={state.kind === "loading"}
          className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-control border border-white/12 bg-white/[0.05] px-3 text-[15px] font-semibold text-fg transition hover:border-accent/50 disabled:opacity-50"
        >
          {state.kind === "loading" ? "Making your link…" : "Turn on Weekly Checkup"}
        </button>
      )}
      {state.kind === "error" ? (
        <p className="mt-2 text-xs text-[#ff9a4a]" role="alert">
          {state.message}
        </p>
      ) : null}
      <p className="mt-2 text-xs text-muted">Read-only. Only the public address is saved.</p>
    </div>
  );
}

function PartialNotice({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <div className="rounded-xl border border-accent/25 bg-accent/[0.06] px-3 py-2 text-left text-xs leading-relaxed text-muted">
      <p className="font-semibold text-accent">Partial scan</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}

/** Never-used addresses and scans that couldn't read token accounts: no grade, no share card. */
function NoGradeReport({ report, onReset }: { report: ScanResult; onReset: () => void }) {
  const inactive = report.kind === "inactive";
  return (
    <section className="xray-fade-up mx-auto mt-12 w-full max-w-md px-5" aria-label="X-ray result">
      <div className="xray-glass relative overflow-hidden rounded-card p-6 text-center">
        <p className="font-mono text-[11px] font-medium tracking-[0.2em] text-accent uppercase">{inactive ? "No activity" : "No grade"}</p>
        <div className="mx-auto mt-5 flex size-24 items-center justify-center rounded-full border border-white/10 bg-black/30">
          <Radar className="size-10 text-muted" aria-hidden />
        </div>
        <h2 className="mt-5 text-2xl font-semibold tracking-tight text-balance">{inactive ? "No activity yet" : "Couldn't finish this scan"}</h2>
        <p className="mt-2 text-sm text-muted text-pretty">
          {inactive
            ? "This address has never been used on Solana mainnet: no SOL, no tokens, no transactions. There's nothing to grade yet."
            : (report.notes[0] ?? "Try again in a minute.")}
        </p>
        <div className="mt-4">
          <CopyAddress address={report.address} />
        </div>
        <button type="button" onClick={onReset} className="mx-auto mt-5 flex items-center gap-1.5 text-sm text-muted hover:text-accent">
          <RotateCcw className="size-3.5" aria-hidden />
          Scan another
        </button>
      </div>
    </section>
  );
}

function Report({ report, onReset }: { report: GradedResult; onReset: () => void }) {
  const { stats } = report;
  const summaries = checkSummaries(report);
  const issues = summaries.filter((s) => s.severity !== "ok").length;
  const unchecked = xraySafetyUnchecked(report);
  const safetyPartial = xraySafetyPartial(report);
  const issuerCount = permanentDelegateCount(report.permanentDelegates);
  const issuerFinding = permanentDelegateFinding(issuerCount);
  // Never "Spotless" next to a finding or an unfinished check, even for a report cached before the fix.
  const score = displayScore(report.score, issues, safetyPartial, issuerCount);
  const color = medalGradeColor(score.grade);
  const medalChecks = useMemo(
    () => checkSummaries(report).map((s) => ({ label: s.label, ok: s.severity === "ok", color: SEVERITY_COLOR[s.severity] })),
    [report],
  );
  const [landed, setLanded] = useState(false);
  const [cardUrl, setCardUrl] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sharing, setSharing] = useState(false);
  // Draw the card when the result lands, not on tap: iOS can drop the tap's share permission
  // while a canvas render is awaited, and a pre-drawn card makes Share grade feel instant.
  const cardBlob = useRef<Promise<Blob> | null>(null);
  useEffect(() => { const drawn = renderShareCard(report); cardBlob.current = drawn; void drawn.catch(() => { if (cardBlob.current === drawn) cardBlob.current = null; }); }, [report]);
  const fileName = `solportal-xray-${truncateAddress(report.address).replace("…", "-")}.png`;
  const shareLimits = [safetyPartial ? XRAY_PARTIAL_COPY : null, issuerFinding].filter(Boolean).join(" ");
  const shareText = `This wallet scored ${score.grade} (${score.score}/100) on SolPortal Wallet X-ray: ${score.title}.${shareLimits ? ` ${shareLimits}` : ""} ${shareScanDate(report)}. X-ray yours 👇`;
  const onLanded = useCallback(() => setLanded(true), []);
  const [statOpen, setStatOpen] = useState<StatKind | null>(null);
  const closeStat = useCallback(() => setStatOpen(null), []);
  const statReview = statOpen ? reviewStat(statOpen, report) : null;
  // Telegram mode: no "Post on X", no outside-wallet connection (Phantom/Solflare) and no Solscan links.
  const show = useVisibility();

  useEffect(
    () => () => {
      if (cardUrl) URL.revokeObjectURL(cardUrl);
    },
    [cardUrl],
  );

  const shareGrade = async () => {
    if (sharing) return;
    setSharing(true);
    try { await shareGradeInner(); } finally { setSharing(false); }
  };
  const shareGradeInner = async () => {
    const url = shareLinkFor(report);
    const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
    if (typeof nav.share === "function") {
      try {
        const blob = await (cardBlob.current ?? renderShareCard(report));
        const file = new File([blob], fileName, { type: "image/png" });
        if (nav.canShare?.({ files: [file] })) {
          await nav.share({ title: "Wallet X-ray · SolPortal", text: `${shareText}\n${XRAY_SHARE_ORIGIN}/xray`, files: [file] });
          return;
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
      if (window.matchMedia?.("(pointer: coarse)").matches) {
        try { await nav.share({ title: "Wallet X-ray · SolPortal", text: shareText, url }); return; }
        catch (error) { if (error instanceof DOMException && error.name === "AbortError") return; }
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch { window.prompt("Copy this link", url); }
  };

  const postOnX = () => {
    const intent = new URL("https://x.com/intent/post");
    intent.searchParams.set("text", shareText);
    intent.searchParams.set("url", shareLinkFor(report));
    window.open(intent.toString(), "_blank", "noopener,noreferrer");
  };

  const saveCard = async () => {
    setDrawing(true);
    try {
      const blob = await renderShareCard(report);
      setCardUrl(URL.createObjectURL(blob));
    } finally {
      setDrawing(false);
    }
  };

  const fixHref = report.empty.length || report.spam.length ? "/#incinerator" : "/";
  const age = walletAge(report);

  // Owner actions: only when the connected wallet IS the scanned address. A pasted address stays read-only.
  const [owner, setOwner] = useState<ConnectedWallet | null>(null);
  const [pending, setPending] = useState<XrayAction[] | null>(null);
  const [handled, setHandled] = useState<Set<string>>(() => new Set());
  const connected = owner?.address ?? null;
  const mode = actionMode(report.address, connected);
  const actions = useMemo(() => ownerActions(report, connected), [report, connected]);
  const open = (list: XrayAction[]) => {
    const left = list.filter((a) => !handled.has(a.account));
    if (left.length && owner) setPending(left);
  };
  const stakeRows = report.stakeAccounts ?? [];
  const tickets = report.unstakeTickets ?? [];
  const permanent = validPermanentDelegateRows(report.permanentDelegates) ?? []; // malformed rows already read partly checked above
  const foundSol = (report.withdrawableStakeSol ?? 0) + (report.claimableTicketSol ?? 0);
  const actionable = report.delegates.length > 0 || stakeRows.some((r) => r.withdrawable) || tickets.some((t) => t.claimable);

  return (
    <section className="xray-fade-up mx-auto mt-12 w-full max-w-5xl px-5" aria-label="X-ray report card">
      <div className="grid gap-4 lg:grid-cols-[360px_1fr] lg:items-start">
        {/* Score */}
        <div className="space-y-4 lg:sticky lg:top-20">
          <div className="xray-glass relative overflow-hidden rounded-card p-6 text-center" data-landed={landed ? "true" : "false"}>
            <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${color}aa, transparent)` }} aria-hidden />
            {/* The hero is scrolled away by now, so the dragon guards the grade here and
                breathes fire on a cycle, with a pause between breaths. */}
            <ResultDragon />
            <p className="font-mono text-[13px] font-bold tracking-[0.2em] text-accent uppercase">Safety report card</p>
            <div className="mt-4">
              <ScoreMedal score={score.score} color={color} grade={score.grade} checks={medalChecks} onLanded={onLanded} />
            </div>
            <h2 className="xray-after-reveal mt-5 text-2xl font-semibold tracking-tight text-balance">{score.title}</h2>
            <p className="xray-after-reveal mt-1 text-sm text-pretty text-muted" style={{ ["--reveal-delay" as string]: "380ms" }}>
              {safetyPartial ? XRAY_PARTIAL_COPY : issues === 0 ? "All 3 safety checks are clear" : `${issues} of 3 checks need a look`}
            </p>
            {issuerFinding ? <p className="xray-after-reveal mt-2 text-sm font-medium text-pretty text-fg/85" style={{ ["--reveal-delay" as string]: "430ms" }}>{issuerFinding}</p> : null}
            <p className="xray-after-reveal mt-2 text-xs text-muted" style={{ ["--reveal-delay" as string]: "460ms" }}>{shareScanDate(report)}</p>
            <div className="xray-after-reveal mt-4" style={{ ["--reveal-delay" as string]: "480ms" }}>
              <CopyAddress address={report.address} />
            </div>
            {report.partial ? (
              <div className="mt-4">
                <PartialNotice notes={report.notes} />
              </div>
            ) : null}
          </div>

          <div className={`grid ${show.outboundLinks ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
            <button
              type="button"
              onClick={() => void shareGrade()}
              disabled={sharing}
              className="flex h-12 items-center justify-center gap-2 rounded-control border border-white/12 bg-white/[0.05] px-4 text-[15px] font-semibold text-fg transition hover:border-accent/50 disabled:opacity-60"
            >
              {copied ? <Check className="size-[18px] text-[#14f195]" aria-hidden /> : <Link2 className="size-[18px]" aria-hidden />}
              {copied ? "Link copied" : sharing ? "Preparing…" : "Share grade"}
            </button>
            {show.outboundLinks ? (
            <button
              type="button"
              onClick={postOnX}
              className="flex h-12 items-center justify-center gap-2 rounded-control border border-white/12 bg-black px-4 text-[15px] font-semibold text-fg transition hover:border-accent/50"
            >
              <XLogo className="size-4" />
              Post on X
            </button>
            ) : null}
          </div>
          <p className="text-center text-xs text-muted">The share link includes the wallet address. The card image shows it shortened.</p>
          <span className="sr-only" aria-live="polite">
            {copied ? "Share link copied" : ""}
          </span>
          <a href={fixHref} className="xray-cta flex h-12 items-center justify-center gap-2 rounded-control px-3 text-[15px] font-semibold whitespace-nowrap text-on-accent">
            <Wrench className="size-[18px]" aria-hidden />
            Fix it in SolPortal
          </a>
          {actionable && show.externalWallets ? (
            <Suspense fallback={null}>
              <XrayOwnerConnect address={report.address} connected={owner} onConnected={setOwner} onDisconnected={() => setOwner(null)} />
            </Suspense>
          ) : null}
          <WeeklyCheckupBox address={report.address} share={report.share ?? null} />
          <div className="flex items-center justify-center gap-5 text-sm text-muted">
            <button type="button" onClick={() => void saveCard()} disabled={drawing} className="flex items-center gap-1.5 hover:text-accent disabled:opacity-50">
              <ImageDown className="size-3.5" aria-hidden />
              {drawing ? "Drawing…" : "Save card image"}
            </button>
            <span className="h-3.5 w-px bg-white/15" aria-hidden />
            <button type="button" onClick={onReset} className="flex items-center gap-1.5 hover:text-accent">
              <RotateCcw className="size-3.5" aria-hidden />
              Scan another
            </button>
          </div>

          {cardUrl ? (
            <div className="xray-glass xray-fade-up rounded-card p-3">
              <img src={cardUrl} alt={`Share card: grade ${score.grade}, ${score.title}`} className="w-full rounded-xl" />
              <a href={cardUrl} download={fileName} className="mt-3 flex h-11 items-center justify-center gap-2 rounded-xl border border-white/10 text-sm font-medium hover:border-accent/50">
                <Download className="size-4" aria-hidden />
                Download PNG
              </a>
            </div>
          ) : null}
        </div>

        {/* Checks + stats */}
        <div className="space-y-4">
          <CheckCard
            icon={KeyRound}
            title="Token delegates"
            severity={summaries[0]!.severity}
            status={
              report.delegates.length
                ? `${report.delegates.length} active · −${score.deductions.delegates}${issuerCount ? ` · ${issuerCount} issuer` : ""}`
                : issuerCount
                  ? `${issuerCount} issuer control`
                  : unchecked.issuerControl
                    ? "Partly checked"
                    : "Clear"
            }
            summary={
              report.delegates.length && issuerFinding
                ? `Another address can move some tokens. ${issuerFinding}`
                : report.delegates.length
                  ? "Another address can move these tokens."
                  : (issuerFinding ?? (unchecked.issuerControl ? "Issuer controls could not be fully checked, so this is not an all-clear." : "No other address can move your tokens."))
            }
            detail="Revoke approvals you don't recognise. A delegate can spend the approved amount without asking again. A holder can't revoke an issuer's permanent delegate."
            rows={[
              ...report.delegates.map((row) => {
                const action = revokeActionFor(row, report, connected);
                return {
                  key: row.account,
                  left: row.symbol ?? truncateAddress(row.mint),
                  right: `→ ${truncateAddress(row.delegate)} · ${row.delegatedAmount.toLocaleString()}${row.program === "token-2022" ? " · T22" : ""}`,
                  action: action ? (
                    <RowButton done={handled.has(row.account)} onClick={() => open([action])} label="Revoke" doneLabel="Revoked" />
                  ) : null,
                };
              }),
              // Issuer powers: shown, never a button (a holder can't revoke a Token-2022 permanent delegate).
              ...permanent.map((row) => ({
                key: `perm-${row.account}`,
                left: row.symbol ?? truncateAddress(row.mint),
                right: `→ ${truncateAddress(row.delegate)} · ${PERMANENT_DELEGATE_NOTE}`,
                action: null,
              })),
            ]}
            footer={
              report.delegates.length ? (
                mode === "owner" ? (
                  <div className="mt-3 space-y-2">
                    {actions.revokes.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => open(actions.revokes)}
                        className="flex h-10 w-full items-center justify-center rounded-control border border-accent/50 bg-accent/10 text-sm font-semibold text-fg hover:bg-accent/20"
                      >
                        Revoke all ({actions.revokes.filter((a) => !handled.has(a.account)).length})
                      </button>
                    ) : null}
                    <p className="text-xs text-muted">{REVOKE_LIMIT_NOTE}</p>
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-muted">{READ_ONLY_HINT}</p>
                )
              ) : permanent.length ? (
                <p className="mt-3 text-xs text-muted">The token's issuer kept the power to move these tokens. Only the issuer can give it up.</p>
              ) : null
            }
          />
          {stakeRows.length || tickets.length ? (
            <FoundMoneyCard
              stakeRows={stakeRows}
              tickets={tickets}
              foundSol={foundSol}
              withdrawFor={(row) => withdrawActionFor(row, report, connected)}
              claimFor={(row) => claimActionFor(row, report, connected)}
              readOnly={mode !== "owner"}
              handled={handled}
              onAct={open}
              allActions={[...actions.withdraws, ...actions.claims]}
            />
          ) : null}
          <CheckCard
            icon={BadgeAlert}
            title="Likely spam tokens"
            severity={summaries[1]!.severity}
            status={summaries[1]!.count ? `${summaries[1]!.count} found · −${score.deductions.spam}` : unchecked.spam ? "Partly checked" : "Clear"}
            summary={report.spam.length ? "Unknown or bait tokens in this wallet." : unchecked.spam ? XRAY_PARTIAL_COPY : "No spam or phishing lures found."}
            detail="Don't visit links in token names or try to sell them. Burning them is safe."
            rows={report.spam.map((row) => ({ key: row.account, left: row.name ?? row.symbol ?? truncateAddress(row.mint), right: row.reason }))}
          />
          <CheckCard
            icon={Archive}
            title="Empty token accounts"
            severity={summaries[2]!.severity}
            status={summaries[2]!.count ? `${summaries[2]!.count} empty · −${score.deductions.empty}` : "Clear"}
            summary={
              report.empty.length ? `~${fmtSol(report.emptyRentSol)} of rent you can reclaim.` : "No zero-balance accounts holding rent."
            }
            detail={report.empty.some((row) => row.closeBlocked) ? "Closing an empty account returns its rent deposit to you. Can't-close accounts (withheld Token-2022 fees or another wallet's close authority) are not counted as reclaimable." : "Closing an empty account returns its rent deposit to you."}
            rows={report.empty.map((row) => ({ key: row.account, left: row.symbol ?? truncateAddress(row.mint), right: row.closeBlocked ? "Can't close" : fmtSol(row.rentSol) }))}
          />

          {report.empty.length || report.spam.length ? <BurnCta /> : null}

          <div className="xray-plaque rounded-card p-5 sm:p-6">
            <div className="flex items-baseline justify-between gap-3 border-b border-[#e0b86a]/25 pb-3">
              <h3 className="text-base font-bold tracking-tight text-[#f3e3bd]">Wallet stats</h3>
              <span className="font-mono text-[11px] text-muted/70">times in UTC</span>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Stat kind="fees" onOpen={setStatOpen} label="Fees paid" value={fmtSol(stats.feesSol)} sub={stats.feeTxs ? `Last ${stats.feeTxs} txs · ${stats.paidTxs} paid` : "No transactions yet"} />
              <Stat kind="age" onOpen={setStatOpen} label="Wallet age" value={age.value} sub={age.sub} />
              <Stat kind="tokens" onOpen={setStatOpen} label="Token accounts" value={String(report.tokenAccounts)} sub="SPL + Token-2022" />
              <Stat
                kind="traded"
                onOpen={setStatOpen}
                label="Most traded"
                value={stats.mostTraded ? (stats.mostTraded.symbol ?? truncateAddress(stats.mostTraded.mint)) : "—"}
                sub={stats.mostTraded ? `${stats.mostTraded.count} txs` : "No token trades"}
              />
              <Stat kind="busiest" onOpen={setStatOpen} label="Busiest day" value={stats.busiestDay ? stats.busiestDay.date : "—"} sub={stats.busiestDay ? `${stats.busiestDay.count} txs` : "No activity yet"} />
              <Stat kind="rent" onOpen={setStatOpen} label="Reclaimable rent" value={fmtSol(report.emptyRentSol)} sub={`${report.empty.length} empty account${report.empty.length === 1 ? "" : "s"}`} />
            </div>
          </div>
        </div>
      </div>
      {statReview ? <XrayStatSheet review={statReview} onClose={closeStat} nextStep={statReview.next === "burn" ? <BurnCta headingId="xray-burn-cta-sheet" /> : null} /> : null}
      {pending && owner ? (
        <Suspense fallback={null}>
          <XrayActionSheet
            owner={owner}
            actions={pending}
            onClose={() => setPending(null)}
            onDone={(accounts) => setHandled((prev) => new Set([...prev, ...accounts]))}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

type Row = { key: string; left: string; right: string; action?: ReactNode };

function RowButton({ label, doneLabel, done, onClick }: { label: string; doneLabel: string; done: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={done}
      onClick={onClick}
      className="shrink-0 rounded-lg border border-accent/50 px-2.5 py-1 text-xs font-semibold text-fg hover:bg-accent/15 disabled:border-[#14f195]/40 disabled:text-[#14f195]"
    >
      {done ? doneLabel : label}
    </button>
  );
}

const STAKE_STATE_LABEL: Record<XrayStakeAccount["state"], string> = {
  active: "Active, earning",
  activating: "Activating",
  deactivating: "Cooling down",
  inactive: "Inactive",
};

function stakeRight(row: XrayStakeAccount): string {
  const amount = fmtSol(row.lamports / 1e9);
  if (row.lockup) return `${amount} · Locked${row.epochReadyAt ? ` until epoch ${row.epochReadyAt}` : row.lockupUntil ? ` until ${fmtDate(row.lockupUntil * 1000)}` : ""}`;
  if (row.state === "deactivating") return `${amount} · Cooling down${row.epochReadyAt ? `, ready epoch ${row.epochReadyAt}` : ""}`;
  if (row.state === "inactive" && row.withdrawer !== row.staker && !row.withdrawable) return `${amount} · Inactive · another wallet withdraws`;
  return `${amount} · ${STAKE_STATE_LABEL[row.state]}`;
}

/**
 * Forgotten stake + Marinade unstake tickets. Found money: never graded. Withdraw only for inactive, unlocked stake
 * this wallet withdraws; Claim only for a claimable ticket. Active / activating / cooling-down stake is info only.
 */
function FoundMoneyCard({
  stakeRows,
  tickets,
  foundSol,
  withdrawFor,
  claimFor,
  readOnly,
  handled,
  onAct,
  allActions,
}: {
  stakeRows: XrayStakeAccount[];
  tickets: XrayUnstakeTicket[];
  foundSol: number;
  withdrawFor: (row: XrayStakeAccount) => XrayAction | null;
  claimFor: (row: XrayUnstakeTicket) => XrayAction | null;
  readOnly: boolean;
  handled: Set<string>;
  onAct: (actions: XrayAction[]) => void;
  allActions: XrayAction[];
}) {
  const rows: Row[] = [
    ...stakeRows.map((row) => {
      const action = withdrawFor(row);
      return {
        key: row.address,
        left: `Stake ${truncateAddress(row.address)}`,
        right: stakeRight(row),
        action: action ? <RowButton done={handled.has(row.address)} onClick={() => onAct([action])} label="Withdraw" doneLabel="Withdrawn" /> : null,
      };
    }),
    ...tickets.map((row) => {
      const action = claimFor(row);
      return {
        key: row.address,
        left: "Marinade unstake ticket",
        right: `${fmtSol(row.lamports / 1e9)} · ${row.claimable ? "Ready to claim" : `Ready from epoch ${row.readyEpoch}`}`,
        action: action ? <RowButton done={handled.has(row.address)} onClick={() => onAct([action])} label="Claim" doneLabel="Claimed" /> : null,
      };
    }),
  ];
  const ready = foundSol > 0;
  const left = allActions.filter((a) => !handled.has(a.account));
  return (
    <CheckCard
      icon={Coins}
      title="Forgotten stake & tickets"
      severity={ready ? "info" : "ok"}
      status={ready ? `${fmtSol(foundSol)} found` : "Nothing to withdraw yet"}
      summary={ready ? `Found ${fmtSol(foundSol)} you can withdraw or claim back to this wallet.` : "Stake and unstake tickets for this wallet. Nothing is ready to withdraw yet."}
      detail="Withdraw only works on stake that is fully inactive. Active stake keeps earning and is never touched."
      showDetail
      rows={rows}
      footer={
        ready ? (
          readOnly ? (
            <p className="mt-3 text-xs text-muted">Connect this wallet to withdraw or claim.</p>
          ) : left.length > 1 ? (
            <button
              type="button"
              onClick={() => onAct(left)}
              className="mt-3 flex h-10 w-full items-center justify-center rounded-control border border-accent/50 bg-accent/10 text-sm font-semibold text-fg hover:bg-accent/20"
            >
              Withdraw and claim all ({left.length})
            </button>
          ) : null
        ) : null
      }
    />
  );
}

function CheckCard({
  icon: Icon,
  title,
  severity,
  status,
  summary,
  detail,
  rows,
  footer,
  showDetail,
}: {
  icon: typeof KeyRound;
  title: string;
  severity: Severity;
  status: string;
  summary: string;
  detail: string;
  rows: Row[];
  footer?: ReactNode;
  showDetail?: boolean;
}) {
  // Green is a muted status seal only; warnings keep their loud shared colours.
  const color = severity === "ok" ? "#8fbf7f" : SEVERITY_COLOR[severity];
  const shown = rows.slice(0, 5);
  return (
    <article className="xray-plaque relative overflow-hidden rounded-card p-5 sm:p-6" style={severity === "ok" ? undefined : { boxShadow: `inset 3px 0 0 ${color}, inset 0 0 0 1px #080604, inset 0 0 0 2px rgb(224 184 106 / 0.18)` }}>
      <div className="flex items-start gap-4">
        <span className="xray-medallion grid size-11 shrink-0 place-items-center">
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <h3 className="min-w-0 text-base font-semibold tracking-tight">{title}</h3>
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold"
              style={{ color, background: `${color}18`, boxShadow: `inset 0 0 0 1px ${color}40` }}
            >
              {severity === "ok" ? <Check className="size-3.5" aria-hidden /> : null}
              {status}
            </span>
          </div>
          <p className="mt-1 text-sm text-fg/85">{summary}</p>
          {severity !== "ok" || showDetail ? <p className="mt-1 text-xs leading-relaxed text-muted">{detail}</p> : null}
        </div>
      </div>
      {shown.length ? (
        <ul className="mt-4 divide-y divide-white/[0.06] xray-ledger-tile rounded-xl">
          {shown.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2.5 text-sm">
              {/* Plain text only: spam names can carry phishing links, so they are never rendered as links. */}
              <span className="max-w-full min-w-0 truncate font-medium text-fg/90">{row.left}</span>
              <span className="flex min-w-0 items-center gap-2">
                <span className="font-mono text-xs [overflow-wrap:anywhere] text-muted">{row.right}</span>
                {row.action ?? null}
              </span>
            </li>
          ))}
          {rows.length > shown.length ? <li className="px-3.5 py-2 text-xs text-muted">+{rows.length - shown.length} more</li> : null}
        </ul>
      ) : null}
      {footer ?? null}
    </article>
  );
}

/** A Wallet stats tile. Tapping it opens a short, read-only review of that stat. */
function Stat({ kind, label, value, sub, onOpen }: { kind: StatKind; label: string; value: string; sub: string; onOpen: (kind: StatKind) => void }) {
  return <StatButton label={label} value={value} sub={sub} onOpen={() => onOpen(kind)} />;
}


/** After a scan finds spam or empty accounts: connect a wallet to clean it up. The scan itself stays read-only. */
function BurnCta({ headingId = "xray-burn-cta" }: { headingId?: string }) {
  const [links, setLinks] = useState<{ phantom: string; solflare: string } | null>(null);
  // Telegram mode: only SolPortal's own in-app cleanup, not the outside-wallet Incinerator.
  const show = useVisibility();
  useEffect(() => {
    const origin = window.location.origin;
    const target = (w: string) => `${origin}/burn?connect=${w}`;
    const w = window as unknown as { phantom?: unknown; solflare?: unknown };
    const mobile = isMobileBrowser(navigator.userAgent, navigator.maxTouchPoints ?? 0);
    // On a phone with no wallet injected, open /burn inside the wallet app's browser.
    const phantomApp = walletBrowseLinks(target("phantom"), origin).phantom;
    const solflareApp = walletBrowseLinks(target("solflare"), origin).solflare;
    setLinks({
      phantom: mobile && !w.phantom ? phantomApp : target("phantom"),
      solflare: mobile && !w.solflare ? solflareApp : target("solflare"),
    });
  }, []);
  return (
    <section className="xray-glass rounded-card border border-[#e0b86a]/45 p-5 sm:p-6" aria-labelledby={headingId}>
      <h3 id={headingId} className="text-lg font-bold tracking-tight">
        Connect wallet to burn
      </h3>
      <p className="mt-1 text-sm font-medium text-fg/85">
        Burn the spam and close empty accounts to get your rent SOL back. Your wallet asks you to approve every transaction.
      </p>
      <div className="mt-4 grid gap-2">
        <a href="/" className="flex h-12 items-center justify-center rounded-control bg-accent text-base font-bold text-on-accent">
          SolPortal
        </a>
        {show.externalIncinerator ? (
        <div className="grid grid-cols-2 gap-2">
          <a
            href={links?.phantom ?? "/burn?connect=phantom"}
            className="flex h-12 items-center justify-center rounded-control border border-[#e0b86a]/70 text-base font-bold text-[#f3d48f]"
          >
            Phantom
          </a>
          <a
            href={links?.solflare ?? "/burn?connect=solflare"}
            className="flex h-12 items-center justify-center rounded-control border border-[#e0b86a]/70 text-base font-bold text-[#f3d48f]"
          >
            Solflare
          </a>
        </div>
        ) : null}
      </div>
    </section>
  );
}
