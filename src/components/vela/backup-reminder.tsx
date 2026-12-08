// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";

export const SKIP_DELAY_S = 3;

/** Pencil writing a line on paper, drawn in. Decorative only. */
function PencilArt() {
  return (
    <svg viewBox="0 0 200 200" className="h-56 w-56" aria-hidden>
      <style>{`
        @keyframes bp-line { from { stroke-dashoffset: 110 } to { stroke-dashoffset: 5 } }
        @keyframes bp-pencil { 0%,100% { transform: translate(-105px,0) } 50% { transform: translate(0,0) } }
        .bp-line { stroke-dasharray: 110; animation: bp-line 2.4s ease-in-out infinite alternate }
        .bp-pencil { animation: bp-pencil 4.8s ease-in-out infinite }
        @media (prefers-reduced-motion: reduce) { .bp-line, .bp-pencil { animation: none } }
      `}</style>
      <path d="M40 150 L160 150 L170 162 L30 162 Z" fill="#f4efe4" />
      <line className="bp-line" x1="45" y1="146" x2="150" y2="146" stroke="#e0b86a" strokeWidth="3" strokeLinecap="round" />
      <g className="bp-pencil">
        <g transform="rotate(-8 150 146)">
          <rect x="143" y="40" width="14" height="92" rx="2" fill="#f4efe4" />
          <rect x="143" y="40" width="14" height="10" fill="#e0b86a" />
          <path d="M143 132 L157 132 L150 146 Z" fill="#c9a66b" />
          <path d="M147.5 141 L152.5 141 L150 146 Z" fill="#15130f" />
        </g>
      </g>
    </svg>
  );
}

/** Full screen, shown on app open while the active wallet still needs its backup. Skip unlocks after 3 s. */
export function BackupReminder({ onBackup, onSkip }: { onBackup: () => void; onSkip: () => void }) {
  const [wait, setWait] = useState(SKIP_DELAY_S);
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="backup-reminder-title" data-testid="backup-reminder" className="fixed inset-0 z-[60] flex flex-col bg-bg px-6 pt-[max(env(safe-area-inset-top),1rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)]">
      <div className="grid flex-1 place-items-center">
        <PencilArt />
      </div>
      <h2 id="backup-reminder-title" className="text-center text-2xl font-bold">Keep your funds safe</h2>
      <p className="mt-3 text-center text-base text-pretty text-muted">
        If you lose this phone or get logged out, only your recovery phrase can restore your wallet. Write it down now and don&apos;t risk losing everything.
      </p>
      <button type="button" onClick={onBackup} className="mt-6 h-14 w-full rounded-full bg-[#e0b86a] text-lg font-bold text-[#15130f] active:opacity-90">
        Back up now
      </button>
      <button
        type="button"
        onClick={onSkip}
        disabled={wait > 0}
        aria-live="polite"
        className="mt-3 h-14 w-full rounded-full bg-surface-2 text-lg font-bold text-fg disabled:opacity-50"
      >
        {wait > 0 ? `Skip for now (${wait})` : "Skip for now"}
      </button>
    </div>
  );
}
