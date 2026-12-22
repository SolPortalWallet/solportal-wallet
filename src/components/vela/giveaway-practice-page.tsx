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
        <div
          role="alert"
          className="mb-4 rounded-card border border-[#e0b86a]/60 bg-[#e0b86a]/10 px-4 py-3 text-sm leading-relaxed font-bold text-[#f5ead2]"
        >
          Practice only — no real money and no real prize. Nothing here is signed, sent, or broadcast.
        </div>
        <p className="mb-4 text-sm leading-relaxed text-pretty text-muted">
          Seal a practice prize for 50 entries. One secret winning spot, 30–50, is locked before entry 1, and
          entries 1–29 cannot win. Entry is free and the SolPortal fee is 0.
        </p>
        <GiveawayPracticeSender />
        <section aria-label="Giveaway rules" className="mt-4 rounded-card border border-[#e0b86a]/35 bg-surface px-4 py-4">
          <h2 className="font-mono text-[11px] font-bold tracking-[0.18em] text-[#e0b86a] uppercase">How it works</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
            {GIVEAWAY_PRACTICE_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            {GIVEAWAY_FOLLOW_ASK}{" "}
            <a href={GIVEAWAY_FOLLOW_URL} target="_blank" rel="noreferrer" className="font-bold text-[#e0b86a] underline-offset-2 hover:underline">
              @SolPortalWallet on X
            </a>
          </p>
        </section>
      </div>
    </div>
  );
}
