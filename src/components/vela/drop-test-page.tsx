// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState, type ReactNode } from "react";
import type { DropTestSnapshot } from "@/lib/vela/drop-test";
import { verifyDropTestCommitmentHex } from "@/lib/vela/drop-test-commitment";
import {
  GIVEAWAY_FOLLOW_ASK,
  GIVEAWAY_FOLLOW_URL,
  GIVEAWAY_PRACTICE_RULES,
} from "@/lib/vela/giveaway-practice";

export type DropTestPhase =
  | "idle"
  | "entering"
  | "counted"
  | "duplicate"
  | "winner"
  | "claimed"
  | "turnstile-fail"
  | "error";

const GOLD = "#e0b86a";
const FG = "#f5ead2";
const MUTED = "#cbb98f";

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
  const terminal = snapshot?.state === "expired" || snapshot?.state === "claimed-sim" || snapshot?.state === "unclaimed-rollover";
  const progress = snapshot ? Math.min(100, (snapshot.count / snapshot.rangeMax) * 100) : 0;
  return (
    <main
      style={{
        minHeight: "100dvh",
        background: "radial-gradient(circle at 50% 12%, #241806 0%, #050403 68%)",
        color: FG,
        padding: "20px 16px 40px",
        boxSizing: "border-box",
        fontFamily: "Outfit, system-ui, sans-serif",
      }}
    >
      <div style={{ maxWidth: 430, margin: "0 auto" }}>
        <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "0 0 10px", fontSize: 12, textAlign: "center" }}>
          SOLPORTAL · GIVEAWAY LINKS
        </p>
        <div
          style={{
            border: "1px solid rgba(224,184,106,0.45)",
            borderRadius: 999,
            padding: "8px 14px",
            fontSize: 13,
            color: MUTED,
            marginBottom: 10,
            overflowWrap: "anywhere",
          }}
        >
          giveaway.solportalwallet.com
        </div>
        <div
          role="alert"
          style={{
            border: `1px solid ${GOLD}`,
            borderRadius: 10,
            padding: "9px 12px",
            background: "rgba(224,184,106,0.12)",
            fontWeight: 700,
            fontSize: 13,
            lineHeight: 1.35,
            marginBottom: 22,
          }}
        >
          PRACTICE — no real prize live. Attorney review pending. Never enter a recovery phrase to enter.
        </div>

        <p style={{ color: GOLD, letterSpacing: 2, fontWeight: 800, margin: "0 0 6px", fontSize: 12 }}>
          {kickerFor(phase, snapshot)}
        </p>
        <h1 style={{ fontSize: 36, lineHeight: 1.05, margin: "0 0 8px" }}>{headingFor(phase, snapshot)}</h1>
        <p style={{ color: MUTED, fontSize: 16, lineHeight: 1.45, margin: "0 0 20px" }}>
          {snapshot?.harness
            ? "Free · one per person · 18+ US. Closed harness drop: the test winner was set by the operator seed for proof only."
            : "Free · one per person · 18+ US. One sealed entry spot 30–50 opens it."}
        </p>

        {!enabled ? (
          <section style={cardStyle} aria-label="Test disabled">
            <h2 style={h2Style}>Test is off</h2>
            <p style={bodyStyle}>This closed counter test is not enabled here. Nothing can be entered and no prize exists.</p>
          </section>
        ) : !snapshot ? (
          <section style={cardStyle} aria-label="Test unavailable">
            <h2 style={h2Style}>{error === "not-found" ? "Test envelope not found" : "Counter unavailable"}</h2>
            <p style={bodyStyle}>
              {error === "not-found"
                ? "Check the exact test link from Joe. A lookalike domain is not SolPortal."
                : "The counter store is unavailable, so entry is paused. Nothing was counted."}
            </p>
          </section>
        ) : (
          <>
            <section style={cardStyle} aria-label="Fake counter">
              <div
                aria-hidden="true"
                style={{
                  width: 132,
                  height: 132,
                  margin: "2px auto 18px",
                  borderRadius: "50%",
                  border: `2px solid ${GOLD}`,
                  outline: "1px solid rgba(224,184,106,0.5)",
                  outlineOffset: 5,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "radial-gradient(circle at 50% 38%, rgba(224,184,106,0.22), rgba(0,0,0,0.55) 72%)",
                  color: GOLD,
                }}
              >
                <span style={{ fontSize: 10, letterSpacing: 2, fontWeight: 800 }}>SOLPORTAL</span>
                <span style={{ fontSize: 44, lineHeight: 1.05, fontWeight: 900 }}>
                  {phase === "winner" || phase === "claimed" ? snapshot.count : 50}
                </span>
                <span style={{ fontSize: 9, letterSpacing: 2, fontWeight: 800 }}>
                  {phase === "winner" || phase === "claimed" ? "WINNING ENTRY" : "OPENS BY ENTRY"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
                <div>
                  <div style={{ color: MUTED, fontWeight: 700 }}>Entries</div>
                  <div style={{ fontSize: 72, lineHeight: 1, fontWeight: 900 }}>{snapshot.count}</div>
                </div>
                <div style={{ textAlign: "right", color: MUTED, lineHeight: 1.4 }}>
                  Opens by
                  <div style={{ color: FG, fontSize: 34, fontWeight: 900 }}>50</div>
                  {snapshot.harness ? "Harness test" : "Range 30–50"}
                </div>
              </div>
              <div aria-hidden="true" style={{ height: 12, borderRadius: 999, background: "rgba(255,255,255,0.12)", margin: "20px 0 14px", overflow: "hidden" }}>
                <div style={{ width: `${progress}%`, height: "100%", background: GOLD, borderRadius: 999 }} />
              </div>
              <p style={{ ...bodyStyle, margin: 0 }}>{stateLine(snapshot)}</p>
              <p style={{ color: MUTED, lineHeight: 1.45, margin: "10px 0 0" }}>
                Expires {new Date(snapshot.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.
                {snapshot.claimDeadline && snapshot.state === "opened"
                  ? ` Fake-claim deadline ${new Date(snapshot.claimDeadline).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
                  : ""}
              </p>
            </section>

            {message ? (
              <p
                role="status"
                style={{
                  border: `1px solid ${phase === "winner" || phase === "claimed" ? GOLD : "rgba(224,184,106,0.45)"}`,
                  borderRadius: 14,
                  padding: "12px 14px",
                  lineHeight: 1.45,
                  background: "rgba(0,0,0,0.35)",
                }}
              >
                {message}
              </p>
            ) : null}

            {snapshot.state === "open" ? (
              <section style={{ marginTop: 18 }} aria-label="Enter test">
                {turnstileSlot}
                {fakeVerifier ? <p style={{ color: MUTED }}>Local fake verifier is on for this test build.</p> : null}
                <p style={{ color: MUTED, lineHeight: 1.45, margin: "0 0 12px" }}>
                  {GIVEAWAY_FOLLOW_ASK}{" "}
                  <a href={GIVEAWAY_FOLLOW_URL} target="_blank" rel="noreferrer" style={{ color: GOLD, fontWeight: 800 }}>
                    Follow @SolPortalWallet
                  </a>
                </p>
                <p style={{ color: MUTED, lineHeight: 1.45, margin: "0 0 12px" }}>
                  Winner claims in this same browser. Preview does not count. Only this tap counts.
                </p>
                <button type="button" onClick={onEnter} disabled={!canEnter || phase === "entering"} style={buttonStyle(!canEnter || phase === "entering")}>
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
                  style={buttonStyle(phase === "entering" || canClaim === false)}
                >
                  {phase === "entering" ? "Checking…" : "Fake-claim if you opened it"}
                </button>
                <p style={{ color: MUTED, lineHeight: 1.45 }}>
                  Claim from the same browser that entered. A different browser cannot fake-claim for the winner.
                </p>
              </section>
            ) : null}

            <section style={{ ...cardStyle, marginTop: 18 }} aria-label="Test rules">
              <h2 style={h2Style}>Read before you enter</h2>
              <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.55, color: MUTED }}>
                {GIVEAWAY_PRACTICE_RULES.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
                <li>If it has not opened by expiry, the fake prize rolls to the next public envelope in the simulation. It does not return to the sender.</li>
                <li>Anti-bot checks only. No ad tracking, nothing sold. Test signals deleted within 24 hours.</li>
              </ul>
              <p style={{ color: MUTED, overflowWrap: "anywhere", lineHeight: 1.45 }}>
                Commitment: <code>{snapshot.commitment.slice(0, 24)}…</code>
              </p>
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
                    style={{ ...buttonStyle(false), minHeight: 48, fontSize: 16 }}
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
                </>
              ) : null}
            </section>
          </>
        )}
      </div>
    </main>
  );
}

const cardStyle = {
  border: "1px solid rgba(224,184,106,0.55)",
  borderRadius: 20,
  padding: 20,
  background: "linear-gradient(180deg, rgba(224,184,106,0.10), rgba(0,0,0,0.42))",
  boxShadow: "0 18px 50px rgba(0,0,0,0.45)",
} as const;

const h2Style = { margin: "0 0 10px", fontSize: 24 } as const;
const bodyStyle = { color: MUTED, lineHeight: 1.5 } as const;

function buttonStyle(disabled: boolean) {
  return {
    width: "100%",
    minHeight: 56,
    borderRadius: 16,
    border: `1px solid ${GOLD}`,
    background: disabled ? "rgba(224,184,106,0.25)" : GOLD,
    color: disabled ? FG : "#171006",
    fontSize: 18,
    fontWeight: 900,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.72 : 1,
  } as const;
}
