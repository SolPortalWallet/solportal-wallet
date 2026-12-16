// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef, useState } from "react";
import { dragonVideoAllowed } from "@/components/vela/dragon-video-rules";

/**
 * The same realistic dragon as the website (Joe, 2026-12-15), on the X-ray
 * landing and graded result. Poster-safe: the real first frame sits under
 * the video and the video is visible only once it is actually playing, so
 * autoplay refusal (Low Power, Telegram WebView) leaves the poster, never a
 * black box or controls. Reduced motion or Data Saver never fetches the MP4.
 * Paused offscreen and in a hidden tab. Decorative only and loaded async, so
 * the form is usable while the poster shows and a scan is never delayed.
 * The landing variant keeps its reserved frame even if the poster fails, so
 * the form never jumps; the result variant keeps its card margins.
 */
export function DragonVideo({ variant = "result" }: { variant?: "result" | "landing" }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let saveData = false;
    try {
      saveData = Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
    } catch {
      saveData = false;
    }
    if (!dragonVideoAllowed(reduced, saveData)) return;

    let inView = false;
    let dead = false;
    const play = () => {
      if (dead || !inView || document.hidden) return;
      if (!video.src) video.src = "/brand/dragon-hero.mp4";
      // Rejection leaves playing=false, so the poster stays.
      void video.play().catch(() => {});
    };
    const onPlaying = () => setPlaying(true);
    const onError = () => {
      dead = true;
      setPlaying(false);
    };
    const onVisibility = () => (document.hidden ? video.pause() : play());
    video.addEventListener("playing", onPlaying);
    video.addEventListener("error", onError);
    document.addEventListener("visibilitychange", onVisibility);

    let observer: IntersectionObserver | null = null;
    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            inView = entry.isIntersecting;
            if (inView) play();
            else video.pause();
          }
        },
        { rootMargin: "120px 0px" },
      );
      observer.observe(video);
    } else {
      inView = true;
      play();
    }
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("error", onError);
      video.pause();
    };
  }, []);

  if (posterFailed && variant === "result") return null;
  return (
    <div
      className={
        variant === "landing"
          ? "relative mx-auto aspect-[700/368] w-full max-w-[340px] overflow-hidden rounded-[1.75rem] bg-[#070504] shadow-[0_18px_50px_-12px_rgba(232,190,110,0.6)] ring-1 ring-accent/40 sm:max-w-[440px]"
          : "relative -mx-6 -mt-6 mb-5 aspect-[700/368] overflow-hidden bg-[#070504]"
      }
      aria-hidden
    >
      {!posterFailed ? (
        <img
          src="/brand/dragon-hero-poster.svg"
          alt=""
          width={700}
          height={368}
          decoding="async"
          onError={() => setPosterFailed(true)}
          ref={(node) => {
            if (node?.complete && node.currentSrc && node.naturalWidth === 0) setPosterFailed(true);
          }}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
      <video
        ref={ref}
        muted
        loop
        playsInline
        preload="none"
        disablePictureInPicture
        tabIndex={-1}
        className={`pointer-events-none absolute inset-0 size-full object-cover transition-opacity duration-500 ${playing ? "opacity-100" : "opacity-0"}`}
      />
      {variant === "result" ? <span className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#0e0d0c] to-transparent" /> : null}
    </div>
  );
}
