// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { FormEvent, RefObject } from "react";
import { GiveawayPracticeSender } from "@/components/vela/giveaway-practice-sender";

export type DropTestSeedPhase = "idle" | "seeding" | "error" | "seeded";

const GOLD = "#e0b86a";
const FG = "#f5ead2";
const MUTED = "#cbb98f";

export function DropTestSeedPageView({
  phase,
  message,
  testUrl,
  expiresAt,
  copied,
  inputRef,
  winningEntryRef,
  claimWindowRef,
  onSeed,
  onCopy,
  onReset,
}: {
  phase: DropTestSeedPhase;
  message: string | null;
  testUrl: string | null;
  expiresAt: number | null;
  copied: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  winningEntryRef: RefObject<HTMLInputElement | null>;
  claimWindowRef: RefObject<HTMLInputElement | null>;
  onSeed: (event: FormEvent<HTMLFormElement>) => void;
  onCopy: () => void;
  onReset: () => void;
}) {
  const busy = phase === "seeding";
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
        <div
          role="alert"
          style={{
            border: `1px solid ${GOLD}`,
            borderRadius: 14,
            padding: "12px 14px",
            background: "rgba(224,184,106,0.12)",
            fontWeight: 800,
            lineHeight: 1.35,
          }}
        >
          TEST ONLY — no prize. Only trust app.solportalwallet.com.
        </div>

        <p style={{ color: GOLD, letterSpacing: 3, fontWeight: 800, margin: "28px 0 8px", fontSize: 13 }}>
          SOLPORTAL OPERATOR
        </p>
        <h1 style={{ fontSize: 42, lineHeight: 1.02, margin: "0 0 12px" }}>Seed fake counter</h1>
        <p style={{ color: MUTED, fontSize: 18, lineHeight: 1.45, margin: "0 0 22px" }}>
          One closed preset-50 test. It expires 10 minutes after seeding, so seed only when the tester is ready.
        </p>

        <section style={cardStyle} aria-label="Seed fake counter">
          {phase === "seeded" && testUrl ? (
            <>
              <h2 style={h2Style}>Test seeded</h2>
              <p style={{ ...bodyStyle, marginTop: 0 }}>
                Share this link privately with the tester.
                {expiresAt
                  ? ` Expires ${new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
                  : ""}
              </p>
              <p
                style={{
                  overflowWrap: "anywhere",
                  lineHeight: 1.45,
                  border: "1px solid rgba(224,184,106,0.45)",
                  borderRadius: 12,
                  padding: "12px 14px",
                  background: "rgba(0,0,0,0.35)",
                }}
              >
                {testUrl}
              </p>
              <button type="button" onClick={onCopy} style={buttonStyle(false)}>
                {copied ? "Copied" : "Copy link"}
              </button>
              <a
                href={testUrl}
                style={{
                  ...buttonStyle(false),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  textDecoration: "none",
                  marginTop: 12,
                  boxSizing: "border-box",
                }}
              >
                Open test
              </a>
              <button
                type="button"
                onClick={onReset}
                style={{ ...buttonStyle(false), marginTop: 12, background: "transparent", color: FG }}
              >
                Seed another
              </button>
            </>
          ) : (
            <form onSubmit={onSeed}>
              <label htmlFor="drop-test-seed-token" style={{ display: "block", fontWeight: 800, marginBottom: 10 }}>
                Seed token
              </label>
              <input
                id="drop-test-seed-token"
                ref={inputRef}
                type="password"
                name="operator-code"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={busy}
                placeholder="Paste seed token"
                style={{
                  width: "100%",
                  minHeight: 56,
                  borderRadius: 14,
                  border: "1px solid rgba(224,184,106,0.65)",
                  background: "rgba(0,0,0,0.45)",
                  color: FG,
                  padding: "0 14px",
                  fontSize: 17,
                  boxSizing: "border-box",
                  marginBottom: 14,
                }}
              />
              <label htmlFor="drop-test-winning-entry" style={{ display: "block", fontWeight: 800, marginBottom: 10 }}>
                Winner entry (optional, test harness)
              </label>
              <input
                id="drop-test-winning-entry"
                ref={winningEntryRef}
                type="number"
                name="winning-entry"
                inputMode="numeric"
                min={1}
                max={50}
                step={1}
                autoComplete="off"
                disabled={busy}
                placeholder="Blank = weighted draw 1-50"
                style={fieldStyle}
              />
              <label htmlFor="drop-test-claim-window" style={{ display: "block", fontWeight: 800, marginBottom: 10 }}>
                Claim window ms (optional, test harness)
              </label>
              <input
                id="drop-test-claim-window"
                ref={claimWindowRef}
                type="number"
                name="claim-window-ms"
                inputMode="numeric"
                min={60000}
                max={1800000}
                step={1000}
                autoComplete="off"
                disabled={busy}
                placeholder="Blank = 120000 (2 min)"
                style={fieldStyle}
              />
              <button type="submit" disabled={busy} style={buttonStyle(busy)}>
                {busy ? "Seeding…" : "Seed test"}
              </button>
              <p style={{ color: MUTED, lineHeight: 1.45, margin: "14px 0 0" }}>
                The token clears from this page as soon as you tap Seed test. If seeding fails, paste it again.
              </p>
            </form>
          )}

          {message ? (
            <p
              role={phase === "error" ? "alert" : "status"}
              style={{
                border: "1px solid rgba(224,184,106,0.45)",
                borderRadius: 14,
                padding: "12px 14px",
                lineHeight: 1.45,
                background: "rgba(0,0,0,0.35)",
                margin: "16px 0 0",
              }}
            >
              {message}
            </p>
          ) : null}
        </section>

        <div style={{ marginTop: 18 }}>
          <GiveawayPracticeSender />
        </div>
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

const fieldStyle = {
  width: "100%",
  minHeight: 56,
  borderRadius: 14,
  border: "1px solid rgba(224,184,106,0.65)",
  background: "rgba(0,0,0,0.45)",
  color: FG,
  padding: "0 14px",
  fontSize: 17,
  boxSizing: "border-box",
  marginBottom: 14,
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
