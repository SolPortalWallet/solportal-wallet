// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass page (/solomon-pass), Phase 1 preview: each tier's art card with
 * its full description directly under it. Bronze (Tier 1 Earned) ships first;
 * Gold and Diamond show their full descriptions with "Coming soon" after the
 * perks, never instead of them (Joe 2026-12-25). The art cards flash with the
 * staggered gold shine sweep from Joe's reference video — Tier 1, then Gold,
 * then Diamond — via the shared .banner-sheen sweep (off under Reduce Motion).
 * Bronze is a badge record for the earning address, no NFT mint (Joe
 * 2026-12-25); Gold/Diamond paid NFT coming soon. No sale yet.
 */
import { Check } from "lucide-react";
import { SOLOMON_PASS_FOOTER, SOLOMON_PASS_TIERS } from "@/lib/vela/solomon-pass";
import { ToolWalletBack } from "@/components/vela/tool-wallet-back";

export function SolomonPassView() {
  return (
    <main className="app-frame mx-auto min-h-dvh w-full max-w-3xl overflow-x-clip px-4 pt-5 pb-10 text-fg sm:px-5">
      <div className="flex items-center justify-between gap-2">
        <ToolWalletBack />
        <span className="rounded-full border border-[#e0b86a]/45 bg-black/50 px-3 py-1.5 font-mono text-[11px] font-bold tracking-[0.14em] text-[#e0b86a] uppercase">
          12-month season pass
        </span>
      </div>

      <h1 className="mt-5 text-center font-serif text-4xl tracking-wide text-[#f3e3bd]">Solomon Pass</h1>
      <p className="mt-2 text-center text-sm text-muted">
        Bronze Status activation coming soon — after a mainnet reclaim or swap. No NFT.
      </p>

      <div className="mt-5 grid gap-6">
        {SOLOMON_PASS_TIERS.map((tier, index) => (
          <section key={tier.id} aria-label={tier.name}>
            <div
              className="banner-sheen relative overflow-hidden rounded-[28px] border border-[#e0b86a]/40 shadow-[0_18px_44px_rgb(0_0_0/0.5)]"
              style={{ animationDelay: `${index * 1.4}s` }}
            >
              <img
                src={tier.art}
                alt={tier.id === "earned" ? `${tier.name} Bronze Status art — ${tier.price}` : `${tier.name} Solomon Pass NFT art — ${tier.price}`}
                className="block w-full object-cover"
                loading={index === 0 ? "eager" : "lazy"}
              />
            </div>
            <div className="mt-3 rounded-card border border-[#e0b86a]/30 bg-surface p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-bold text-[#f3e3bd]">{tier.name}</h2>
                <p className="font-mono text-xs font-bold text-[#e0b86a]">{tier.price}</p>
              </div>
              <ul className="mt-3 grid gap-2">
                {tier.perks.map((perk) => (
                  <li key={perk} className="flex items-start gap-2 text-sm text-fg">
                    <Check className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
                    <span>{perk}</span>
                  </li>
                ))}
              </ul>
              {tier.comingSoon && (
                <p className="mt-3 flex items-start gap-2 text-sm font-semibold text-[#e0b86a]">
                  <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>Coming soon</span>
                </p>
              )}
            </div>
          </section>
        ))}
      </div>

      <p className="mt-6 rounded-card border border-line bg-surface p-4 text-center text-sm font-semibold text-fg">
        Bronze first. Gold + Diamond coming soon. No mint or sale yet.
      </p>
      <p className="mt-3 text-center text-xs text-muted">{SOLOMON_PASS_FOOTER}</p>
      <p className="mt-1 text-center text-xs text-muted">
        Monthly caps reset on the 1st (UTC). Beta safety caps stay the same for every tier.
      </p>
    </main>
  );
}

/**
 * Mainnet Home header badge (Joe 2026-12-25): top-right beside SOLPORTAL,
 * mainnet only — Practice carries no badge at all. Before activation it
 * names the pass itself; after a mainnet reclaim or swap activates Bronze
 * Status for the address (badge record, no NFT), the Home words say
 * BRONZE STATUS. The wiring PR passes `bronzeStatus` only from a real
 * badge-record read — never a tier a wallet has not earned. The
 * Mainnet/Practice pill never shows on mainnet Home (showNetworkPill is
 * Practice-only), so the full text always fits beside the title at 390px.
 */
export function SolomonPassBadge({ bronzeStatus = false }: { bronzeStatus?: boolean }) {
  return (
    <button
      type="button"
      data-testid="solomon-pass-badge"
      onClick={() => window.location.assign("/solomon-pass")}
      aria-label={bronzeStatus ? "Bronze Status active — open Solomon Pass" : "Solomon Pass — open Solomon Pass"}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#e0b86a]/60 bg-black/70 px-3 font-mono text-[11px] font-bold tracking-wide whitespace-nowrap text-[#e0b86a] backdrop-blur-sm min-h-11"
    >
      <span aria-hidden>◆</span>
      {bronzeStatus ? "BRONZE STATUS" : "SOLOMON PASS"}
    </button>
  );
}
