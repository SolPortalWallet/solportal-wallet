// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pull the Thread: the claim link as a black matte envelope sewn shut with
 * gold thread. Presentation only — no amount, handle or secret is ever drawn
 * into the art, so every state is screenshot-safe.
 * Plate family: open (sender, flap up, seal seat un-pressed), sealed
 * (pressed wax only after a confirmed tx), opened (thread pulled), recalled
 * (take-back cut it), empty (nothing left, EMPTY stamp), request-open (an
 * ask, never sealed — no wax at all).
 */
export type ClaimEnvelopeState = "open" | "sealed" | "opened" | "recalled" | "empty" | "request-open" | "undeliverable";

const STITCHES = [0, 1, 2, 3, 4, 5, 6];

export function ClaimEnvelope({ state, className = "" }: { state: ClaimEnvelopeState; className?: string }) {
  const sewn = state === "sealed" || state === "recalled";
  return (
    <svg viewBox="0 0 320 220" role="img" aria-label={state === "sealed" ? "Sealed envelope" : state === "opened" ? "Opened envelope" : state === "recalled" ? "Recalled envelope" : state === "empty" ? "Empty envelope" : state === "undeliverable" ? "Undeliverable envelope" : state === "request-open" ? "Open request envelope" : "Envelope ready to seal"} className={className} data-testid={`claim-envelope-${state}`}>
      <defs>
        <linearGradient id="claim-env-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#241d14" />
          <stop offset="55%" stopColor="#14100b" />
          <stop offset="100%" stopColor="#0b0906" />
        </linearGradient>
        <radialGradient id="claim-env-wax" cx="42%" cy="38%" r="75%">
          <stop offset="0%" stopColor="#f3e3bd" />
          <stop offset="55%" stopColor="#e0b86a" />
          <stop offset="100%" stopColor="#8a6a2f" />
        </radialGradient>
      </defs>
      <ellipse cx="160" cy="202" rx="118" ry="10" fill="#000" opacity="0.55" />
      {/* body */}
      <rect x="30" y="52" width="260" height="142" rx="10" fill="url(#claim-env-body)" stroke="#e0b86a" strokeOpacity="0.45" />
      <path d="M30 62 L160 140 L290 62" fill="none" stroke="#e0b86a" strokeOpacity="0.28" />
      <path d="M30 194 L128 118 M290 194 L192 118" fill="none" stroke="#e0b86a" strokeOpacity="0.16" />
      {/* flap: up when open/opened, folded when sealed/recalled */}
      {state === "open" || state === "opened" || state === "empty" || state === "request-open" || state === "undeliverable" ? (
        <path d="M30 54 L160 6 L290 54 L160 92 Z" fill="#1c160f" stroke="#e0b86a" strokeOpacity="0.5" className="claim-flap-open" />
      ) : (
        <path d="M30 52 L290 52 L160 138 Z" fill="#1e1810" stroke="#e0b86a" strokeOpacity="0.55" />
      )}
      {/* gold stitches along the flap seam */}
      {sewn
        ? STITCHES.map((i) => {
            const x = 62 + i * 32;
            const y = 66 + Math.abs(i - 3) * -1 + (i < 3 ? i * 9 : (6 - i) * 9);
            return (
              <line
                key={i}
                x1={x - 7}
                y1={y + 6}
                x2={x + 7}
                y2={y - 6}
                stroke="#e0b86a"
                strokeWidth="3"
                strokeLinecap="round"
                className="claim-stitch"
                style={{ animationDelay: `${i * 90}ms` }}
              />
            );
          })
        : null}
      {state === "opened"
        ? STITCHES.map((i) => {
            const x = 62 + i * 32;
            const y = 66 + (i < 3 ? i * 9 : (6 - i) * 9);
            return <circle key={i} cx={x} cy={y} r="2.4" fill="#e0b86a" opacity="0.55" />;
          })
        : null}
      {/* wax: pressed only when sealed/recalled; open shows the un-pressed
          seat, request-open has no wax (an ask is never sealed), empty and
          opened show the broken halves. */}
      {state === "request-open" ? (
        <g transform="rotate(-6 160 118)">
          <rect x="104" y="102" width="112" height="32" rx="4" fill="none" stroke="#e0b86a" strokeWidth="2.2" strokeDasharray="5 4" />
          <text x="160" y="124" textAnchor="middle" fontFamily="monospace" fontSize="15" fontWeight="700" letterSpacing="3" fill="#e0b86a">REQUEST</text>
        </g>
      ) : state === "open" ? (
        <>
          <circle cx="160" cy="118" r="24" fill="none" stroke="#e0b86a" strokeOpacity="0.55" strokeDasharray="4 5" />
          <circle cx="160" cy="118" r="17" fill="none" stroke="#e0b86a" strokeOpacity="0.35" />
        </>
      ) : state === "empty" || state === "opened" || state === "undeliverable" ? (
        <>
          <path d="M160 94 a24 24 0 0 0 0 48 l-6 -12 8 -10 -8 -12 Z" fill="url(#claim-env-wax)" stroke="#6e5322" opacity="0.85" />
          <path d="M166 96 a24 24 0 0 1 2 44 l-8 -12 8 -10 -8 -12 Z" fill="url(#claim-env-wax)" stroke="#6e5322" opacity="0.6" />
        </>
      ) : (
        <>
          <circle cx="160" cy="132" r="24" fill="url(#claim-env-wax)" stroke="#6e5322" className={state === "sealed" ? "claim-wax-press" : undefined} />
          <circle cx="160" cy="132" r="17" fill="none" stroke="#6e5322" strokeOpacity="0.7" />
          <path d="M148 126 h24 M150 133 h20 M152 140 h16" stroke="#5c451d" strokeWidth="3.4" strokeLinecap="round" />
        </>
      )}
      {state === "empty" || state === "undeliverable" ? (
        <g transform="rotate(-9 160 76)">
          <rect x="104" y="60" width="112" height="32" rx="4" fill="none" stroke="#c96a5a" strokeWidth="2.4" />
          <text x="160" y="82" textAnchor="middle" fontFamily="monospace" fontSize={state === "empty" ? 17 : 11} fontWeight="700" letterSpacing={state === "empty" ? 5 : 2} fill="#c96a5a">{state === "empty" ? "EMPTY" : "UNDELIVERABLE"}</text>
        </g>
      ) : null}
      {/* loose thread */}
      {state !== "recalled" && state !== "empty" && state !== "request-open" && state !== "undeliverable" ? (
        <path d="M182 142 C 214 168, 244 150, 262 184 C 272 202, 258 212, 240 208" fill="none" stroke="#e0b86a" strokeWidth="2.4" strokeLinecap="round" className={state === "sealed" ? "claim-thread-sway" : undefined} />
      ) : state === "recalled" ? (
        <>
          <path d="M182 142 C 196 154, 202 160, 208 172" fill="none" stroke="#e0b86a" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M236 196 C 248 188, 258 190, 266 200" fill="none" stroke="#e0b86a" strokeWidth="2.4" strokeLinecap="round" opacity="0.7" />
          <g transform="rotate(-9 160 96)">
            <rect x="92" y="80" width="136" height="32" rx="4" fill="none" stroke="#c96a5a" strokeWidth="2.4" />
            <text x="160" y="102" textAnchor="middle" fontFamily="monospace" fontSize="17" fontWeight="700" letterSpacing="4" fill="#c96a5a">
              RECALLED
            </text>
          </g>
        </>
      ) : null}
    </svg>
  );
}
