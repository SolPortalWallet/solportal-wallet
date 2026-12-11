// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * The quote status line under the cross-chain amount boxes, or null when no line should show.
 *
 * A typed amount that cannot be used ("0", ".", over the cap, too many decimals) already gets
 * the red checkSend reason ("Enter an amount.") right above this line, so the status must not
 * repeat it. An empty box has no red reason, so it keeps the neutral prompt. A usable amount
 * always keeps its quote state, even when a distinct red reason (balance, rent dust) also shows.
 */
export function xchainQuoteStatusText({
  input,
  amount,
  quoteError,
  hasQuote,
}: {
  /** Raw amount box text. */
  input: string;
  /** parseXchainAmount(input): the usable amount, or null. */
  amount: string | null;
  quoteError: string | null;
  hasQuote: boolean;
}): string | null {
  if (!amount) return input ? null : "Enter an amount";
  if (quoteError) return "Quote unavailable";
  return hasQuote ? "Live" : "Getting a quote…";
}
