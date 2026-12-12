// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Remote token/NFT/news art is issuer-controlled. Loading it directly tells that
 * host the user's IP and exactly when a wallet screen opened, and a unique spam
 * URL can link the two. Send plain https art through SolPortal's guarded,
 * cached image route instead. Same-origin, data and blob previews never leave
 * the device/app, so they stay untouched; anything else gets the clean fallback.
 */
export function privateImageSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  if ((src.startsWith("/") && !src.startsWith("//")) || src.startsWith("data:image/") || src.startsWith("blob:")) return src;
  if (src.length > 2048) return null;
  try {
    const u = new URL(src);
    if (u.protocol !== "https:" || (u.port && u.port !== "443") || u.username || u.password) return null;
    return `/api/image?u=${encodeURIComponent(u.toString())}`;
  } catch {
    return null;
  }
}
