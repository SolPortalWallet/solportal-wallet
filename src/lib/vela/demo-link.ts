// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * The shareable Practice demo link: app.solportalwallet.com/?demo=1
 *
 * Pure rules only. Entering the demo reuses the existing Practice mode: the
 * app writes the plain "sandbox" network preference (network.ts), which
 * never touches the Mainnet Wallet vault, its keys or its unlock state —
 * useWalletNetwork already withholds the unlocked keypair off mainnet.
 * A stranger with no wallet lands on the onboarding Practice step; a device
 * with a Mainnet Wallet lands in Practice mode with the Mainnet pill (and
 * More › Settings › Practice mode) as the way back. The param is consumed
 * once and stripped from the URL, so returning to Mainnet and reloading
 * does not bounce the user back into the demo. Telegram has no Practice
 * mode, so the link is ignored there and the stored preference is left
 * exactly as the web left it. Caps, fees, signer and claim logic are not
 * involved: Practice money actions are the existing simulated ones.
 */

/** True only for exactly one demo param with the exact value "1". Anything else is ignored. */
export function isDemoLink(search: string): boolean {
  try {
    const values = new URLSearchParams(search).getAll("demo");
    return values.length === 1 && values[0] === "1";
  } catch {
    return false;
  }
}

/** The search string with every demo param removed; other params keep their order and values. */
export function withoutDemoParam(search: string): string {
  try {
    const params = new URLSearchParams(search);
    params.delete("demo");
    const rest = params.toString();
    return rest ? `?${rest}` : "";
  } catch {
    return search;
  }
}

export type DemoLinkPlan = { kind: "wait" } | { kind: "ignore" } | { kind: "enter"; clearWatch: boolean };

/**
 * Pure rule for one page load:
 * - "wait": the store has not rehydrated yet, so a watched address could
 *   still be restored over the demo — decide again once hydrated;
 * - "ignore": not the exact demo link, or Telegram (no Practice there);
 * - "enter": switch this device to Practice. clearWatch drops only the
 *   watched-address pick (the account stays saved in the wallets list),
 *   because a watched real address would otherwise win Home over the demo.
 */
export function demoLinkPlan(input: { search: string; telegram: boolean; hydrated: boolean; watching: boolean }): DemoLinkPlan {
  if (!isDemoLink(input.search) || input.telegram) return { kind: "ignore" };
  if (!input.hydrated) return { kind: "wait" };
  return { kind: "enter", clearWatch: input.watching };
}
