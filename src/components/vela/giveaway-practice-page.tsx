// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links in Practice: its own page in More > Solana Tools,
 * separate from Claim Links (Joe 2026-12-22). Practice/demo only —
 * MoreView and the Playground-only route rule keep it off Mainnet and
 * out of Telegram. No real money, no sign, no send, no broadcast; real
 * prizes stay flag-off until written NJ counsel clearance.
 */
import { PageBar } from "@/components/vela/more-ui";
import { GiveawayPracticeSender } from "@/components/vela/giveaway-practice-sender";
import { GiveawayEntryTrack, GiveawayPracticePill } from "@/components/vela/giveaway-emblem";
import { GIVEAWAY_SERIF } from "@/components/vela/giveaway-emblem-style";
import {
  GIVEAWAY_FOLLOW_ASK,
  GIVEAWAY_FOLLOW_URL,
  GIVEAWAY_PRACTICE_RULES,
} from "@/lib/vela/giveaway-practice";

export default function GiveawayPracticePage() {
  return (
    <div>
      <PageBar title="Giveaway Links — practice" />
      <div className="px-5 pt-4 pb-8">
        <div className="mb-4 flex items-center justify-between gap-3">
          <p className="font-mono text-[11px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">
            SolPortal · Giveaway Links
          </p>
          <GiveawayPracticePill />
        </div>
        <div
          role="alert"
          className="mb-4 rounded-card border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-4 py-3 text-center text-sm leading-relaxed font-bold text-[#f5ead2]"
        >
          Practice only — no real money and no real prize.
          <span className="block text-xs font-semibold text-[#cbb98f]">
            Nothing here is signed, sent, or broadcast. SolPortal fee: 0 — no fee.
          </span>
        </div>
        <GiveawayPracticeSender />
        <section
          aria-label="Giveaway rules"
          className="mt-4 rounded-card border border-[#e0b86a]/40 bg-black/35 px-4 py-4 shadow-[inset_0_1px_0_rgba(245,234,210,0.14)]"
        >
          <p className="font-mono text-[11px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">Rules · odds</p>
          <h2 style={GIVEAWAY_SERIF} className="mt-1 text-2xl font-semibold text-[#f5ead2]">
            Read before you enter
          </h2>
          <p className="mt-1 text-sm text-[#cbb98f]">Plain version first. Nothing hidden in fine print.</p>
          <ul className="mt-3 space-y-2 text-sm leading-relaxed text-[#cbb98f]">
            {GIVEAWAY_PRACTICE_RULES.map((rule) => (
              <li key={rule} className="flex gap-2">
                <span aria-hidden="true" className="text-[#e0b86a]">◆</span>
                <span>{rule}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <GiveawayEntryTrack />
          </div>
          <p className="mt-4 text-sm leading-relaxed text-[#cbb98f]">
            {GIVEAWAY_FOLLOW_ASK}{" "}
            <a href={GIVEAWAY_FOLLOW_URL} target="_blank" rel="noreferrer" className="font-bold text-[#e0b86a] underline-offset-2 hover:underline">
              @SolPortalWallet on X
            </a>
          </p>
        </section>
        <p className="mt-4 text-center text-xs leading-relaxed text-[#cbb98f]">
          Real prizes need written NJ counsel clearance first. This Practice page has no real prize.
        </p>
      </div>
    </div>
  );
}
