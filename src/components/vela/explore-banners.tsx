// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { useVisibility } from "@/lib/telegram/mode";
import { BrandBadge } from "@/components/vela/ui";
import { tonBannersForState, type TonBannerDestination } from "@/lib/telegram/banners";
import type { TonWalletState } from "@/lib/telegram/mode";
import { destinationForTarget } from "@/lib/vela/xchain-targets";
import { PRACTICE_TOKEN_CHECK_USDC, PRACTICE_XRAY } from "@/lib/vela/practice-pitch";
import { useWalletNetwork } from "@/lib/vela/network";

const DISMISS_KEY = "solportal-explore-banners-dismissed";

type Banner = {
  id: string;
  kicker: string;
  title: string;
  body: string;
  cta: string;
  image: string;
  go: () => void;
};

function useHomeBanners(practice = false): Banner[] {
  const setMore = useVela((state) => state.setMore);
  return [
    {
      // Joe 2027-01-02: Designer 3 Solomon staking banner replaces the
      // Incinerator slide on Home, same first slot (Explore keeps its
      // Incinerator slide; the Incinerator page and More doors stay).
      // Same door as the More Staking card: MoreView resolves the mainnet
      // page vs the simulated Practice page by network.
      id: "staking",
      kicker: "STAKING",
      title: "Stake your SOL.",
      body: "JitoSOL · mSOL · JupSOL — right in your wallet.",
      cta: "Open Staking",
      image: "/banners/staking-solomon.svg",
      go: () => setMore("stake"),
    },
    {
      id: "xray",
      kicker: "Free scan",
      title: "X-ray any wallet",
      body: "See dust, spam and locked SOL.",
      cta: "Open X-ray",
      image: "/banners/xray-dragon.svg",
      go: () => window.location.assign(practice ? PRACTICE_XRAY : "/xray"),
    },
    {
      // Joe 2027-01-02: mail banner replaces Token Check on Home (Explore
      // keeps Token Check). Same 1000x558 slide/art size as the others.
      id: "claim-links-mail",
      kicker: "Claim Links",
      title: "Seal it. DM it. Take it back.",
      body: "SOL · ETH · BNB · BTC · GRAM",
      cta: "Open Claim Links",
      image: "/banners/claim-links-mail.svg",
      // Practice opens the simulated in-app claim page, never the mainnet
      // sender (that route ignores any practice search param).
      go: practice ? () => setMore("claim-links") : () => window.location.assign("/claim-links"),
    },
  ];
}

function useBanners(practice = false): Banner[] {
  const setTab = useVela((state) => state.setTab);
  // Tools first (Joe, 2026-12-14). Buy SOL is not live on mainnet, so it
  // does not headline Explore with a test-mode amount.
  return [
    { id: "xray", kicker: "Free scan", title: "X-ray any wallet", body: "See dust, spam and locked SOL.", cta: "Open X-ray", image: "/banners/xray-dragon.svg", go: () => window.location.assign(practice ? PRACTICE_XRAY : "/xray") },
    { id: "token-check", kicker: "Before you swap", title: "Check any token", body: "See the Trap Map first.", cta: "Open Token Check", image: "/banners/token-check.webp", go: () => window.location.assign(practice ? PRACTICE_TOKEN_CHECK_USDC : "/token-check") },
    { id: "incinerate", kicker: "1 tap", title: "Turn dead coins into SOL", body: "Burn dust, close accounts.", cta: "Clean up", image: "/banners/incinerate.webp", go: () => { setTab("home"); window.setTimeout(() => document.getElementById("incinerator")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80); } },
    { id: "solomon-pass", kicker: "Solomon Pass", title: "Earn the Bronze badge.", body: "Enabled · earn/free-burn proof checking.", cta: "See tiers", image: "/solomon-pass.svg", go: () => window.location.assign("/solomon-pass") },
  ];
}

/** Home banners for both Mainnet and Playground. The Daily rewards banner was removed (Dec 2026). */
export function HomeBanners(props: { mainnet?: boolean; practice?: boolean; leadingSlide?: ReactNode } = {}) {
  const banners = useHomeBanners(props.practice === true);
  const visibility = useVisibility();
  // Promo banners point at Solana staking, X-ray and Claim Links: never inside Telegram, wherever
  // a caller mounts them.
  if (!visibility.homeBanners) return null;
  return (
    <BannerCarousel
      banners={banners}
      leadingSlide={props.leadingSlide}
      storageKey="solportal-home-banners-dismissed"
      className="-mx-5 mt-6"
      autoAdvance
    />
  );
}

export function ExploreBanners() {
  const net = useWalletNetwork();
  const banners = useBanners(net.ready && net.network === "sandbox");
  const visibility = useVisibility();
  if (!visibility.homeBanners) return null;
  return <BannerCarousel banners={banners} storageKey={DISMISS_KEY} className="mt-5" compact />;
}

/**
 * Telegram Home highlights: the same engraved carousel as the web, with TON-first slides only
 * (lib/telegram/banners.ts pins the copy and destinations). Ready wallets only, so locked,
 * loading and private-key states draw nothing here. Dismissal is its own session key, separate
 * from the web banners. Recovery & security lives in More, not on the TON front page.
 */
export function TonHomeBanners({ state, onReceive }: { state: TonWalletState; onReceive: () => void }) {
  const visibility = useVisibility();
  const setTab = useVela((s) => s.setTab);
  const openXchain = useVela((s) => s.openXchain);
  const slides = tonBannersForState(state);
  if (!visibility.tonHomeBanners || slides.length === 0) return null;
  const go: Record<TonBannerDestination, () => void> = {
    "ton-receive": onReceive,
    // The same native-TON destination Assets opens; caps and guards live in that panel.
    "sol-to-ton": () => openXchain(destinationForTarget("ton.ton"), "ton-home"),
    "ton-market": () => setTab("market"),
  };
  return (
    <div data-testid="ton-home-banners">
      <BannerCarousel
        banners={slides.map((b) => ({ ...b, go: go[b.destination] }))}
        storageKey="solportal-telegram-ton-banners-dismissed"
        className="-mx-5 mt-5"
        autoAdvance
      />
    </div>
  );
}

const AUTO_ADVANCE_MS = 5000;
/** After a touch, wait this long with no interaction before auto-advance resumes. */
const RESUME_AFTER_TOUCH_MS = 9000;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Slide art, failing soft like the engraved tiles: if the picture cannot load (seen in
 * Telegram's WebView), the dark card, gradient and words stay, with no broken-image mark.
 * The ref check catches a failure before hydration attached onError.
 */
function BannerImage({ src, first }: { src: string; first: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      width={1000}
      height={558}
      loading={first ? "eager" : "lazy"}
      fetchPriority={first ? "high" : "low"}
      decoding="async"
      onError={() => setFailed(true)}
      ref={(node) => {
        if (node?.complete && node.currentSrc && node.naturalWidth === 0) setFailed(true);
      }}
      className="pointer-events-none absolute inset-0 size-full object-cover object-right transition-transform duration-500 group-active:scale-[1.015]"
    />
  );
}

function BannerCarousel({
  banners,
  leadingSlide,
  storageKey,
  className,
  autoAdvance,
  compact,
}: {
  banners: Banner[];
  /**
   * Optional first slide rendered as-is (Practice Claim Links banner, Joe
   * 2026-12-22): grouped with the other banners instead of standalone, while
   * its art stays in its own lazy chunk. Absent = carousel unchanged.
   */
  leadingSlide?: ReactNode;
  storageKey: string;
  className: string;
  autoAdvance?: boolean;
  /** Explore only: shorter card, so coins are visible sooner. Home/Telegram unchanged. */
  compact?: boolean;
}) {
  const total = banners.length + (leadingSlide ? 1 : 0);
  const slideOffset = leadingSlide ? 1 : 0;
  const [paused, setPaused] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [index, setIndex] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const resumeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(storageKey) === "1") setHidden(true);
    } catch {
      /* storage unavailable */
    }
  }, [storageKey]);

  useEffect(() => () => window.clearTimeout(resumeTimer.current), []);

  const scrollToSlide = (next: number, smooth = true) => {
    const el = track.current;
    const card = el?.children[next] as HTMLElement | undefined;
    if (el && card)
      el.scrollTo({
        left: card.offsetLeft - el.offsetLeft - 20,
        behavior: smooth ? "smooth" : "auto",
      });
  };

  useEffect(() => {
    if (!autoAdvance || paused || hidden || total < 2 || prefersReducedMotion()) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const el = track.current;
      if (!el) return;
      const card = el.firstElementChild as HTMLElement | null;
      const step = card ? card.offsetWidth + 12 : el.clientWidth;
      const current = Math.round(el.scrollLeft / step);
      scrollToSlide(current >= total - 1 ? 0 : current + 1);
    }, AUTO_ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [autoAdvance, paused, hidden, total]);

  if (hidden || total === 0) return null;

  const pause = () => {
    setPaused(true);
    window.clearTimeout(resumeTimer.current);
  };
  const resumeLater = () => {
    window.clearTimeout(resumeTimer.current);
    resumeTimer.current = window.setTimeout(() => setPaused(false), RESUME_AFTER_TOUCH_MS);
  };

  const onScroll = () => {
    const el = track.current;
    if (!el) return;
    const card = el.firstElementChild as HTMLElement | null;
    const step = card ? card.offsetWidth + 12 : el.clientWidth;
    setIndex(Math.max(0, Math.min(total - 1, Math.round(el.scrollLeft / step))));
  };

  const dismiss = () => {
    setHidden(true);
    try {
      window.sessionStorage.setItem(storageKey, "1");
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <section
      className={`relative ${className}`}
      aria-roledescription="carousel"
      aria-label="Highlights"
    >
      <div
        ref={track}
        onScroll={onScroll}
        onPointerDown={pause}
        onTouchStart={pause}
        onPointerUp={resumeLater}
        onTouchEnd={resumeLater}
        onPointerCancel={resumeLater}
        className="-my-4 flex snap-x snap-mandatory scroll-px-5 gap-3 overflow-x-auto px-5 py-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {leadingSlide ? (
          <div
            className="relative w-full shrink-0 snap-start"
            aria-roledescription="slide"
            aria-label={`1 of ${total}`}
          >
            <span aria-hidden className="banner-glow pointer-events-none absolute inset-0 rounded-[1.5rem]" />
            {leadingSlide}
          </div>
        ) : null}
        {banners.map((banner, i) => (
          <div
            key={banner.id}
            className="relative w-full shrink-0 snap-start"
            aria-roledescription="slide"
            aria-label={`${i + slideOffset + 1} of ${total}`}
          >
            {/* Soft gold halo outside the card; only its opacity animates. */}
            <span
              aria-hidden
              className="banner-glow pointer-events-none absolute inset-0 rounded-[1.5rem]"
              style={{ animationDelay: `${-i * 1.1}s` }}
            />
            <button
              type="button"
              onClick={banner.go}
              aria-label={`${banner.title}. ${banner.body} ${banner.cta}`}
              aria-current={i + slideOffset === index ? "true" : undefined}
              className={`group relative block ${compact ? "h-[9.25rem]" : "aspect-[1000/558] min-h-[11.75rem]"} w-full overflow-hidden rounded-[1.5rem] bg-[#09090c] text-left ring-1 ring-[#e0b86a]/35 ring-inset focus-visible:ring-2 focus-visible:ring-[#f1d08e] focus-visible:outline-none`}
            >
              <BannerImage key={banner.image} src={banner.image} first={i === 0} />
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    "linear-gradient(90deg, rgb(7 7 9 / 0.94) 0%, rgb(7 7 9 / 0.86) 34%, rgb(7 7 9 / 0.45) 52%, transparent 66%)",
                }}
              />
              <span
                aria-hidden
                className="banner-sheen pointer-events-none absolute inset-0"
                style={{ animationDelay: `${1.2 + i * 0.9}s` }}
              />
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-[#f1d08e]/70 to-transparent"
              />
              <BrandBadge className="absolute top-3 right-3 z-10 rounded-full bg-black/55 py-1 pr-2.5 pl-1 backdrop-blur-sm" logoClassName="size-7" label />
              <span className="relative z-10 flex h-full w-[60%] flex-col justify-center gap-1 py-4 pr-1 pl-5">
                <span className="font-mono text-[11px] leading-none font-bold tracking-[0.18em] text-[#e9c47c] uppercase">
                  {banner.kicker}
                </span>
                <span className="mt-1 block text-[22px] leading-[1.12] font-extrabold tracking-tight text-balance text-white [text-shadow:0_2px_10px_rgb(0_0_0/0.75)]">
                  {banner.title}
                </span>
                <span className="block text-[16px] leading-snug font-medium text-pretty text-[#f6ead2] [text-shadow:0_1px_8px_rgb(0_0_0/0.7)]">
                  {banner.body}
                </span>
              </span>
            </button>
          </div>
        ))}
      </div>
      <div className={`${compact ? "mt-1" : "mt-3"} grid grid-cols-[2.25rem_1fr_2.25rem] items-center px-5`}>
        <span aria-hidden />
        <div className="flex justify-center gap-1">
          {total > 1
            ? Array.from({ length: total }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`Show highlight ${i + 1} of ${total}`}
                  aria-current={i === index ? "true" : undefined}
                  onClick={() => {
                    pause();
                    resumeLater();
                    scrollToSlide(i);
                  }}
                  className={`grid ${compact ? "h-11 min-w-8" : "h-6 min-w-6"} place-items-center`}
                >
                  <span
                    className={`block h-2 rounded-full transition-all duration-300 ${i === index ? "w-6 bg-[#e0b86a] shadow-[0_0_8px_rgb(224_184_106/0.6)]" : "w-2 bg-white/25"}`}
                  />
                </button>
              ))
            : null}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide highlights"
          className={`grid ${compact ? "size-11" : "size-9"} place-items-center justify-self-end rounded-full bg-black/70 text-white/90 ring-1 ring-[#e0b86a]/35`}
        >
          <X className="size-4" />
        </button>
      </div>
    </section>
  );
}
