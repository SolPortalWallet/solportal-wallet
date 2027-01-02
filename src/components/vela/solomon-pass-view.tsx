// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Solomon Pass page (/solomon-pass): each tier's art card with its full
 * description directly under it. Bronze (Tier 1 Earned) ships first; Gold
 * and Diamond show their full descriptions with "Coming soon" after the
 * perks, never instead of them (Joe 2026-12-25). The art cards flash with the
 * staggered gold shine sweep from Joe's reference video — Tier 1, then Gold,
 * then Diamond — via the shared .banner-sheen sweep (off under Reduce Motion).
 * Bronze is a badge record for the earning address, no NFT mint (Joe
 * 2026-12-25); Gold/Diamond paid NFT coming soon. No sale yet.
 *
 * When the gated server badge-record read says the active mainnet wallet
 * earned Bronze, only the Bronze art + description cards highlight and say
 * "Activated" (Joe 2026-12-25). Unknown, gated-off, offline/error, Practice,
 * watch-only, locked, or a different wallet never shows Activated.
 */
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import {
  bronzeActivatedAddress,
  SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER,
  SOLOMON_PASS_BRONZE_ACTIVATED_LABEL,
  SOLOMON_PASS_BRONZE_ACTIVATED_PERK,
  SOLOMON_PASS_FOOTER,
  SOLOMON_PASS_TIERS,
} from "@/lib/vela/solomon-pass";
import { useWalletNetwork } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { ToolWalletBack } from "@/components/vela/tool-wallet-back";

export function SolomonPassView() {
  const net = useWalletNetwork();
  const watchAddress = useVela((state) => state.watchAddress);
  const address = bronzeActivatedAddress({
    ready: net.ready,
    network: net.network,
    unlocked: net.unlocked,
    watchAddress,
    mainnetAddress: net.mainnetAddress,
  });
  // Address-bound state: a wallet/network switch can never paint the
  // previous wallet's Activated state for one frame.
  const [bronzeState, setBronzeState] = useState<{ address: string; activated: boolean } | null>(null);
  const [failedArt, setFailedArt] = useState<string | null>(null);
  const bronzeActivated = Boolean(address && bronzeState?.address === address && bronzeState.activated);

  useEffect(() => {
    let live = true;
    setBronzeState(null);
    if (!address) return () => { live = false; };
    void import("@/lib/vela/solomon-pass-bronze-client")
      .then(({ fetchBronzeStatus }) => fetchBronzeStatus(address))
      .then((status) => {
        if (live) setBronzeState({ address, activated: status.badge && !status.gatedOff });
      })
      .catch(() => {
        if (live) setBronzeState({ address, activated: false });
      });
    return () => { live = false; };
  }, [address]);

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
        {bronzeActivated
          ? "Bronze Status activated for this wallet. No NFT."
          : "Bronze Status is enabled after a mainnet reclaim or swap. No NFT. Earn and free-burn phone proof are still being checked."}
      </p>

      <div className="mt-5 grid gap-6">
        {SOLOMON_PASS_TIERS.map((tier, index) => {
          const activated = tier.id === "earned" && bronzeActivated;
          const perks = activated
            ? [SOLOMON_PASS_BRONZE_ACTIVATED_PERK, ...tier.perks.slice(1)]
            : tier.perks;
          return (
            <section
              key={tier.id}
              aria-label={activated ? `${tier.name}, ${SOLOMON_PASS_BRONZE_ACTIVATED_LABEL}` : tier.name}
              data-bronze-activated={activated || undefined}
            >
              <div
                className={`banner-sheen relative overflow-hidden rounded-[28px] border ${
                  activated
                    ? "border-[#ffbe5c] shadow-[0_0_0_2px_rgb(255_190_92/0.55),0_0_34px_rgb(255_166_64/0.38),0_18px_44px_rgb(0_0_0/0.5)]"
                    : "border-[#e0b86a]/40 shadow-[0_18px_44px_rgb(0_0_0/0.5)]"
                }`}
                style={{ animationDelay: `${index * 1.4}s` }}
              >
                {/* Fixed aspect + engraved fill: slow or failed art is a filled
                    gold panel with the tier name, never a blank black box. */}
                <div className="relative aspect-[720/550] w-full bg-[radial-gradient(120%_90%_at_100%_0%,rgb(224_184_106/0.28),transparent_60%),linear-gradient(160deg,#241c10,#14110c_55%,#0f0f11)]">
                  {failedArt === tier.art ? (
                    <span className="absolute inset-0 grid place-items-center px-6 text-center font-serif text-2xl tracking-wide text-[#f3e3bd]">
                      {tier.name}
                    </span>
                  ) : (
                    <img
                      src={tier.art}
                      alt={tier.id === "earned" ? `${tier.name} Bronze Status art — ${tier.price}` : `${tier.name} Solomon Pass NFT art — ${tier.price}`}
                      className="absolute inset-0 block size-full object-cover"
                      loading={index === 0 ? "eager" : "lazy"}
                      onError={() => setFailedArt(tier.art)}
                      ref={(node) => {
                        if (node?.complete && node.currentSrc && node.naturalWidth === 0) setFailedArt(tier.art);
                      }}
                    />
                  )}
                </div>
                {activated && (
                  <span className="absolute top-3 right-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-[#ffcd70] bg-[#2d1807]/95 px-3 py-1.5 font-mono text-[11px] font-bold tracking-wide text-[#ffdc96] shadow-[0_0_18px_rgb(255_166_64/0.45)]">
                    <span aria-hidden>◆</span>
                    {SOLOMON_PASS_BRONZE_ACTIVATED_LABEL}
                  </span>
                )}
              </div>
              <div
                className={`mt-3 rounded-card border p-4 ${
                  activated
                    ? "border-[#ffbe5c] bg-[linear-gradient(180deg,#201407_0%,#150d06_55%,#0b0704_100%)] shadow-[0_0_0_1px_rgb(255_190_92/0.35),0_0_28px_rgb(255_166_64/0.24)]"
                    : "border-[#e0b86a]/30 bg-surface"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-[#f3e3bd]">{tier.name}</h2>
                  {activated && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#ffcd70] bg-[#4a270a] px-3 py-1 font-mono text-[11px] font-bold tracking-wide text-[#ffdc96]">
                      <span aria-hidden>◆</span>
                      {SOLOMON_PASS_BRONZE_ACTIVATED_LABEL}
                    </span>
                  )}
                  <p className={`font-mono text-xs font-bold text-[#e0b86a] ${activated ? "basis-full" : ""}`}>{tier.price}</p>
                </div>
                <ul className="mt-3 grid gap-2">
                  {perks.map((perk) => (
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
          );
        })}
      </div>

      <p className="mt-6 rounded-card border border-line bg-surface p-4 text-center text-sm font-semibold text-fg">
        {bronzeActivated
          ? "Bronze activated. Gold + Diamond coming soon. No mint or sale yet."
          : "Bronze first. Gold + Diamond coming soon. No mint or sale yet."}
      </p>
      <p className="mt-3 text-center text-xs text-muted">
        {bronzeActivated ? SOLOMON_PASS_BRONZE_ACTIVATED_FOOTER : SOLOMON_PASS_FOOTER}
      </p>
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
