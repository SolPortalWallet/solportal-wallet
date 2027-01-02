// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState } from "react";
import { BadgeCheck, Coins, KeyRound, ShieldAlert, Star, Link2 } from "lucide-react";
import { Overlay } from "@/components/vela/ui";
import { SectionHeader } from "@/components/vela/explore-ui";

type Tip = { icon: typeof KeyRound; title: string; body: string };

const TIPS: Tip[] = [
  {
    icon: KeyRound,
    title: "Keep your recovery phrase offline",
    body: "Write the 12 words on paper and store them somewhere safe. No screenshots, photos, notes apps or cloud drives.",
  },
  {
    icon: ShieldAlert,
    title: "Never share your phrase",
    body: "SolPortal and its support will never ask for it. Any site, DM or “support agent” asking for your phrase is a scam.",
  },
  {
    icon: BadgeCheck,
    title: "Check the mint and freeze badges",
    body: "In Market, “Mint revoked” means no one can print more supply and “Freeze revoked” means your tokens can’t be locked. “Mint on” or “Freeze on” plus thin liquidity are classic rug-pull signs.",
  },
  {
    icon: Coins,
    title: "Keep a little SOL for fees",
    body: "Every Solana transaction pays a small network fee in SOL, plus a one-time deposit when you receive a new token. Keep some SOL so you’re never stuck.",
  },
  {
    icon: Link2,
    title: "Open apps from Explore",
    body: "Fake airdrop sites copy real apps. Open apps from Discover and check the address bar before you approve anything.",
  },
  {
    icon: Star,
    title: "Use the watchlist",
    body: "Tap the star on any coin to follow it in Market and Explore without buying. Watch first, decide later.",
  },
];

const SECTIONS: { title: string; tips: Tip[] }[] = [
  { title: "Stay safe", tips: TIPS.slice(0, 3) },
  { title: "Use SolPortal smart", tips: TIPS.slice(3) },
];

const BANNER = "/banners/learn.webp";

export function LearnCard() {
  const [open, setOpen] = useState(false);
  const [artFailed, setArtFailed] = useState(false);
  return (
    <section className="mt-7 px-5">
      <SectionHeader title="Learn" />
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`SolPortal guide: Protect and grow your crypto. ${TIPS.length} quick tips, 2 minute read.`}
        className="group relative mt-2 block aspect-[1000/558] min-h-[11.75rem] w-full overflow-hidden rounded-[1.5rem] bg-[radial-gradient(120%_90%_at_100%_0%,rgb(224_184_106/0.28),transparent_60%),linear-gradient(160deg,#241c10,#14110c_55%,#0f0f11)] text-left ring-1 ring-[#e0b86a]/35 ring-inset focus-visible:ring-2 focus-visible:ring-[#f1d08e] focus-visible:outline-none"
      >
        {artFailed ? null : (
          <img
            src={BANNER}
            alt=""
            aria-hidden
            draggable={false}
            width={1000}
            height={558}
            loading="lazy"
            decoding="async"
            onError={() => setArtFailed(true)}
            ref={(node) => {
              if (node?.complete && node.currentSrc && node.naturalWidth === 0) setArtFailed(true);
            }}
            className="pointer-events-none absolute inset-0 size-full object-cover object-right transition-transform duration-500 group-active:scale-[1.015]"
          />
        )}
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
          className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-[#f1d08e]/70 to-transparent"
        />
        <span className="relative z-10 flex h-full w-[62%] flex-col justify-center gap-1 py-4 pr-1 pl-5">
          <span className="font-mono text-[11px] leading-none font-bold tracking-[0.18em] text-[#e9c47c] uppercase">
            SolPortal guide
          </span>
          <span className="mt-1 block text-[22px] leading-[1.12] font-extrabold tracking-tight text-balance text-white [text-shadow:0_2px_10px_rgb(0_0_0/0.75)]">
            Protect and grow your crypto
          </span>
          <span className="mt-1 inline-flex w-fit items-center gap-1.5 rounded-full bg-[#e0b86a] px-3 py-1 text-[13px] font-bold text-[#1a1408]">
            {TIPS.length} tips · 2 min read
          </span>
        </span>
      </button>
      {open ? <LearnGuide onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/** The SolPortal guide sheet: shared by the Explore Learn card and the More tab. */
export function LearnGuide({ onClose }: { onClose: () => void }) {
  let n = 0;
  return (
    <Overlay label="SolPortal guide" onClose={onClose}>
      <div className="relative -mx-5 -mt-1 aspect-[1000/440] overflow-hidden bg-[#09090c]">
        <img
          src={BANNER}
          alt=""
          aria-hidden
          draggable={false}
          width={1000}
          height={558}
          decoding="async"
          className="absolute inset-0 size-full object-cover object-right"
        />
        <span
          aria-hidden
          className="absolute inset-0"
          style={{ background: "linear-gradient(90deg, rgb(7 7 9 / 0.92) 0%, rgb(7 7 9 / 0.7) 45%, transparent 75%), linear-gradient(0deg, #141318 0%, transparent 35%)" }}
        />
        <div className="relative z-10 flex h-full max-w-[64%] flex-col justify-center px-5">
          <p className="font-mono text-[11px] font-bold tracking-[0.18em] text-[#e9c47c] uppercase">SolPortal guide</p>
          <h2 className="mt-1 text-[26px] leading-[1.1] font-extrabold tracking-tight text-balance text-white">
            Protect and grow your crypto
          </h2>
        </div>
      </div>
      {SECTIONS.map((section) => (
        <section key={section.title} className="mt-5">
          <h3 className="font-mono text-[12px] font-bold tracking-[0.16em] text-[#e9c47c] uppercase">{section.title}</h3>
          <ol className="mt-2 space-y-2.5">
            {section.tips.map((tip) => {
              n += 1;
              const Icon = tip.icon;
              return (
                <li key={tip.title} className="flex gap-3.5 rounded-control border border-[#e0b86a]/20 bg-[#1e1c22] p-4">
                  <span className="relative grid size-11 shrink-0 place-items-center rounded-full bg-[#e0b86a]/15 text-[#e9c47c] ring-1 ring-[#e0b86a]/40">
                    <Icon className="size-5" aria-hidden />
                    <span className="absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-[#e0b86a] text-[11px] font-extrabold text-[#1a1408]">
                      {n}
                    </span>
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[16px] leading-snug font-bold text-white">{tip.title}</span>
                    <span className="mt-1 block text-[15px] leading-relaxed text-fg/80">{tip.body}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <button
        type="button"
        onClick={onClose}
        className="mt-6 h-12 w-full rounded-full bg-[#e0b86a] text-[16px] font-bold text-[#1a1408] active:scale-[0.99]"
      >
        Got it
      </button>
    </Overlay>
  );
}
