// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Giveaway Links public entry (fake/Practice counter test). Redesign
 * per Joe-approved stills 2026-12-22: gold envelope emblem + flame
 * medallion, serif headings, prize plaque ledger, entry track 1-50,
 * engraved gold #e0b86a,
 * stamped gold buttons. Counts are data-driven from the snapshot —
 * illustrative still numbers never hardcode as real. No real prize,
 * no fee, nothing signed or sent; real prizes stay flag-off.
 */
import { useState, type ReactNode } from "react";
import type { DropTestSnapshot } from "@/lib/vela/drop-test";
import { verifyDropTestCommitmentHex } from "@/lib/vela/drop-test-commitment";
import {
  GIVEAWAY_FOLLOW_ASK,
  GIVEAWAY_FOLLOW_URL,
  giveawayPracticeRules,
} from "@/lib/vela/giveaway-practice";
import { GIVEAWAY_RULES_VERSION_WEIGHTED, GIVEAWAY_WEIGHTED_HEADLINE } from "@/lib/vela/giveaway-odds";
import {
  GiveawayEntryTrack,
  GiveawayEnvelopeEmblem,
  GiveawayFlameMedallion,
  GiveawayOddsTable,
  GiveawayPracticePill,
} from "@/components/vela/giveaway-emblem";
import {
  GIVEAWAY_FG as FG,
  GIVEAWAY_GOLD as GOLD,
  GIVEAWAY_MUTED as MUTED,
  GIVEAWAY_SERIF,
  giveawayPlaqueStyle,
  giveawayStampedButtonStyle,
} from "@/components/vela/giveaway-emblem-style";

export type DropTestPhase =
  | "idle"
  | "entering"
  | "counted"
  | "duplicate"
  | "winner"
  | "claimed"
  | "turnstile-fail"
  | "error";

function stateLine(snapshot: DropTestSnapshot): string {
  switch (snapshot.state) {
    case "open":
      return snapshot.count === 0 ? "Waiting for the first entry." : "Entries are open.";
    case "opened":
      return "It opened. The winner has a short fake-claim window.";
    case "expired":
      return "This test expired unopened. The fake prize rolls over in the simulation.";
    case "claimed-sim":
      return "Fake claim complete. No prize was paid.";
    case "unclaimed-rollover":
      return "The winner did not fake-claim in time. Rollover simulation is shown.";
  }
}

function kickerFor(phase: DropTestPhase, snapshot: DropTestSnapshot | null): string {
  if (phase === "winner" || phase === "claimed") return "WINNER";
  if (phase === "counted") return "RESULT";
  if (snapshot && snapshot.state !== "open") return "CLOSED";
  return "PUBLIC ENTRY";
}

function headingFor(phase: DropTestPhase, snapshot: DropTestSnapshot | null): string {
  if (phase === "winner") return "You opened it";
  if (phase === "claimed") return "Fake claim complete";
  if (phase === "counted") return "Not this envelope";
  if (snapshot?.state === "expired") return "Envelope expired";
  if (snapshot?.state === "opened") return "It opened";
  return "Sealed envelope";
}

export function DropTestPageView({
  enabled,
  snapshot,
  error,
  phase,
  message,
  canEnter,
  canClaim,
  fakeVerifier,
  turnstileSlot,
  onEnter,
  onClaim,
}: {
  enabled: boolean;
  snapshot: DropTestSnapshot | null;
  error: string | null;
  phase: DropTestPhase;
  message: string | null;
  canEnter: boolean;
  canClaim?: boolean;
  fakeVerifier: boolean;
  turnstileSlot?: ReactNode;
  onEnter: () => void;
  onClaim: () => void;
}) {
  const [verifyResult, setVerifyResult] = useState<"match" | "mismatch" | null>(null);
  const [copied, setCopied] = useState(false);
  const terminal = snapshot?.state === "expired" || snapshot?.state === "claimed-sim" || snapshot?.state === "unclaimed-rollover";
  const progress = snapshot ? Math.min(100, (snapshot.count / snapshot.rangeMax) * 100) : 0;
  const won = phase === "winner" || phase === "claimed";
  const weighted = snapshot?.rulesVersion === GIVEAWAY_RULES_VERSION_WEIGHTED;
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
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <GiveawayFlameMedallion size={44} />
            <div style={{ minWidth: 0 }}>
              <div style={{ color: FG, letterSpacing: 1.5, fontWeight: 800, fontSize: 13, whiteSpace: "nowrap" }}>SOLPORTAL · GIVEAWAY</div>
              <div style={{ color: MUTED, fontSize: 12, overflowWrap: "anywhere" }}>giveaway.solportalwallet.com</div>
            </div>
          </div>
          <GiveawayPracticePill />
        </div>

        <div
          role="alert"
          style={{
            border: `1px solid ${GOLD}`,
            borderRadius: 14,
            padding: "10px 14px",
            background: "rgba(224,184,106,0.10)",
            textAlign: "center",
            marginBottom: 22,
            boxShadow: "inset 0 1px 0 rgba(245,234,210,0.16)",
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 15 }}>Practice only — no real prize</div>
          <div style={{ color: MUTED, fontSize: 13, lineHeight: 1.4 }}>
            Nothing is signed, sent, or charged. Never enter a recovery phrase to enter.
          </div>
        </div>

        <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 6px", fontSize: 12, textAlign: "center" }}>
          {kickerFor(phase, snapshot)}
        </p>
        <h1 style={{ ...GIVEAWAY_SERIF, fontSize: 40, lineHeight: 1.05, margin: "0 0 8px", textAlign: "center", fontWeight: 600 }}>
          {headingFor(phase, snapshot)}
        </h1>
        <p style={{ color: MUTED, fontSize: 15, lineHeight: 1.45, margin: "0 0 20px", textAlign: "center" }}>
          {snapshot?.harness
            ? "Free entry · SolPortal fee 0 · one per person · 18+ US. Closed harness drop: the test winner was set by the operator seed for proof only."
            : weighted
              ? `Free entry · SolPortal fee 0 · one per person · 18+ US. ${GIVEAWAY_WEIGHTED_HEADLINE}`
              : snapshot
                ? "Free entry · SolPortal fee 0 · one per person · 18+ US. One sealed entry spot 30–50 opens it."
                : "Free entry · SolPortal fee 0 · one per person · 18+ US. One sealed entry spot opens it."}
        </p>

        {!enabled ? (
          <section style={giveawayPlaqueStyle} aria-label="Test disabled">
            <h2 style={h2Style}>Test is off</h2>
            <p style={bodyStyle}>This closed counter test is not enabled here. Nothing can be entered and no prize exists.</p>
          </section>
        ) : !snapshot ? (
          <section style={giveawayPlaqueStyle} aria-label="Test unavailable">
            <h2 style={h2Style}>{error === "not-found" ? "Test envelope not found" : "Counter unavailable"}</h2>
            <p style={bodyStyle}>
              {error === "not-found"
                ? "Check the exact test link from Joe. A lookalike domain is not SolPortal."
                : "The counter store is unavailable, so entry is paused. Nothing was counted."}
            </p>
          </section>
        ) : (
          <>
            <section style={giveawayPlaqueStyle} aria-label="Fake counter">
              <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
                {won ? (
                  <div
                    aria-hidden="true"
                    style={{
                      width: 150,
                      height: 150,
                      borderRadius: "50%",
                      border: `3px solid ${GOLD}`,
                      outline: "1px solid rgba(224,184,106,0.5)",
                      outlineOffset: 6,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      background: "radial-gradient(circle at 50% 38%, rgba(224,184,106,0.24), rgba(0,0,0,0.6) 72%)",
                      color: FG,
                    }}
                  >
                    <span style={{ fontSize: 10, letterSpacing: 3, fontWeight: 800, color: GOLD }}>SOLPORTAL</span>
                    <span style={{ ...GIVEAWAY_SERIF, fontSize: 56, lineHeight: 1.05, fontWeight: 700 }}>{snapshot.count}</span>
                    <span style={{ fontSize: 9, letterSpacing: 3, fontWeight: 800, color: GOLD }}>WINNING ENTRY</span>
                  </div>
                ) : (
                  <GiveawayEnvelopeEmblem size={150} />
                )}
              </div>
              <p style={{ textAlign: "center", margin: "0 0 16px" }}>
                <span
                  style={{
                    display: "inline-block",
                    border: "1px solid rgba(224,184,106,0.55)",
                    borderRadius: 999,
                    padding: "6px 14px",
                    fontWeight: 700,
                    background: "rgba(0,0,0,0.4)",
                  }}
                >
                  {won ? `Entry ${snapshot.count} opened it` : snapshot.state === "open" ? `${snapshot.count} entered · next entry is #${snapshot.count + 1}` : `${snapshot.count} entered`}
                </span>
              </p>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 12, letterSpacing: 2, fontWeight: 800 }}>
                <span style={{ color: GOLD }}>THE SEALED SPOT</span>
                <span style={{ color: MUTED, letterSpacing: 0, fontWeight: 600 }}>opens by entry 50</span>
              </div>
              <div aria-hidden="true" style={{ position: "relative", height: 12, borderRadius: 999, background: "rgba(255,255,255,0.12)", margin: "10px 0 8px", overflow: "hidden" }}>
                {weighted ? null : (
                  <div style={{ position: "absolute", left: "58%", right: 0, top: 0, bottom: 0, background: "rgba(224,184,106,0.45)" }} />
                )}
                <div style={{ position: "relative", width: `${progress}%`, height: "100%", background: GOLD, borderRadius: 999 }} />
              </div>
              {weighted ? (
                <div style={{ marginBottom: 16 }}>
                  <GiveawayOddsTable />
                </div>
              ) : (
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, color: MUTED, marginBottom: 16 }}>
                  <span>Entries 1–29 cannot win</span>
                  <span style={{ color: GOLD, fontWeight: 700 }}>Secret spot: 30–50</span>
                </div>
              )}

              <div style={{ borderTop: "1px solid rgba(224,184,106,0.25)" }}>
                {[
                  ["Entries", String(snapshot.count)],
                  ["Opens by", "Entry 50"],
                  ["SolPortal fee", "0 — no fee"],
                  ["Winner gets", "Full prize · pays $0"],
                  ["State", stateLine(snapshot)],
                  [
                    "Expires",
                    `${new Date(snapshot.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}${
                      snapshot.claimDeadline && snapshot.state === "opened"
                        ? ` · fake-claim deadline ${new Date(snapshot.claimDeadline).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                        : ""
                    }`,
                  ],
                ].map(([label, value]) => (
                  <div
                    key={label}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 16,
                      padding: "9px 0",
                      borderBottom: "1px solid rgba(224,184,106,0.14)",
                      lineHeight: 1.4,
                    }}
                  >
                    <span style={{ color: MUTED }}>{label}</span>
                    <span style={{ color: FG, fontWeight: 700, textAlign: "right" }}>{value}</span>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 16 }}>
                <GiveawayEntryTrack entered={snapshot.count} rulesVersion={snapshot.rulesVersion} />
              </div>
            </section>

            {message ? (
              <p
                role="status"
                style={{
                  border: `1px solid ${won ? GOLD : "rgba(224,184,106,0.45)"}`,
                  borderRadius: 14,
                  padding: "12px 14px",
                  lineHeight: 1.45,
                  background: "rgba(0,0,0,0.35)",
                  textAlign: "center",
                  fontWeight: 700,
                }}
              >
                {message}
              </p>
            ) : null}

            {snapshot.state === "open" ? (
              <section style={{ marginTop: 18 }} aria-label="Enter test">
                <div style={{ ...giveawayPlaqueStyle, padding: 16, marginBottom: 14 }}>
                  <p style={{ margin: "0 0 8px", lineHeight: 1.5 }}>
                    <span style={{ color: GOLD }} aria-hidden="true">◆ </span>
                    <strong>Locked before entry 1.</strong>{" "}
                    <span style={{ color: MUTED }}>The winning spot was sealed first — it cannot move.</span>
                  </p>
                  <p style={{ margin: 0, lineHeight: 1.5 }}>
                    <span style={{ color: GOLD }} aria-hidden="true">◆ </span>
                    <strong>Winner claims in this same browser.</strong>{" "}
                    <span style={{ color: MUTED }}>Keep this browser if your entry opens it.</span>
                  </p>
                </div>
                {turnstileSlot}
                {fakeVerifier ? <p style={{ color: MUTED }}>Local fake verifier is on for this test build.</p> : null}
                <p style={{ color: MUTED, lineHeight: 1.45, margin: "0 0 12px", textAlign: "center" }}>
                  {GIVEAWAY_FOLLOW_ASK}{" "}
                  <a href={GIVEAWAY_FOLLOW_URL} target="_blank" rel="noreferrer" style={{ color: GOLD, fontWeight: 800 }}>
                    Follow @SolPortalWallet
                  </a>
                </p>
                <p style={{ color: MUTED, lineHeight: 1.45, margin: "0 0 12px", textAlign: "center" }}>
                  Previewing does not count. Only tapping Enter counts.
                </p>
                <button type="button" onClick={onEnter} disabled={!canEnter || phase === "entering"} style={giveawayStampedButtonStyle(!canEnter || phase === "entering")}>
                  {phase === "entering" ? "Counting…" : "Enter free"}
                </button>
              </section>
            ) : null}

            {snapshot.state === "opened" ? (
              <section style={{ marginTop: 18 }} aria-label="Fake claim">
                {turnstileSlot}
                {fakeVerifier ? <p style={{ color: MUTED }}>Local fake verifier is on for this test build.</p> : null}
                <button
                  type="button"
                  onClick={onClaim}
                  disabled={phase === "entering" || canClaim === false}
                  style={giveawayStampedButtonStyle(phase === "entering" || canClaim === false)}
                >
                  {phase === "entering" ? "Checking…" : "Fake-claim if you opened it"}
                </button>
                <p style={{ color: MUTED, lineHeight: 1.45, textAlign: "center" }}>
                  Claim from the same browser that entered. A different browser cannot fake-claim for the winner.
                  Practice only — no real prize is paid here.
                </p>
              </section>
            ) : null}

            <section style={{ ...giveawayPlaqueStyle, marginTop: 18 }} aria-label="Test rules">
              <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 4px", fontSize: 11 }}>RULES · ODDS</p>
              <h2 style={{ ...GIVEAWAY_SERIF, margin: "0 0 4px", fontSize: 28, fontWeight: 600 }}>Read before you enter</h2>
              <p style={{ ...bodyStyle, margin: "0 0 12px" }}>Plain version first. Nothing hidden in fine print.</p>
              <ul style={{ margin: 0, padding: 0, listStyle: "none", lineHeight: 1.55, color: MUTED }}>
                {giveawayPracticeRules(snapshot.rulesVersion).map((rule) => (
                  <li key={rule} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                    <span aria-hidden="true" style={{ color: GOLD }}>◆</span>
                    <span>{rule}</span>
                  </li>
                ))}
                <li style={{ display: "flex", gap: 8, marginBottom: 6 }}>
                  <span aria-hidden="true" style={{ color: GOLD }}>◆</span>
                  <span>If it has not opened by expiry, the fake prize rolls to the next public envelope in the simulation. It does not return to the sender.</span>
                </li>
                <li style={{ display: "flex", gap: 8 }}>
                  <span aria-hidden="true" style={{ color: GOLD }}>◆</span>
                  <span>Anti-bot checks only. No ad tracking, nothing sold. Test signals deleted within 24 hours.</span>
                </li>
              </ul>
              <div style={{ marginTop: 16 }}>
                <GiveawayEntryTrack entered={snapshot.count} rulesVersion={snapshot.rulesVersion} />
              </div>

              <div style={{ borderTop: "1px solid rgba(224,184,106,0.25)", marginTop: 18, paddingTop: 14 }}>
                <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 4px", fontSize: 11 }}>VERIFY</p>
                <h3 style={{ ...GIVEAWAY_SERIF, margin: "0 0 8px", fontSize: 24, fontWeight: 600 }}>
                  {verifyResult === "match" ? "Commitment match" : "Sealed before entry 1"}
                </h3>
                <p style={{ color: MUTED, overflowWrap: "anywhere", lineHeight: 1.45, margin: "0 0 12px" }}>
                  Commitment: <code>{snapshot.commitment.slice(0, 24)}…</code>
                </p>
                <button
                  type="button"
                  style={{ ...giveawayStampedButtonStyle(false), minHeight: 50, fontSize: 16, marginBottom: 12 }}
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(snapshot.commitment)
                      .then(() => setCopied(true))
                      .catch(() => setCopied(false));
                  }}
                >
                  {copied ? "Commitment copied" : "Copy commitment"}
                </button>
                {terminal && snapshot.reveal ? (
                  <>
                    <p style={{ color: FG, overflowWrap: "anywhere", lineHeight: 1.45 }}>
                      Reveal: winning entry {snapshot.reveal.winningEntry}, salt <code>{snapshot.reveal.salt}</code>.
                    </p>
                    {verifyResult ? (
                      <p
                        role="status"
                        aria-live="polite"
                        style={{ color: verifyResult === "match" ? GOLD : "#ff9d8a", fontWeight: 800, lineHeight: 1.45 }}
                      >
                        {verifyResult === "match"
                          ? "Commitment match. The winning entry was not moved."
                          : "Commitment mismatch. Do not trust this drop."}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      style={{ ...giveawayStampedButtonStyle(false), minHeight: 50, fontSize: 16 }}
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
                      {verifyResult === "match"
                        ? "Commitment match ✓"
                        : verifyResult === "mismatch"
                          ? "Commitment mismatch"
                          : "Verify commitment"}
                    </button>
                    <p style={{ color: MUTED, lineHeight: 1.45, fontSize: 13 }}>
                      This proves the spot was pre-chosen. It does not prove legal approval. Practice only — no real
                      prize, nothing signed or sent.
                    </p>
                  </>
                ) : (
                  <p style={{ color: MUTED, lineHeight: 1.45, fontSize: 13, margin: 0 }}>
                    Copy the commitment now and check the reveal against it after the envelope opens.
                  </p>
                )}
              </div>
            </section>
          </>
        )}

        <p style={{ color: MUTED, textAlign: "center", lineHeight: 1.5, fontSize: 13, margin: "22px 0 0" }}>
          Practice only — no real prize is being offered here.
        </p>
        <p style={{ color: GOLD, letterSpacing: 4, fontWeight: 800, textAlign: "center", fontSize: 11, margin: "14px 0 0" }}>
          ◆ SOLPORTAL ◆
        </p>
      </div>
    </main>
  );
}

const h2Style = { ...GIVEAWAY_SERIF, margin: "0 0 10px", fontSize: 26, fontWeight: 600 } as const;
const bodyStyle = { color: MUTED, lineHeight: 1.5 } as const;
