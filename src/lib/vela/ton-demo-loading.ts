// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Loading guard for /ton-connect-demo (2026-12-11 iPhone report: the button stayed on
 * "Loading the TON Connect SDK…" with an empty log, through a refresh).
 *
 * What was proved, and what was not: the production build hydrates and the SDK becomes ready
 * in headless Chromium, with the real CSP header and with the service worker controlling the
 * page; the built SDK chunk also constructs a connector in a Safari-like environment (no
 * Buffer/process). A *rejected* dynamic import() cannot explain the phone screenshot either:
 * the old catch wrote the error into the visible log, and the log said "Nothing yet." So on
 * that phone either hydration never ran, or the dynamic import() promise never settled.
 * WebKit could not be run here (missing host libraries), so which of those two it was is
 * unproven — the fix removes both silent paths instead of betting on one:
 *  - the SDK is a static import of the demo route's own lazy chunk (no second dynamic
 *    import() in an effect, no Vite preload helper; the wallet still never loads it), and
 *  - this watchdog is a plain inline script, not React: if hydration itself never happens,
 *    the page still says so and offers a reload instead of loading forever.
 */
export const TON_DEMO_CONNECT_ID = "ton-demo-connect";
export const TON_DEMO_STUCK_ID = "ton-demo-stuck";
export const TON_DEMO_WATCHDOG_MS = 12_000;
export const TON_DEMO_RESTORE_TIMEOUT_MS = 10_000;

/** Inline (nonce'd by TanStack), no imports, no network: reveal the stuck note if still loading. */
export const TON_DEMO_WATCHDOG_JS =
  `(function(){setTimeout(function(){try{var b=document.getElementById('${TON_DEMO_CONNECT_ID}');` +
  `var s=document.getElementById('${TON_DEMO_STUCK_ID}');` +
  `if(s&&(!b||b.getAttribute('data-state')==='loading'))s.hidden=false;}catch(e){}},${TON_DEMO_WATCHDOG_MS});})();`;

/** Rejects if `promise` has not settled in `ms`, so a hung restore is reported, never silent. */
export async function withTonDemoTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s.`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
