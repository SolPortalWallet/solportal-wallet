// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useVela } from "@/lib/vela/store";
import { imageRetryDelayMs, imageRetrySrc } from "@/lib/vela/image-retry";

type IconType = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

/** Soft tile colors. Each is a background + foreground pair for a rounded-square icon. */
const TONES = {
  gold: "bg-[#e0b86a]/15 text-[#e0b86a]",
  emerald: "bg-emerald-400/15 text-emerald-300",
  sky: "bg-sky-400/15 text-sky-300",
  rose: "bg-rose-400/15 text-rose-300",
  amber: "bg-amber-400/15 text-amber-300",
  cyan: "bg-cyan-400/15 text-cyan-300",
  blue: "bg-blue-400/15 text-blue-300",
  orange: "bg-orange-400/15 text-orange-300",
  lime: "bg-lime-400/15 text-lime-300",
  teal: "bg-teal-400/15 text-teal-300",
  slate: "bg-slate-300/12 text-slate-300",
  red: "bg-danger/15 text-danger",
} as const;

export type Tone = keyof typeof TONES;

export function IconTile({ icon: Icon, tone, size = "md", art }: { icon: IconType; tone: Tone; size?: "md" | "lg"; art?: string }) {
  if (art) {
    const src = `/more-art/${art.includes(".") ? art : `${art}.webp`}`;
    // Keyed by src: a different picture starts fresh, even if the last one failed to load.
    return <ArtTile key={src} src={src} icon={Icon} tone={tone} size={size} />;
  }
  const dims = size === "lg" ? "size-12 rounded-2xl" : "size-8 rounded-[10px]";
  const glyph = size === "lg" ? "size-[22px]" : "size-[17px]";
  return (
    <span className={`grid ${dims} shrink-0 place-items-center ${TONES[tone]}`}>
      <Icon className={glyph} aria-hidden />
    </span>
  );
}


/**
 * One decoration picture with bounded retries (lib/vela/image-retry.ts): a single
 * WebView or service-worker failure is not permanent, a missing picture still fails
 * soft after two retries. `key` remounts the img per attempt so the browser really
 * asks again; the box never changes size, so nothing shifts.
 */
export function useRetryingImage(src: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [src]);
  const onError = () => {
    const delay = imageRetryDelayMs(attempt);
    if (delay === null) {
      setFailed(true);
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setAttempt((n) => n + 1), delay);
  };
  return { src: src ? imageRetrySrc(src, attempt) : null, attempt, failed, onError };
}

/**
 * Engraved art tile. Decoration fails soft: if the picture cannot load (seen on device in
 * Telegram's WebView, where the same files had just loaded on the screen before), the row keeps
 * its Lucide icon in a tile the exact size of the art, instead of the browser's broken-image mark
 * or a layout shift. The ref check catches a load that already failed before hydration attached
 * onError; currentSrc keeps it from firing on a lazy picture the browser has not asked for yet.
 */
function ArtTile({ src, icon: Icon, tone, size }: { src: string; icon: IconType; tone: Tone; size: "md" | "lg" }) {
  const image = useRetryingImage(src);
  const failed = image.failed;
  const box = size === "lg" ? "size-14 rounded-2xl" : "size-10 rounded-xl";
  if (failed) {
    return (
      <span className={`grid ${box} shrink-0 place-items-center ${TONES[tone]}`}>
        <Icon className={size === "lg" ? "size-[22px]" : "size-[17px]"} aria-hidden />
      </span>
    );
  }
  return (
    <img
      key={image.attempt}
      src={image.src ?? src}
      alt=""
      aria-hidden
      width={size === "lg" ? 56 : 40}
      height={size === "lg" ? 56 : 40}
      // Eager, not lazy: these are 5 KB tiles, and a lazy picture below the fold can
      // report complete with no pixels in a WebView, which read as a failure and left
      // the Assets row a plain glyph while the same art loaded on visible screens.
      loading="eager"
      decoding="async"
      draggable={false}
      onError={image.onError}
      ref={(node) => {
        if (node?.complete && node.currentSrc && node.naturalWidth === 0) image.onError();
      }}
      className={`${box} shrink-0 object-cover shadow-[0_2px_10px_rgba(224,184,106,0.18)]`}
    />
  );
}

/** Sticky back bar shared by every More sub-page. */
export function PageBar({ title, right, onBack, backDisabled = false }: { title: string; right?: ReactNode; onBack?: () => void; backDisabled?: boolean }) {
  // Back lands Home at the top, like every flow Cancel (Joe, 2026-12-22);
  // a page passes onBack only for a sub-step back inside its own flow, and
  // backDisabled while signing/submitting so Back can never fake-cancel.
  const cancelToHome = useVela((state) => state.cancelToHome);
  return (
    <div className="sticky top-0 z-20 grid h-14 grid-cols-[3rem_1fr_3rem] items-center border-b border-line/60 bg-bg/85 px-2 backdrop-blur-md">
      <button
        type="button"
        aria-label="Back"
        onClick={onBack ?? cancelToHome}
        disabled={backDisabled}
        className="grid size-11 place-items-center rounded-full text-fg/90 active:bg-surface-2 disabled:opacity-40"
      >
        <ChevronLeft className="size-6" aria-hidden />
      </button>
      <h1 className="truncate text-center text-[17px] font-semibold tracking-tight">{title}</h1>
      <span className="flex justify-end">{right}</span>
    </div>
  );
}

/** Web More opts in per group; Telegram and every other caller keep the exact default rows. */
const SettingsEmphasis = createContext(false);

export function SettingsGroup({ title, emphasis = false, children }: { title: string; emphasis?: boolean; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className={`mb-2 px-1 font-mono text-[11px] tracking-[0.14em] uppercase ${emphasis ? "font-semibold text-[#e0b86a]" : "text-muted"}`}>{title}</h2>
      <ul className="overflow-hidden rounded-card border border-line/70 bg-surface/90">
        <SettingsEmphasis.Provider value={emphasis}>{children}</SettingsEmphasis.Provider>
      </ul>
    </section>
  );
}

export function SettingsRow({
  icon,
  tone,
  art,
  title,
  subtitle,
  subtitleWrap = false,
  value,
  onClick,
  danger,
  chevron = true,
}: {
  icon: IconType;
  tone: Tone;
  /** Image in /public/more-art: a bare name means .webp; include the extension for other art (e.g. .svg). */
  art?: string;
  title: string;
  subtitle?: string;
  /** Let a long warning subtitle wrap instead of truncating (armed destructive rows). */
  subtitleWrap?: boolean;
  value?: ReactNode;
  onClick: () => void;
  danger?: boolean;
  chevron?: boolean;
}) {
  const emphasis = useContext(SettingsEmphasis);
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onClick}
        className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors active:bg-surface-2"
      >
        <IconTile icon={icon} tone={tone} art={art} />
        <span className="min-w-0 flex-1">
          <span className={`block leading-tight ${emphasis ? "text-base font-semibold" : "text-[15px] font-medium"} ${danger ? "text-danger" : ""}`}>{title}</span>
          {subtitle ? <span aria-live={subtitleWrap ? "polite" : undefined} className={`mt-0.5 block text-xs ${emphasis ? "leading-snug font-medium text-fg/70" : subtitleWrap ? "leading-snug text-danger" : "truncate text-muted"}`}>{subtitle}</span> : null}
        </span>
        {value !== undefined && value !== null ? (
          <span className="max-w-[40%] shrink-0 truncate text-sm text-muted tabular-nums">{value}</span>
        ) : null}
        {chevron ? <ChevronRight className="size-4 shrink-0 text-muted/70" aria-hidden /> : null}
      </button>
      <span aria-hidden className="absolute right-0 bottom-0 left-[4.25rem] h-px bg-line/70 group-last:hidden" />
    </li>
  );
}
