// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Old-address gate (rules in lib/vela/domain-migration.ts). Runs in a layout effect, before the
 * app's passive effects rehydrate the Playground or write preferences, so "this origin is empty"
 * is judged on what the browser actually arrived with. Proven empty on a known old production
 * host redirects to app.solportalwallet.com; anything saved, corrupt or unreadable keeps the
 * app working here under a persistent banner that can be collapsed but never dismissed.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import { CANONICAL_ORIGIN, migrationDecision, type OriginStorageState } from "@/lib/vela/domain-migration";
import { engravedGoldButton, engravedKicker } from "@/components/vela/ui";

const useBeforeAppEffects = typeof window === "undefined" ? useEffect : useLayoutEffect;

const STEPS = [
  "Don't clear this browser's data. What is saved here only lives here.",
  "Open app.solportalwallet.com and import with the recovery phrase or private key you already backed up. Never type it into a link someone sent you.",
  "Check the public address matches this wallet exactly.",
  "Set your password and a new Face ID there. Only then stop using this old address.",
] as const;

export function DomainMigrationBanner() {
  const [storage, setStorage] = useState<OriginStorageState | null>(null);
  const [open, setOpen] = useState(false);

  useBeforeAppEffects(() => {
    let store: Storage | null = null;
    try {
      store = window.localStorage;
    } catch {
      store = null; // unreadable is unknown, never empty
    }
    const decision = migrationDecision(window.location, store);
    if (decision.action === "redirect") window.location.replace(decision.url);
    else if (decision.action === "banner") setStorage(decision.storage);
  }, []);

  if (!storage) return null;
  const headline =
    storage === "wallet"
      ? "Old address. Your wallet lives in this browser here."
      : "Old address. Saved SolPortal data lives in this browser here.";

  return (
    <div className="fixed inset-x-0 top-0 z-[70] px-3 pt-[max(env(safe-area-inset-top),0.5rem)]" role="status">
      <div className="mx-auto w-full max-w-lg overflow-hidden rounded-2xl border border-[#e0b86a]/55 bg-[linear-gradient(180deg,#241b0f,#120e08_58%)] shadow-[inset_0_1px_0_rgba(224,184,106,0.35),0_14px_40px_rgba(0,0,0,0.5)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-h-11 w-full items-center justify-between gap-3 px-3.5 py-2 text-left"
        >
          <span className="min-w-0 text-[13px] leading-snug font-semibold text-[#f1d9a6]">{headline}</span>
          <span className="flex shrink-0 items-center gap-1 text-[13px] font-black text-[#e0b86a]">
            Move
            <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
          </span>
        </button>
        {open ? (
          <div className="border-t border-[#e0b86a]/25 px-3.5 pt-3 pb-3.5">
            <p className={engravedKicker}>Move when you&apos;re ready</p>
            <ol className="mt-2 space-y-2">
              {STEPS.map((step, i) => (
                <li key={step} className="flex gap-2.5 text-[13px] leading-snug text-[#e8dcc2]">
                  <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full border border-[#e0b86a]/50 bg-black/45 font-mono text-[11px] font-bold text-[#e0b86a]">
                    {i + 1}
                  </span>
                  <span className="min-w-0">{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-snug text-[#b7a888]">
              Everything already saved here still works. New wallets and new Face ID aren&apos;t set up on this old address, and
              SolPortal never moves your phrase or key for you.
            </p>
            <a
              href={CANONICAL_ORIGIN}
              target="_blank"
              rel="noreferrer"
              className={`mt-3 flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-[13px] whitespace-nowrap ${engravedGoldButton}`}
            >
              Open app.solportalwallet.com
              <ExternalLink className="size-4" aria-hidden />
            </a>
          </div>
        ) : null}
      </div>
    </div>
  );
}
