// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
export type CardSkinId = "skull-king" | "portal-dragon" | "moon" | "classic";

export type CardSkin = {
  id: CardSkinId;
  name: string;
  /** Engraved artwork; `null` keeps the plain gold-on-dark Classic card. */
  src: string | null;
  tone: "light" | "dark";
};

export const CARD_SKINS: CardSkin[] = [
  { id: "skull-king", name: "Skull King", src: "/skins/skull-king.webp", tone: "light" },
  { id: "portal-dragon", name: "Portal Dragon", src: "/skins/portal-dragon.webp", tone: "dark" },
  { id: "moon", name: "Moon", src: "/skins/moon.webp", tone: "dark" },
  { id: "classic", name: "Classic", src: null, tone: "dark" },
];

export const DEFAULT_CARD_SKIN: CardSkinId = "skull-king";
export const DEFAULT_CARD_SKIN_SRC = "/skins/skull-king.webp";

/** Key used when no account exists yet (fresh install). */
export const GLOBAL_SKIN_KEY = "_global";

export function cardSkinById(id: string | null | undefined): CardSkin {
  return CARD_SKINS.find((skin) => skin.id === id) ?? CARD_SKINS.find((skin) => skin.id === DEFAULT_CARD_SKIN)!;
}

/** Per-wallet skin, falling back to the last global pick, then the default. */
export function resolveCardSkin(map: Record<string, string> | undefined, accountId: string | null): CardSkin {
  const saved = map ?? {};
  return cardSkinById((accountId ? saved[accountId] : undefined) ?? saved[GLOBAL_SKIN_KEY]);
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
  return cardSkinById("classic");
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
