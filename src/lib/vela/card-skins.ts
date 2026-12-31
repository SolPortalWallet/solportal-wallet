// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
export type CardSkinId = "cathedral-guard" | "mountain-flight" | "temple-coin" | "rooftop-moon" | "classic";

export type CardSkin = {
  id: CardSkinId;
  name: string;
  /** Engraved artwork; `null` keeps the plain gold-on-dark Classic card. */
  src: string | null;
  tone: "light" | "dark";
};

/** Joe's four Solomon wallet cards (2026-12-22), in his order. The picker is exactly these. */
export const CARD_SKINS: CardSkin[] = [
  { id: "cathedral-guard", name: "Cathedral Guard", src: "/skins/cathedral-guard.svg", tone: "light" },
  { id: "mountain-flight", name: "Mountain Flight", src: "/skins/mountain-flight.svg", tone: "dark" },
  { id: "temple-coin", name: "Temple Coin", src: "/skins/temple-coin.svg", tone: "dark" },
  { id: "rooftop-moon", name: "Rooftop Moon", src: "/skins/rooftop-moon.svg", tone: "dark" },
];

/**
 * Plain gold-on-dark fallback for artwork that cannot load. Not a picker card anymore —
 * Joe replaced the card set with the four Solomon cards above — so a saved "classic" (or any
 * replaced id) resolves to the default, and only an art-load failure draws this.
 */
const CLASSIC_SKIN: CardSkin = { id: "classic", name: "Classic", src: null, tone: "dark" };

export const DEFAULT_CARD_SKIN: CardSkinId = "cathedral-guard";
export const DEFAULT_CARD_SKIN_SRC = "/skins/cathedral-guard.svg";

/** Key used when no account exists yet (fresh install). */
export const GLOBAL_SKIN_KEY = "_global";

export function cardSkinById(id: string | null | undefined): CardSkin {
  return CARD_SKINS.find((skin) => skin.id === id) ?? CARD_SKINS.find((skin) => skin.id === DEFAULT_CARD_SKIN)!;
}

/**
 * The last explicit pick wins on every card surface. Older builds saved a
 * per-account skin beside the global pick; letting that stale account entry
 * win made the picker check move while Home kept the old artwork (Joe demo,
 * 2026-12-31). Account entries remain only as a legacy fallback when no
 * global pick exists.
 */
export function resolveCardSkin(map: Record<string, string> | undefined, accountId: string | null): CardSkin {
  const saved = map ?? {};
  const global = CARD_SKINS.find((skin) => skin.id === saved[GLOBAL_SKIN_KEY]);
  if (global) return global;
  return cardSkinById(accountId ? saved[accountId] : undefined);
}

/**
 * Pure rule: the skin to actually draw when a piece of card artwork failed to load. Only the
 * picture that failed is dropped, and it drops to Classic (the plain gold-on-dark card, no
 * picture), never to another skin the user didn't pick. A failure remembered for some other
 * picture, or none at all, leaves the picked skin alone, so picking a new style starts fresh.
 * Decoration fails soft: seen on device in Telegram's WebView, where pictures that had just
 * loaded on one screen failed on the next (see the art tiles in more-ui.tsx).
 */
export function cardSkinAfterArtError(skin: CardSkin, failedSrc: string | null): CardSkin {
  if (!skin.src || skin.src !== failedSrc) return skin;
  return CLASSIC_SKIN;
}

/**
 * Pure rule: how big a balance may be set on the card. The card's number is 38px, which fits a
 * short USD total, but a coin balance can carry 9 decimals ("0.001482482 GRAM", or more whole
 * coins in front). Long balances step down instead of being cut off, so every digit the chain
 * reported stays on the card; nothing is rounded here.
 */
export function balanceCardAmountClass(text: string): string {
  if (text.length <= 10) return "";
  if (text.length <= 14) return "text-[28px]";
  if (text.length <= 18) return "text-[22px]";
  return "text-[18px]";
}
