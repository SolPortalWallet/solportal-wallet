// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Pure read-only TON NFT parser (Toncenter v3 /nft/items). Metadata is untrusted: sanitized, links stripped, identity is the contract address. */
import { tonAddressIdentity } from "./ton-parse.ts";
import { indexedToncenter, sanitizeJettonText } from "./ton-jettons.ts";

export type TonNft = {
  address: string; index: string | null; name: string | null; description: string | null;
  image: string | null; collectionAddress: string | null; collectionName: string | null;
  scam: boolean; nsfw: boolean; onSale: boolean;
  traits: { type: string; value: string }[];
  /** Exact open GetGems fixed-price ask, filled by the server batch read. */
  listedGram: string | null;
  /** Toncenter has no bounded batch exact-item completed-sale read, so this stays unknown. */
  lastSoldGram: string | null;
  saleContract: string | null;
};
export type TonNfts = { owner: string; items: TonNft[]; offset: number; nextOffset: number | null; truncated: boolean; at: number };
/** Card prices are evidence, not placeholders: unknown rows are omitted entirely. */
export function giftPriceRows(listed: string | null, lastSold: string | null): { label: "Listed" | "Last sold"; value: string }[] {
  const rows: { label: "Listed" | "Last sold"; value: string }[] = [];
  if (listed?.trim()) rows.push({ label: "Listed", value: listed });
  if (lastSold?.trim()) rows.push({ label: "Last sold", value: lastSold });
  return rows;
}
/** Flagged art stays hidden even if a caller passes a URL; a failed proxy load gets the SolPortal fallback, never the browser's broken-image icon. */
export function giftArtKind(flagged: boolean | undefined, src: string | null, failed: boolean): "flagged" | "image" | "fallback" {
  return flagged ? "flagged" : src && !failed ? "image" : "fallback";
}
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
    // Held rows are owner-pinned. Listed rows (include_on_sale) are pinned
    // the other way: real_owner is this wallet and the current owner is the
    // exact sale/auction contract the indexer names. Anything looser drops.
    const currentOwner = typeof r.owner_address === "string" ? tonAddressIdentity(r.owner_address) : null;
    const realOwner = typeof r.real_owner === "string" ? tonAddressIdentity(r.real_owner) : null;
    const saleContract = typeof r.sale_contract_address === "string" ? tonAddressIdentity(r.sale_contract_address) : null;
    const auctionContract = typeof r.auction_contract_address === "string" ? tonAddressIdentity(r.auction_contract_address) : null;
    const held = currentOwner === ownerId;
    const listed = r.on_sale === true && realOwner === ownerId && Boolean(currentOwner) && currentOwner !== ownerId && currentOwner !== id && (currentOwner === saleContract || currentOwner === auctionContract);
    if (!id || seen.has(id) || (!held && !listed)) continue;
    seen.add(id);
    const info = infoFor(j, id, "nft_items"), extra = rec(info.extra) ?? {};
    const collAddr = typeof r.collection_address === "string" && tonAddressIdentity(r.collection_address) ? r.collection_address : null;
    const coll = infoFor(j, collAddr ? tonAddressIdentity(collAddr) : null, "nft_collections");
    const scam = info.is_scam === true || coll.is_scam === true, nsfw = info.is_nsfw === true || coll.is_nsfw === true;
    out.push({
      address: r.address,
      index: typeof r.index === "string" && /^\d{1,20}$/.test(r.index) ? r.index : null,
      name: cleanNftText(info.name, 64), description: cleanNftText(info.description, 240),
      // Toncenter's processed image first; flagged items never show art.
      image: scam || nsfw ? null : safeNftImage(extra._image_medium) ?? safeNftImage(info.image),
      collectionAddress: collAddr, collectionName: cleanNftText(coll.name, 64),
      scam, nsfw, onSale: listed,
      traits: scam || nsfw ? [] : (Array.isArray(extra.attributes) ? extra.attributes.slice(0, 8) : []).flatMap((raw) => {
        const trait = rec(raw); const type = cleanNftText(trait?.trait_type, 32); const value = cleanNftText(trait?.value, 64);
        return type && value ? [{ type, value }] : [];
      }),
      listedGram: null, lastSoldGram: null,
      saleContract: listed && saleContract && currentOwner === saleContract ? String(r.sale_contract_address) : null,
    });
  }
  // Clean items first, flagged spam last.
  return out.sort((a, b) => Number(a.scam || a.nsfw) - Number(b.scam || b.nsfw));
}
