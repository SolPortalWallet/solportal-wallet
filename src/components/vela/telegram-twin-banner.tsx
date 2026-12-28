// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Telegram visual twin of the Solana ECOSYSTEM banner (Joe-approved
 * 2026-12-27): real SolPortal emblem left, real Solomon full-bleed right,
 * engraved gold on black. GRAM/TON-first inside Telegram; Solana stays
 * secondary. Presentation only — no handlers, caps, or data.
 */
export function TelegramTwinBanner({ title, tagline, pill }: { title: string; tagline: string; pill: string }) {
  return (
    <div
      data-testid="telegram-twin-banner"
      className="relative h-[140px] overflow-hidden rounded-[24px] border border-[#e0b86a]/55 bg-[linear-gradient(180deg,#181209_0%,#100d08_58%,#0b0906_100%)] shadow-[inset_0_1px_0_rgba(240,205,132,0.25),inset_0_-1px_0_rgba(0,0,0,0.7)]"
    >
      <img
        src="/ecosystem-solomon.svg"
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none absolute top-0 right-0 h-full w-[130px] object-cover object-top opacity-95 [mask-image:linear-gradient(90deg,transparent_0%,black_34%)] [-webkit-mask-image:linear-gradient(90deg,transparent_0%,black_34%)]"
      />
      <span aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(10,8,5,0.96)_0%,rgba(10,8,5,0.88)_52%,rgba(10,8,5,0.18)_78%,rgba(10,8,5,0.42)_100%)]" />
      <span aria-hidden className="absolute top-3.5 left-3 grid size-12 shrink-0 place-items-center overflow-hidden rounded-full border-2 border-[#e0b86a] bg-black shadow-[0_8px_22px_rgba(0,0,0,0.65)]">
        <img src="/solportal-mark.jpg" alt="" draggable={false} className="absolute max-w-none object-cover" style={{ width: "190%", height: "190%", left: "-45%", top: "-34%" }} />
      </span>
      <div className="absolute top-[18px] left-[68px] min-w-0">
        <p className="text-[10px] leading-none font-bold tracking-[0.32em] text-[#e0b86a]">SOLPORTAL</p>
        <p className="mt-1.5 font-serif text-[23px] leading-none font-bold tracking-[0.04em] whitespace-nowrap text-[#f7efdd]">{title}</p>
        <p className="mt-2 text-xs leading-none whitespace-nowrap text-[#f0d49a]">{tagline}</p>
        <span className="mt-2.5 inline-flex h-6 items-center rounded-full border border-[#e0b86a]/70 bg-black/72 px-3 text-[10px] font-extrabold tracking-[0.08em] text-[#f7efdd]">{pill}</span>
      </div>
    </div>
  );
}
