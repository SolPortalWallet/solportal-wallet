// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Official Coinbase blue/white mark, nominative use to identify Coinbase checkout. */
export function CoinbaseMark() {
  return (
    <div
      role="img"
      aria-label="Coinbase"
      data-coinbase-mark
      className="flex h-16 w-40 flex-col items-center justify-center rounded-2xl bg-[#0052ff] text-white shadow-[0_10px_28px_rgba(0,82,255,0.35)]"
    >
      <svg viewBox="0 0 48 48" className="h-7 w-7" aria-hidden="true" focusable="false">
        <path
          fill="currentColor"
          d="M24 4a20 20 0 1 0 14.14 34.14l-7.07-7.07A10 10 0 1 1 31.07 16.93l7.07-7.07A20 20 0 0 0 24 4Z"
        />
      </svg>
      <span className="-mt-0.5 text-[17px] leading-none font-bold tracking-[-0.03em]">coinbase</span>
    </div>
  );
}
