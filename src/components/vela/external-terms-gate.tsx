// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Current-Terms/18+ clickwrap for an outside wallet (/burn and X-ray owner actions).
 *
 * The same acknowledgement as the internal mainnet wallet (terms-ack.ts), so agreeing
 * once covers both and nobody sees a double prompt. Read-only scans never come through
 * here: this only stands in front of connecting or signing with somebody else's wallet.
 * Declining keeps the page read-only, with Review Terms as the way back. The code in
 * external-wallets.ts refuses connect and signing too, whatever a screen showed.
 *
 * The copy props exist for the claim receiver, who may be pasting an address or making a
 * wallet rather than connecting an outside one. Defaults are the outside-wallet wording,
 * unchanged; the checkbox, 18+ line and failed-save-stays-closed rule never vary.
 */
import { useState } from "react";
import { PRIVACY_URL, TERMS_URL } from "../../../extension/src/shared/networks.ts";

export function ExternalTermsGate({
  onAccept,
  title = "Before you connect a wallet",
  body = "SolPortal asks once for the current Terms before an outside wallet connects or signs on mainnet. Read-only scans stay free.",
  declinedTitle = "No wallet connected",
  declinedBody = "Read-only scans still work. Review the current Terms whenever you are ready.",
  saveError = "SolPortal couldn't save that on this device. No wallet was connected.",
}: {
  onAccept: () => boolean;
  title?: string;
  body?: string;
  declinedTitle?: string;
  declinedBody?: string;
  saveError?: string;
}) {
  const [checked, setChecked] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (declined)
    return (
      <div data-testid="external-terms-declined" className="mt-4 rounded-control border border-[#e0b86a]/35 px-3 py-3">
        <p className="font-semibold">{declinedTitle}</p>
        <p className="mt-1 text-xs text-pretty text-muted">{declinedBody}</p>
        <button
          type="button"
          onClick={() => setDeclined(false)}
          className="mt-3 flex h-12 w-full items-center justify-center rounded-control border border-[#e0b86a]/70 px-4 text-base font-semibold text-[#e0b86a]"
        >
          Review Terms
        </button>
      </div>
    );
  return (
    <div data-testid="external-terms-gate" className="mt-4 rounded-control border border-[#e0b86a]/35 px-3 py-3">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-xs text-pretty text-muted">
        {body}
      </p>
      <label className="mt-3 flex items-start gap-3 rounded-control border border-line px-3 py-3 text-sm">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-0.5 size-5 shrink-0 accent-[#e0b86a]"
        />
        <span className="min-w-0">
          I agree to the{" "}
          <a href={TERMS_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">
            Terms of Service
          </a>{" "}
          and{" "}
          <a href={PRIVACY_URL} target="_blank" rel="noreferrer" className="font-semibold text-[#e0b86a] underline">
            Privacy Policy
          </a>
          . I am 18 or older (SolPortal is 18+ only, with no parent-or-guardian exception), and I understand that I&apos;m responsible for my
          recovery phrase and that transactions are final.
        </span>
      </label>
      {error ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setDeclined(true)} className="h-12 rounded-control border border-line px-3 text-base font-semibold">
          Not now
        </button>
        <button
          type="button"
          disabled={!checked}
          onClick={() => {
            if (!onAccept()) setError(saveError);
          }}
          className="h-12 rounded-control bg-[#e0b86a] px-3 text-base font-bold text-[#15130f] disabled:opacity-40"
        >
          Agree
        </button>
      </div>
    </div>
  );
}
