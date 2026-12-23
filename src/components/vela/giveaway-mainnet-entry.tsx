// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links mainnet public entry. Honest mainnet copy: real prize,
 * fee 0, free entry, winner full prize. Odds copy follows the
 * envelope's sealed rulesVersion: legacy drops keep 30-50 truth, new
 * weighted drops show the odds table. Winner claim
 * is same-browser + one-time token, paste address only — never a phrase
 * or key, never connect. Terminal reveal lets anyone recompute the
 * commitment. Held terminal states say the prize stays sealed.
 */
import { useState, type ReactNode } from "react";
import type { GiveawayMainnetSnapshot } from "@/lib/vela/giveaway-mainnet";
import { giveawayMainnetRules } from "@/lib/vela/giveaway-mainnet";
import { GIVEAWAY_RULES_VERSION_WEIGHTED, GIVEAWAY_WEIGHTED_HEADLINE } from "@/lib/vela/giveaway-odds";
import { formatGiveawaySol } from "@/lib/vela/giveaway-practice";
import { GIVEAWAY_FOLLOW_ASK, GIVEAWAY_FOLLOW_URL } from "@/lib/vela/giveaway-practice";
import { verifyDropTestCommitmentHex } from "@/lib/vela/drop-test-commitment";
import {
  GiveawayEntryTrack,
  GiveawayEnvelopeEmblem,
  GiveawayFlameMedallion,
  GiveawayOddsTable,
} from "@/components/vela/giveaway-emblem";
import {
  GIVEAWAY_FG as FG,
  GIVEAWAY_GOLD as GOLD,
  GIVEAWAY_MUTED as MUTED,
  GIVEAWAY_SERIF,
  giveawayPlaqueStyle,
  giveawayStampedButtonStyle,
} from "@/components/vela/giveaway-emblem-style";

export type GiveawayEntryPhase =
  | "idle"
  | "entering"
  | "counted"
  | "duplicate"
  | "winner"
  | "claiming"
  | "claimed"
  | "paying"
  | "turnstile-fail"
  | "error";

function stateLine(snapshot: GiveawayMainnetSnapshot): string {
  switch (snapshot.state) {
    case "awaiting-funding":
      return "Sealing in progress. Entries open once the prize lands on-chain.";
    case "funding-expired":
      return "This seal expired before funding. No prize was taken.";
    case "open":
      return snapshot.count === 0 ? "Waiting for the first entry." : "Entries are open.";
    case "opened":
      return "It opened. The winner has 48 hours to claim in the same browser.";
    case "revealed":
      return "Winner claim is in progress.";
    case "claimed":
      return "Prize claimed and paid on-chain.";
    case "expired-unopened":
      return "Expired unopened. The prize stays sealed in its envelope, shown here, until SolPortal publishes the outcome.";
    case "unclaimed":
      return "The winner did not claim in 48 hours. The prize stays sealed in its envelope, shown here, until SolPortal publishes the outcome.";
  }
}

export function GiveawayMainnetEntryView({
  enabled,
  snapshot,
  error,
  phase,
  message,
  canEnter,
  paused,
  turnstileSlot,
  claimAddress,
  onClaimAddress,
  onEnter,
  onClaim,
  onReissue,
  hasClaimToken,
  payoutSig,
}: {
  enabled: boolean;
  snapshot: GiveawayMainnetSnapshot | null;
  error: string | null;
  phase: GiveawayEntryPhase;
  message: string | null;
  canEnter: boolean;
  paused: boolean;
  turnstileSlot?: ReactNode;
  claimAddress: string;
  onClaimAddress: (value: string) => void;
  onEnter: () => void;
  onClaim: () => void;
  onReissue: () => void;
  hasClaimToken: boolean;
  payoutSig: string | null;
}) {
  const [verifyResult, setVerifyResult] = useState<"match" | "mismatch" | null>(null);
  const terminal =
    snapshot?.state === "claimed" ||
    snapshot?.state === "expired-unopened" ||
    snapshot?.state === "unclaimed" ||
    snapshot?.state === "funding-expired";
  const won = phase === "winner" || phase === "claiming" || phase === "claimed" || phase === "paying";
  const prize = snapshot ? formatGiveawaySol(BigInt(snapshot.prizeLamports)) : null;
  const weighted = snapshot?.rulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED;
  const heading = won
    ? phase === "claimed"
      ? "Prize claimed"
      : "You opened it"
    : phase === "counted"
      ? "Not this envelope"
      : snapshot?.state === "open"
        ? "Sealed envelope"
        : snapshot
          ? "Envelope closed"
          : "Sealed envelope";
  const kicker = won ? "WINNER" : phase === "counted" ? "RESULT" : snapshot && snapshot.state !== "open" ? "CLOSED" : "PUBLIC ENTRY";

  return (
    <main
      style={{
        minHeight: "100dvh",
        background: "radial-gradient(circle at 50% 10%, #2a1d0b 0%, #050403 68%)",
        color: FG,
        padding: "20px 16px 40px",
        boxSizing: "border-box",
        fontFamily: "Outfit, system-ui, sans-serif",
      }}
    >
      <div style={{ maxWidth: 430, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <GiveawayFlameMedallion size={44} />
          <div style={{ minWidth: 0 }}>
            <div style={{ color: FG, letterSpacing: 1.5, fontWeight: 800, fontSize: 13, whiteSpace: "nowrap" }}>
              SOLPORTAL · GIVEAWAY
            </div>
            <div style={{ color: MUTED, fontSize: 12, overflowWrap: "anywhere" }}>app.solportalwallet.com</div>
          </div>
        </div>

        <div
          role="alert"
          style={{
            border: `1px solid ${GOLD}`, borderRadius: 14, padding: "10px 14px",
            background: "rgba(224,184,106,0.10)", textAlign: "center", marginBottom: 22,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 15 }}>
            {prize ? `${prize} SOL prize · free entry · fee 0` : "Free entry · SolPortal fee 0"}
          </div>
          <div style={{ color: MUTED, fontSize: 13, lineHeight: 1.4 }}>
            Winner gets the full prize and pays $0. Never enter a recovery phrase to enter or claim.
          </div>
        </div>

        <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12, textAlign: "center" }}>
          {kicker}
        </p>
        <h1 style={{ ...GIVEAWAY_SERIF, fontSize: 40, lineHeight: 1.05, margin: "0 0 8px", textAlign: "center", fontWeight: 600 }}>
          {heading}
        </h1>
        <p style={{ color: MUTED, fontSize: 15, lineHeight: 1.45, margin: "0 0 20px", textAlign: "center" }}>
          Free entry · SolPortal fee 0 · one per person · 18+ US.{" "}
          {weighted ? (
            <strong style={{ color: FG }}>{GIVEAWAY_WEIGHTED_HEADLINE}</strong>
          ) : snapshot ? (
            "One sealed entry spot 30–50 opens it."
          ) : (
            "One sealed entry spot opens it."
          )}
        </p>

        {!enabled ? (
          <section style={giveawayPlaqueStyle} aria-label="Giveaway off">
            <h2 style={h2Style}>Giveaway is off</h2>
            <p style={bodyStyle}>Mainnet giveaways are not live here. Nothing can be entered.</p>
          </section>
        ) : !snapshot ? (
          <section style={giveawayPlaqueStyle} aria-label="Giveaway unavailable">
            <h2 style={h2Style}>{error === "not-found" ? "Envelope not found" : "Counter unavailable"}</h2>
            <p style={bodyStyle}>
              {error === "not-found"
                ? "Check the exact SolPortal link. A lookalike domain is not SolPortal."
                : "The counter store is unavailable, so entry is paused. Nothing was counted."}
            </p>
          </section>
        ) : (
          <>
            <section style={giveawayPlaqueStyle} aria-label="Giveaway envelope">
              <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
                <GiveawayEnvelopeEmblem size={150} />
              </div>
              <p style={{ textAlign: "center", margin: "0 0 16px" }}>
                <span
                  style={{
                    display: "inline-block", border: "1px solid rgba(224,184,106,0.55)", borderRadius: 999,
                    padding: "6px 14px", fontWeight: 700, background: "rgba(0,0,0,0.4)",
                  }}
                >
                  {snapshot.state === "open"
                    ? `${snapshot.count} entered · next entry is #${snapshot.count + 1}`
                    : `${snapshot.count} entered`}
                </span>
              </p>
              <div style={{ marginBottom: 16 }}>
                <GiveawayEntryTrack entered={snapshot.count} rulesVersion={snapshot.rulesVersion} />
              </div>
              {weighted ? (
                <div style={{ marginBottom: 16 }}>
                  <GiveawayOddsTable />
                </div>
              ) : null}
              <div style={{ borderTop: "1px solid rgba(224,184,106,0.25)" }}>
                {[
                  ["Prize", `${prize} SOL`],
                  ["Entries", String(snapshot.count)],
                  ["Opens by", "Entry 50"],
                  ["SolPortal fee", "0 — no fee"],
                  ["Winner gets", "Full prize · pays $0"],
                  ["State", stateLine(snapshot)],
                  [
                    snapshot.claimDeadline && (snapshot.state === "opened" || snapshot.state === "revealed") ? "Claim by" : "Entries close",
                    new Date(
                      snapshot.claimDeadline && (snapshot.state === "opened" || snapshot.state === "revealed")
                        ? snapshot.claimDeadline
                        : snapshot.entryExpiresAt,
                    ).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
                  ],
                  ["Sealed spot proof", `${snapshot.commitment.slice(0, 12)}…${snapshot.commitment.slice(-6)}`],
                ].map(([label, value], i, all) => (
                  <div
                    key={label}
                    style={{
                      display: "flex", justifyContent: "space-between", gap: 16, padding: "8px 0",
                      borderBottom: i < all.length - 1 ? "1px solid rgba(224,184,106,0.16)" : "none", lineHeight: 1.4,
                    }}
                  >
                    <span style={{ color: MUTED }}>{label}</span>
                    <span style={{ color: FG, fontWeight: 700, textAlign: "right", overflowWrap: "anywhere" }}>{value}</span>
                  </div>
                ))}
              </div>
              <p style={{ color: MUTED, fontSize: 13, lineHeight: 1.5, margin: "12px 0 0", overflowWrap: "anywhere" }}>
                Envelope:{" "}
                <a href={`https://solscan.io/account/${snapshot.envelope}`} target="_blank" rel="noreferrer" style={{ color: GOLD }}>
                  {snapshot.envelope.slice(0, 8)}…{snapshot.envelope.slice(-6)}
                </a>
                {snapshot.fundingSig ? (
                  <>
                    {" · "}
                    <a href={`https://solscan.io/tx/${snapshot.fundingSig}`} target="_blank" rel="noreferrer" style={{ color: GOLD }}>
                      funding proof
                    </a>
                  </>
                ) : null}
                {snapshot.payoutSig || payoutSig ? (
                  <>
                    {" · "}
                    <a
                      href={`https://solscan.io/tx/${snapshot.payoutSig ?? payoutSig}`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: GOLD }}
                    >
                      payout proof
                    </a>
                  </>
                ) : null}
              </p>
            </section>

            {message ? (
              <p role="status" aria-live="polite" style={{ color: GOLD, fontWeight: 800, lineHeight: 1.5, textAlign: "center" }}>
                {message}
              </p>
            ) : null}

            {snapshot.state === "open" && !won && phase !== "counted" ? (
              <section style={{ ...giveawayPlaqueStyle, marginTop: 16 }} aria-label="Enter">
                <p style={{ color: MUTED, lineHeight: 1.5, marginTop: 0 }}>
                  {GIVEAWAY_FOLLOW_ASK}{" "}
                  <a href={GIVEAWAY_FOLLOW_URL} target="_blank" rel="noreferrer" style={{ color: GOLD, fontWeight: 700 }}>
                    @SolPortalWallet on X
                  </a>
                </p>
                {paused ? (
                  <p role="alert" style={{ color: "#ff9d8a", lineHeight: 1.5 }}>
                    Entries are paused right now. Nothing was counted.
                  </p>
                ) : (
                  <>
                    {turnstileSlot}
                    <button
                      type="button"
                      disabled={!canEnter || phase === "entering"}
                      onClick={onEnter}
                      style={giveawayStampedButtonStyle(!canEnter || phase === "entering")}
                    >
                      {phase === "entering" ? "Entering…" : "Enter free"}
                    </button>
                  </>
                )}
              </section>
            ) : null}

            {/* Returning winner who lost the claim code still sees claim + reissue:
                server verifies cookie + token, so showing it to everyone is safe. */}
            {(won && phase !== "claimed") || snapshot.state === "opened" || snapshot.state === "revealed" ? (
              <section style={{ ...giveawayPlaqueStyle, marginTop: 16 }} aria-label="Winner claim">
                <h2 style={h2Style}>Claim your {prize} SOL</h2>
                <p style={bodyStyle}>
                  Paste your own Solana wallet address. Never paste a recovery phrase or private key — SolPortal will
                  never ask for one. Claim within 48 hours in this same browser.
                </p>
                <label htmlFor="giveaway-claim-address" style={{ display: "block", fontWeight: 800, marginBottom: 8, color: GOLD, letterSpacing: 2, fontSize: 12 }}>
                  YOUR SOLANA ADDRESS
                </label>
                <input
                  id="giveaway-claim-address"
                  value={claimAddress}
                  onChange={(event) => onClaimAddress(event.target.value)}
                  autoComplete="off"
                  placeholder="Paste address"
                  style={{
                    width: "100%", minHeight: 54, borderRadius: 14, border: "1px solid rgba(224,184,106,0.65)",
                    background: "rgba(0,0,0,0.55)", color: FG, padding: "0 16px", fontSize: 15,
                    fontWeight: 700, boxSizing: "border-box", marginBottom: 14,
                  }}
                />
                {turnstileSlot}
                <button
                  type="button"
                  disabled={!canEnter || phase === "claiming" || !claimAddress.trim()}
                  onClick={onClaim}
                  style={giveawayStampedButtonStyle(!canEnter || phase === "claiming" || !claimAddress.trim())}
                >
                  {phase === "claiming" ? "Claiming…" : phase === "paying" ? "Check payout" : `Claim ${prize} SOL`}
                </button>
                {!hasClaimToken ? (
                  <button
                    type="button"
                    onClick={onReissue}
                    style={{
                      width: "100%", minHeight: 48, marginTop: 10, borderRadius: 14, cursor: "pointer",
                      border: "1px solid rgba(224,184,106,0.5)", background: "transparent", color: GOLD, fontWeight: 800,
                    }}
                  >
                    Lost claim code — reissue in this browser
                  </button>
                ) : null}
              </section>
            ) : null}

            {terminal && snapshot.reveal ? (
              <section style={{ ...giveawayPlaqueStyle, marginTop: 16 }} aria-label="Verify reveal">
                <h2 style={h2Style}>Verify the sealed spot</h2>
                <p style={bodyStyle}>
                  Winning spot was entry {snapshot.reveal.winningEntry}.{" "}
                  {weighted
                    ? "It was drawn under the weighted odds table above. "
                    : "It was sealed in the 30–50 range. "}
                  Recompute the commitment locked before entry 1:
                </p>
                <button
                  type="button"
                  style={giveawayStampedButtonStyle(false)}
                  onClick={() =>
                    setVerifyResult(
                      verifyDropTestCommitmentHex(
                        snapshot.id,
                        snapshot.reveal!.winningEntry,
                        snapshot.reveal!.salt,
                        snapshot.commitment,
                        snapshot.rulesHash,
                      )
                        ? "match"
                        : "mismatch",
                    )
                  }
                >
                  Verify commitment
                </button>
                {verifyResult ? (
                  <p role="status" style={{ color: verifyResult === "match" ? GOLD : "#ff9d8a", fontWeight: 800, textAlign: "center" }}>
                    {verifyResult === "match" ? "Commitment matches. The spot was locked before entry 1." : "Commitment does not match."}
                  </p>
                ) : null}
              </section>
            ) : null}

            <section style={{ ...giveawayPlaqueStyle, marginTop: 16 }} aria-label="Rules">
              <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12 }}>RULES · ODDS</p>
              <h2 style={h2Style}>Read before you enter</h2>
              <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
                {giveawayMainnetRules(snapshot.rulesVersion).map((rule) => (
                  <li key={rule} style={{ display: "flex", gap: 8, color: MUTED, lineHeight: 1.55, marginBottom: 6, fontSize: 14 }}>
                    <span aria-hidden="true" style={{ color: GOLD }}>◆</span>
                    <span>{rule}</span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </div>
    </main>
  );
}

const h2Style = { ...GIVEAWAY_SERIF, fontSize: 26, margin: "0 0 8px", color: FG } as const;
const bodyStyle = { color: MUTED, lineHeight: 1.55, margin: "0 0 12px" } as const;
