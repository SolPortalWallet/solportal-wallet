// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Pure read-only TON NFT parser (Toncenter v3 /nft/items). Metadata is untrusted: sanitized, links stripped, identity is the contract address. */
import { tonAddressIdentity } from "./ton-parse.ts";
import { indexedToncenter, sanitizeJettonText } from "./ton-jettons.ts";

export type TonNft = {
  address: string; index: string | null; name: string | null; description: string | null;
  image: string | null; collectionAddress: string | null; collectionName: string | null;
  scam: boolean; nsfw: boolean; onSale: boolean;
};
export type TonNfts = { owner: string; items: TonNft[]; truncated: boolean; at: number };
const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
/** Spam NFTs advertise in name/description: drop URLs and @handles from display text. */
export const cleanNftText = (v: unknown, max: number) => {
  const s = sanitizeJettonText(v, max * 2);
  if (!s) return null;
  const out = s.replace(/https?:\/\/\S+/gi, "").replace(/\b[\w-]+\.(?:com|io|xyz|me|org|net|app|fun|site|link)\b\S*/gi, "").replace(/@[\w]{3,}/g, "").replace(/\s+/g, " ").trim();
  return out ? [...out].slice(0, max).join("") : null;
};
/** Only plain https images, no credentials, no data/svg/script tricks. */
export function safeNftImage(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 600) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || (u.port && u.port !== "443") || u.username || u.password) return null;
    // Art is fetched only through the SSRF-guarded image proxy, but obvious
    // local/private targets never even become a URL the app carries.
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return null;
    if (/\.(?:svg|html?|js|php)$/i.test(u.pathname)) return null;
    return u.toString();
  } catch { return null; }
}
const infoFor = (j: Record<string, unknown>, id: string | null, type: string) => {
  if (!id) return {};
  const meta = rec(indexedToncenter(rec(j.metadata) ?? {}, id));
  const infos = Array.isArray(meta?.token_info) ? meta.token_info : [];
  return infos.map(rec).find((x) => x?.type === type) ?? {};
};

export function parseTonNfts(json: unknown, owner: string, limit = 100): TonNft[] | null {
  const j = rec(json), ownerId = tonAddressIdentity(owner);
  if (!j || !ownerId || !Array.isArray(j.nft_items)) return null;
  const out: TonNft[] = []; const seen = new Set<string>();
  for (const raw of j.nft_items.slice(0, limit)) {
    const r = rec(raw); if (!r || typeof r.address !== "string") continue;
    const id = tonAddressIdentity(r.address);
    // Only rows the indexer actually attributes to this owner.
    if (!id || seen.has(id) || typeof r.owner_address !== "string" || tonAddressIdentity(r.owner_address) !== ownerId) continue;
    seen.add(id);
    const info = infoFor(j, id, "nft_items"), extra = rec(info.extra) ?? {};
    const collAddr = typeof r.collection_address === "string" && tonAddressIdentity(r.collection_address) ? r.collection_address : null;
    const coll = infoFor(j, collAddr ? tonAddressIdentity(collAddr) : null, "nft_collections");
    const scam = info.is_scam === true || coll.is_scam === true, nsfw = info.is_nsfw === true;
    out.push({
      address: r.address,
      index: typeof r.index === "string" && /^\d{1,20}$/.test(r.index) ? r.index : null,
      name: cleanNftText(info.name, 64), description: cleanNftText(info.description, 240),
      // Toncenter's processed image first; flagged items never show art.
      image: scam || nsfw ? null : safeNftImage(extra._image_medium) ?? safeNftImage(info.image),
      collectionAddress: collAddr, collectionName: cleanNftText(coll.name, 64),
      scam, nsfw, onSale: r.on_sale === true,
    });
  }
  // Clean items first, flagged spam last.
  return out.sort((a, b) => Number(a.scam || a.nsfw) - Number(b.scam || b.nsfw));
}
