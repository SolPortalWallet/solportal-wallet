// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { ChevronRight, ShieldCheck, X } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { useVisibility } from "@/lib/telegram/mode";
import { BrandBadge } from "@/components/vela/ui";
import { TON_SAFETY_BANNER, tonBannersForState, type TonBannerDestination } from "@/lib/telegram/banners";
import type { TonWalletState } from "@/lib/telegram/mode";
import { destinationForTarget } from "@/lib/vela/xchain-targets";
import { IconTile } from "@/components/vela/more-ui";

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

function useHomeBanners(): Banner[] {
  return [
    {
      id: "incinerate",
      kicker: "1 tap",
      title: "Turn dead coins into SOL",
      body: "Burn dust, close accounts. No dApp.",
      cta: "Clean up",
      image: "/banners/incinerate.webp",
      go: () =>
        document
          .getElementById("incinerator")
          ?.scrollIntoView({ behavior: "smooth", block: "start" }),
    },
    {
      id: "xray",
      kicker: "Free scan",
      title: "X-ray any wallet",
      body: "See dust, spam and locked SOL.",
      cta: "Open X-ray",
      image: "/banners/xray.webp",
      go: () => window.location.assign("/xray"),
    },
    {
      id: "token-check",
      kicker: "Before you swap",
      title: "Check any token",
      body: "Spot rugs and risky mints first.",
      cta: "Open Token Check",
      image: "/banners/token-check.webp",
      go: () => window.location.assign("/token-check"),
    },
  ];
}

function useBanners(): Banner[] {
  const setMore = useVela((state) => state.setMore);
  const setTab = useVela((state) => state.setTab);
  return [
    {
      id: "buy",
      kicker: "Buy",
      title: "Buy SOL from $20",
      body: "Pick $20, $25 or $50.",
      cta: "Buy SOL",
      image: "/banners/buy.webp",
      go: () => setMore("buy"),
    },
    {
      id: "market",
      kicker: "New",
      title: "Market tab, live memecoins",
      body: "New pools with mint and freeze checks.",
      cta: "Open Market",
      image: "/banners/market.webp",
      go: () => setTab("market"),
    },
    {
      id: "stake",
      kicker: "Earn",
      title: "Stake SOL",
      body: "JitoSOL, mSOL or bSOL in a few taps.",
      cta: "Start staking",
      image: "/banners/stake.webp",
      go: () => setMore("stake"),
    },
    {
      id: "watch",
      kicker: "Track",
      title: "Track any wallet",
      body: "See live holdings for any address.",
      cta: "Watch a wallet",
      image: "/banners/track.webp",
      go: () => setMore("watch"),
    },
  ];
}

/** Home banners for both Mainnet and Playground. The Daily rewards banner was removed (Dec 2026). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function HomeBanners(_props: { mainnet?: boolean } = {}) {
  const banners = useHomeBanners();
  const visibility = useVisibility();
  // Promo banners point at Solana cleanup, X-ray and Token Check: never inside Telegram, wherever
  // a caller mounts them.
  if (!visibility.homeBanners) return null;
  return (
    <BannerCarousel
      banners={banners}
      storageKey="solportal-home-banners-dismissed"
      className="-mx-5 mt-6"
      autoAdvance
    />
  );
}

export function ExploreBanners() {
  const banners = useBanners();
  const visibility = useVisibility();
  if (!visibility.homeBanners) return null;
  return <BannerCarousel banners={banners} storageKey={DISMISS_KEY} className="mt-4" />;
}

/**
 * Telegram Home highlights: the same engraved carousel as the web, with TON-first slides only
 * (lib/telegram/banners.ts pins the copy and destinations). Ready wallets only, so locked,
 * loading and private-key states draw nothing here. Dismissal is its own session key, separate
 * from the web banners. The small keys line stays under it and opens Recovery & security.
 */
export function TonHomeBanners({ state, onReceive }: { state: TonWalletState; onReceive: () => void }) {
  const visibility = useVisibility();
  const setTab = useVela((s) => s.setTab);
  const setMore = useVela((s) => s.setMore);
  const openXchain = useVela((s) => s.openXchain);
  const slides = tonBannersForState(state);
  if (!visibility.tonHomeBanners || slides.length === 0) return null;
  const go: Record<TonBannerDestination, () => void> = {
    "ton-receive": onReceive,
    // The same native-TON destination Assets opens; caps and guards live in that panel.
    "sol-to-ton": () => openXchain(destinationForTarget("ton.ton"), "ton-home"),
    "ton-market": () => setTab("market"),
    security: () => setMore("security"),
  };
  return (
    <div data-testid="ton-home-banners">
      <BannerCarousel
        banners={slides.map((b) => ({ ...b, go: go[b.destination] }))}
        storageKey="solportal-telegram-ton-banners-dismissed"
        className="-mx-5 mt-5"
        autoAdvance
      />
      <button
        type="button"
        onClick={go[TON_SAFETY_BANNER.destination]}
        className="mt-3 flex min-h-12 w-full items-center gap-3 rounded-card border border-line bg-surface px-4 text-left active:bg-white/5"
        data-testid="ton-safety-banner"
      >
        <IconTile icon={ShieldCheck} tone="gold" art="security" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{TON_SAFETY_BANNER.title}</span>
          <span className="block truncate text-xs text-muted">{TON_SAFETY_BANNER.body}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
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
  storageKey,
  className,
  autoAdvance,
}: {
  banners: Banner[];
  storageKey: string;
  className: string;
  autoAdvance?: boolean;
}) {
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
    if (!autoAdvance || paused || hidden || banners.length < 2 || prefersReducedMotion()) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const el = track.current;
      if (!el) return;
      const card = el.firstElementChild as HTMLElement | null;
      const step = card ? card.offsetWidth + 12 : el.clientWidth;
      const current = Math.round(el.scrollLeft / step);
      scrollToSlide(current >= banners.length - 1 ? 0 : current + 1);
    }, AUTO_ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [autoAdvance, paused, hidden, banners.length]);

  if (hidden || banners.length === 0) return null;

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
    setIndex(Math.max(0, Math.min(banners.length - 1, Math.round(el.scrollLeft / step))));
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
        {banners.map((banner, i) => (
          <div
            key={banner.id}
            className="relative w-full shrink-0 snap-start"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${banners.length}`}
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
              aria-current={i === index ? "true" : undefined}
              className="group relative block aspect-[1000/558] min-h-[11.75rem] w-full overflow-hidden rounded-[1.5rem] bg-[#09090c] text-left ring-1 ring-[#e0b86a]/35 ring-inset focus-visible:ring-2 focus-visible:ring-[#f1d08e] focus-visible:outline-none"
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
      <div className="mt-3 grid grid-cols-[2.25rem_1fr_2.25rem] items-center px-5">
        <span aria-hidden />
        <div className="flex justify-center gap-1">
          {banners.length > 1
            ? banners.map((banner, i) => (
                <button
                  key={banner.id}
                  type="button"
                  aria-label={`Show highlight ${i + 1} of ${banners.length}`}
                  aria-current={i === index ? "true" : undefined}
                  onClick={() => {
                    pause();
                    resumeLater();
                    scrollToSlide(i);
                  }}
                  className="grid h-6 min-w-6 place-items-center"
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
          className="grid size-9 place-items-center justify-self-end rounded-full bg-black/70 text-white/90 ring-1 ring-[#e0b86a]/35"
        >
          <X className="size-4" />
        </button>
      </div>
    </section>
  );
}
