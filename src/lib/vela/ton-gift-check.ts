// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure TON Gift Check. Read-only. Identity is the item address.
 *
 * A TEP-62 item is proven only when get_nft_data says it is initialized and
 * the collection's get_nft_address_by_index returns this same item. Metadata
 * is untrusted and sanitized. Off-chain metadata links are not fetched.
 * Anycast addresses are not rewritten.
 *
 * Official Telegram gift status stays unknown while the pin list below is
 * empty. Do not fill it from a name, a marketplace, or memory. The only
 * price shown is one exact, still-open GetGems fixed-price listing read
 * through Toncenter and bound to this item and its on-chain owner. It is an
 * asking price, never "worth", a floor, or a valuation.
 *
 * Documented shapes, with the sale fields also checked read-only against
 * live Toncenter on 2026-12-14: TEP-62 methods and uint256 index,
 * https://docs.ton.org/contracts/standard/tokens/nft/nft-reference ;
 * get-method stack, https://docs.ton.org/tvm/get-method ;
 * Toncenter v3, https://docs.ton.org/api/v3/overview .
 * get_nft_data content is individual content. When membership is proven
 * and that content is unreadable or incomplete on-chain, the collection
 * get_nft_content may complete it; off-chain links are still never fetched.
 * Toncenter indexer name/art/traits are labelled indexer-supplied.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { Address, Cell, Dictionary, type Slice } from "@ton/core";
import { cleanNftText, safeNftImage } from "./ton-nfts.ts";
import { indexedToncenter } from "./ton-jettons.ts";
import { formatTon, tonAddressIdentity } from "./ton-parse.ts";

/**
 * Empty on purpose. An official Telegram, TON, or Fragment source has not
 * published the exact gift-collection addresses this wallet will pin.
 */
export const OFFICIAL_TELEGRAM_GIFT_COLLECTIONS: readonly string[] = [];

const LOOKS_OFFICIAL = /telegram|fragment|official gift|tg gift/i;
const INDEX = /^\d{1,78}$/;
const UINT256 = 1n << 256n;
const isUint256 = (n: bigint) => n >= 0n && n < UINT256;
/** Address cells are small. Anything larger is not parsed. */
const MAX_ADDRESS_BOC = 4096;
/** Item and collection content cells are untrusted. Cap before Cell.fromBase64. */
const MAX_CONTENT_BOC = 16384;
/** A listing above ten billion GRAM is not a plausible GRAM ask. */
const MAX_LISTING_NANO = 10_000_000_000n * 1_000_000_000n;

export type StackEntry = { type?: unknown; value?: unknown };
export type ContentKind = "on-chain" | "off-chain-unfetched" | "unreadable" | "missing";
export type OfficialGift = "unpinned" | "yes" | "no";

export type ParsedContent = {
  kind: ContentKind;
  name: string | null;
  description: string | null;
  image: string | null;
};

export type NftData =
  | {
      status: "initialized";
      index: string;
      collection: string | null;
      owner: string | null;
      content: ParsedContent;
      /** Internal only: bounded individual-content BOC for get_nft_content. Never copied into GiftCheck. */
      contentCell: string | null;
    }
  | { status: "not-initialized" };

export type IndexerNft = {
  owner: string | null;
  collection: string | null;
  collectionName: string | null;
  index: string | null;
  name: string | null;
  description: string | null;
  image: string | null;
  scam: boolean;
  nsfw: boolean;
  onSale: boolean | null;
  saleContract: string | null;
  auctionContract: string | null;
  realOwner: string | null;
  traits: { type: string; value: string }[];
};

/** One exact open GetGems fixed-price ask. Not worth, floor, or last sale. */
export type GiftListing = {
  priceNano: string;
  priceGram: string;
  saleContract: string;
  seller: string;
  source: "GetGems via Toncenter";
};

export type Royalty = { numerator: string; denominator: string; destination: string | null };

export type GiftCheck = {
  readOnly: true;
  item: string;
  provenNft: boolean;
  provenIndex: string | null;
  provenCollection: string | null;
  claimedCollection: string | null;
  provenOwner: string | null;
  claimedOwner: string | null;
  indexerOwner: string | null;
  ownerDisagreement: boolean;
  content: ParsedContent;
  indexerName: string | null;
  indexerDescription: string | null;
  indexerImage: string | null;
  indexerCollectionName: string | null;
  traits: { type: string; value: string }[];
  metadataDisagreement: boolean;
  royalty: Royalty | null;
  indexerScam: boolean;
  indexerNsfw: boolean;
  indexerOnSale: boolean | null;
  listing: GiftListing | null;
  official: OfficialGift;
  nameLooksOfficial: boolean;
  upstreamIncomplete: boolean;
  lines: string[];
  unknowns: string[];
  at: number;
};

const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const missingContent = (): ParsedContent => ({ kind: "missing", name: null, description: null, image: null });

function stackNum(entry: StackEntry | undefined): bigint | null {
  return entry?.type === "num" && typeof entry.value === "string" && /^(0x[0-9a-fA-F]{1,64}|\d{1,78})$/.test(entry.value)
    ? BigInt(entry.value)
    : null;
}

/** TVM true is -1. Toncenter v3 spells it "-0x1". Only that is initialized. */
function stackTrue(entry: StackEntry | undefined): boolean {
  return entry?.type === "num" && (entry.value === "-0x1" || entry.value === "-1");
}

function stackFalse(entry: StackEntry | undefined): boolean {
  return entry?.type === "num" && (entry.value === "0x0" || entry.value === "0");
}

function friendly(address: Address): string {
  return address.toString({ bounceable: true, testOnly: false });
}

function displayAccount(value: string | null): string | null {
  if (!value) return null;
  try {
    const address = Address.parse(value);
    if (address.workChain !== 0) return null;
    return friendly(address);
  } catch {
    return null;
  }
}

/** addr_std on workchain 0, or addr_none. Anycast and other types are refused. */
function readAddress(slice: Slice): { kind: "none" } | { kind: "addr"; address: Address } | null {
  if (slice.remainingBits < 2) return null;
  const type = slice.preloadUint(2);
  if (type === 0) {
    slice.loadUint(2);
    return slice.remainingBits === 0 && slice.remainingRefs === 0 ? { kind: "none" } : null;
  }
  if (type !== 2 || slice.remainingBits < 3 || slice.preloadUint(3) !== 4) return null;
  try {
    const address = slice.loadAddress();
    if (!address || address.workChain !== 0) return null;
    if (slice.remainingBits !== 0 || slice.remainingRefs !== 0) return null;
    return { kind: "addr", address };
  } catch {
    return null;
  }
}

function cellSlice(entry: StackEntry | undefined): Slice | null {
  if (!entry || (entry.type !== "cell" && entry.type !== "slice")) return null;
  if (typeof entry.value !== "string" || entry.value.length < 1 || entry.value.length > MAX_ADDRESS_BOC) return null;
  try {
    return Cell.fromBase64(entry.value).beginParse();
  } catch {
    return null;
  }
}

function readTextCell(cell: Cell): string | null {
  try {
    const slice = cell.beginParse();
    if (slice.remainingBits < 8 || slice.loadUint(8) !== 0) return null;
    return slice.loadStringTail();
  } catch {
    return null;
  }
}

function contentKey(name: string): Buffer {
  return Buffer.from(sha256(new TextEncoder().encode(name)));
}

export function parseContentCell(cell: Cell | null): ParsedContent {
  if (!cell) return missingContent();
  let slice: Slice;
  try {
    slice = cell.beginParse();
  } catch {
    return { kind: "unreadable", name: null, description: null, image: null };
  }
  if (slice.remainingBits < 8) return { kind: "unreadable", name: null, description: null, image: null };
  const tag = slice.loadUint(8);
  if (tag === 1) {
    try {
      slice.loadStringTail();
    } catch {
      return { kind: "unreadable", name: null, description: null, image: null };
    }
    return { kind: "off-chain-unfetched", name: null, description: null, image: null };
  }
  if (tag !== 0) return { kind: "unreadable", name: null, description: null, image: null };
  try {
    const dict = slice.loadDict(Dictionary.Keys.Buffer(32), Dictionary.Values.Cell());
    if (slice.remainingBits !== 0 || slice.remainingRefs !== 0) {
      return { kind: "unreadable", name: null, description: null, image: null };
    }
    const text = (key: string, max: number) => {
      const cell = dict.get(contentKey(key));
      return cell ? cleanNftText(readTextCell(cell), max) : null;
    };
    const imageCell = dict.get(contentKey("image"));
    return {
      kind: "on-chain",
      name: text("name", 64),
      description: text("description", 240),
      image: imageCell ? safeNftImage(readTextCell(imageCell)) : null,
    };
  } catch {
    return { kind: "unreadable", name: null, description: null, image: null };
  }
}

export function parseGetNftData(stack: unknown): NftData | null {
  if (!Array.isArray(stack) || stack.length !== 5) return null;
  const entries = stack as StackEntry[];
  if (stackFalse(entries[0])) return { status: "not-initialized" };
  if (!stackTrue(entries[0])) return null;
  const index = stackNum(entries[1]);
  if (index === null || !isUint256(index)) return null;
  const collectionSlice = cellSlice(entries[2]);
  const ownerSlice = cellSlice(entries[3]);
  if (!collectionSlice || !ownerSlice) return null;
  const collection = readAddress(collectionSlice);
  const owner = readAddress(ownerSlice);
  if (!collection || !owner) return null;
  const contentEntry = entries[4];
  let contentCell: Cell | null = null;
  if (contentEntry?.value != null) {
    if ((contentEntry.type !== "cell" && contentEntry.type !== "slice") || typeof contentEntry.value !== "string") return null;
    if (contentEntry.value.length < 1 || contentEntry.value.length > MAX_CONTENT_BOC) return null;
    try {
      contentCell = Cell.fromBase64(contentEntry.value);
    } catch {
      return null;
    }
  }
  return {
    status: "initialized",
    index: index.toString(),
    collection: collection.kind === "addr" ? friendly(collection.address) : null,
    owner: owner.kind === "addr" ? friendly(owner.address) : null,
    content: parseContentCell(contentCell),
    contentCell: contentCell && typeof contentEntry.value === "string" ? contentEntry.value : null,
  };
}

/** True when the returned address is this item. False when it is a different address. Null when unreadable. */
export function parseNftAddressByIndex(stack: unknown, item: string): boolean | null {
  const itemId = tonAddressIdentity(item);
  if (!itemId || !Array.isArray(stack) || stack.length !== 1) return null;
  const slice = cellSlice((stack as StackEntry[])[0]);
  if (!slice) return null;
  const address = readAddress(slice);
  if (!address || address.kind !== "addr") return null;
  return tonAddressIdentity(friendly(address.address)) === itemId;
}

export function parseRoyaltyParams(stack: unknown): Royalty | null {
  if (!Array.isArray(stack) || stack.length !== 3) return null;
  const entries = stack as StackEntry[];
  const numerator = stackNum(entries[0]);
  const denominator = stackNum(entries[1]);
  if (numerator === null || denominator === null || denominator === 0n || numerator > denominator || denominator > 1_000_000_000_000n) return null;
  const slice = cellSlice(entries[2]);
  if (!slice) return null;
  const destination = readAddress(slice);
  if (!destination) return null;
  return {
    numerator: numerator.toString(),
    denominator: denominator.toString(),
    destination: destination.kind === "addr" ? friendly(destination.address) : null,
  };
}

export function parseCollectionContentName(stack: unknown): string | null {
  if (!Array.isArray(stack) || stack.length !== 3) return null;
  const content = (stack as StackEntry[])[1];
  if (!content || (content.type !== "cell" && content.type !== "slice") || typeof content.value !== "string" || content.value.length < 1 || content.value.length > MAX_CONTENT_BOC) return null;
  try {
    return parseContentCell(Cell.fromBase64(content.value)).name;
  } catch {
    return null;
  }
}

/** Full TEP-64 content cell from get_nft_content, bounded like item content. */
export function parseFullContent(stack: unknown): ParsedContent | null {
  if (!Array.isArray(stack) || stack.length !== 1) return null;
  const entry = (stack as StackEntry[])[0];
  if (!entry || (entry.type !== "cell" && entry.type !== "slice") || typeof entry.value !== "string") return null;
  if (entry.value.length < 1 || entry.value.length > MAX_CONTENT_BOC) return null;
  try {
    return parseContentCell(Cell.fromBase64(entry.value));
  } catch {
    return null;
  }
}

export function parseIndexerItem(json: unknown, item: string): { row: IndexerNft | null } | null {
  const body = rec(json);
  const itemId = tonAddressIdentity(item);
  if (!body || !itemId || !Array.isArray(body.nft_items)) return null;
  const rows = body.nft_items
    .map(rec)
    .filter((row) => row && typeof row.address === "string" && tonAddressIdentity(row.address) === itemId);
  if (rows.length > 1) return { row: null };
  const row = rows[0];
  if (!row) return { row: null };
  const meta = rec(indexedToncenter(rec(body.metadata) ?? {}, itemId));
  const infos = Array.isArray(meta?.token_info) ? meta.token_info.map(rec) : [];
  const info = infos.find((entry) => entry?.type === "nft_items") ?? {};
  const extra = rec(info.extra) ?? {};
  const collection = typeof row.collection_address === "string" ? tonAddressIdentity(row.collection_address) : null;
  const collMeta = collection ? rec(indexedToncenter(rec(body.metadata) ?? {}, collection)) : null;
  const collInfo = (Array.isArray(collMeta?.token_info) ? collMeta.token_info.map(rec) : []).find(
    (entry) => entry?.type === "nft_collections",
  ) ?? {};
  const owner = typeof row.owner_address === "string" ? tonAddressIdentity(row.owner_address) : null;
  const scam = info.is_scam === true || collInfo.is_scam === true;
  const nsfw = info.is_nsfw === true || collInfo.is_nsfw === true;
  return {
    row: {
      owner: displayAccount(owner),
      collection: displayAccount(collection),
      collectionName: cleanNftText(collInfo.name, 64),
      index: typeof row.index === "string" && INDEX.test(row.index) && isUint256(BigInt(row.index)) ? row.index : null,
      name: cleanNftText(info.name, 64) ?? cleanNftText(extra.domain, 64), // TON DNS items carry only the domain
      description: cleanNftText(info.description, 240),
      image: scam || nsfw ? null : safeNftImage(extra._image_big) ?? safeNftImage(extra._image_medium) ?? safeNftImage(info.image),
      scam,
      nsfw,
      onSale: typeof row.on_sale === "boolean" ? row.on_sale : null,
      saleContract: displayAccount(typeof row.sale_contract_address === "string" ? tonAddressIdentity(row.sale_contract_address) : null),
      auctionContract: displayAccount(typeof row.auction_contract_address === "string" ? tonAddressIdentity(row.auction_contract_address) : null),
      realOwner: displayAccount(typeof row.real_owner === "string" ? tonAddressIdentity(row.real_owner) : null),
      traits: (Array.isArray(extra.attributes) ? extra.attributes.slice(0, 8) : []).flatMap((raw) => {
        const trait = rec(raw);
        const type = cleanNftText(trait?.trait_type, 32);
        const value = cleanNftText(trait?.value, 64);
        return type && value ? [{ type, value }] : [];
      }),
    },
  };
}

/**
 * Toncenter /nft/sales -> one open GetGems fixed-price ask, or null.
 * The row must be the exact sale contract asked for, for this exact item,
 * incomplete, with a valid seller and a bounded positive nanoton price.
 * Auctions, telemint, completed sales, and duplicates are refused. The
 * caller still binds the contract to the item's on-chain owner.
 */
export function parseGiftListing(json: unknown, item: string, saleContract: string): GiftListing | null {
  const body = rec(json);
  const itemId = tonAddressIdentity(item);
  const saleId = tonAddressIdentity(saleContract);
  if (!body || !itemId || !saleId || !Array.isArray(body.nft_sales)) return null;
  const rows = body.nft_sales.map(rec).filter(
    (row) => row && typeof row.address === "string" && tonAddressIdentity(row.address) === saleId,
  );
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const details = rec(row.details);
  const seller = displayAccount(typeof row.nft_owner_address === "string" ? tonAddressIdentity(row.nft_owner_address) : null);
  const contract = displayAccount(saleId);
  if (row.type !== "getgems_sale" || typeof row.nft_address !== "string" || tonAddressIdentity(row.nft_address) !== itemId) return null;
  if (!details || details.is_complete !== false || !seller || !contract) return null;
  // full_price is documented in nanotons. If Toncenter ever names a price
  // token/currency on the row, do not guess it is GRAM (GetGems v4 can also
  // price in jettons); Price unknown beats a wrong unit.
  if (Object.entries(details).some(([k, v]) => /jetton|token|currency/i.test(k) && v !== null && v !== undefined && v !== "")) return null;
  if (typeof details.full_price !== "string" || !/^[1-9]\d{0,18}$/.test(details.full_price)) return null;
  const nano = BigInt(details.full_price);
  if (nano <= 0n || nano > MAX_LISTING_NANO) return null;
  return { priceNano: nano.toString(), priceGram: formatTon(nano.toString()), saleContract: contract, seller, source: "GetGems via Toncenter" };
}

export function matchOfficialCollection(collection: string | null, list: readonly string[]): OfficialGift {
  if (list.length === 0) return "unpinned";
  const id = collection ? tonAddressIdentity(collection) : null;
  if (!id) return "no";
  return list.some((entry) => tonAddressIdentity(entry) === id) ? "yes" : "no";
}

function sameAccount(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const left = tonAddressIdentity(a);
  const right = tonAddressIdentity(b);
  return Boolean(left && right && left === right);
}

export function buildGiftCheck(input: {
  item: string;
  at: number;
  indexer: IndexerNft | null;
  chain: NftData | null;
  /** null when the back-pointer was not read. */
  pointsBack: boolean | null;
  royalty: Royalty | null;
  collectionName: string | null;
  readFailed: boolean;
  /** Collection get_nft_content, only read after the back-pointer. */
  fullContent?: ParsedContent | null;
  /** Parsed sale candidate; buildGiftCheck re-binds it before showing it. */
  listing?: GiftListing | null;
}): GiftCheck {
  const indexer = input.indexer;
  const chain = input.chain?.status === "initialized" ? input.chain : null;
  const pointsBack = input.pointsBack === true && chain !== null && chain.collection !== null;
  const provenCollection = pointsBack ? chain.collection : null;
  const provenIndex = pointsBack ? chain.index : null;
  const indexerOwner = indexer?.owner ?? null;
  const chainOwner = chain?.owner ?? null;
  const ownerDisagreement = Boolean(chainOwner && indexerOwner && !sameAccount(chainOwner, indexerOwner));
  const provenOwner = pointsBack && chainOwner && !ownerDisagreement ? chainOwner : null;
  const claimedOwner = !provenOwner && !ownerDisagreement ? chainOwner : null;
  // Defensive: royalty/collection name from an unconfirmed collection are dropped, not qualified into proof.
  const royalty = pointsBack ? input.royalty : null;
  const collectionName = pointsBack ? input.collectionName : null;
  const individual = chain?.content ?? missingContent();
  const full = pointsBack ? input.fullContent ?? null : null;
  const content: ParsedContent = full?.kind === "on-chain" && individual.kind !== "off-chain-unfetched"
    ? {
        kind: "on-chain",
        name: individual.name ?? full.name,
        description: individual.description ?? full.description,
        image: individual.image ?? full.image,
      }
    : full?.kind === "off-chain-unfetched" && individual.kind === "unreadable"
      ? full
      : { ...individual };
  const completedByCollection = Boolean(full?.kind === "on-chain" && (!individual.name || !individual.image) && (content.name || content.image));
  // A price is shown only for a proven member whose on-chain owner right
  // now is that exact sale contract. Indexer flag, name, or a stale sale
  // row alone never prices anything; scam-flagged items are not priced.
  const listing = pointsBack && input.listing && !indexer?.scam &&
    sameAccount(chainOwner, input.listing.saleContract) &&
    sameAccount(indexer?.saleContract ?? null, input.listing.saleContract) &&
    (!indexer?.realOwner || sameAccount(indexer.realOwner, input.listing.seller))
    ? input.listing
    : null;
  const hideArt = Boolean(indexer?.scam || indexer?.nsfw);
  const artHidden = hideArt && Boolean(content.image);
  if (hideArt) content.image = null;
  const indexerImage = hideArt ? null : indexer?.image ?? null;
  const metadataDisagreement = Boolean(
    (content.name && indexer?.name && content.name !== indexer.name) ||
      (content.description && indexer?.description && content.description !== indexer.description),
  );
  const official = matchOfficialCollection(provenCollection, OFFICIAL_TELEGRAM_GIFT_COLLECTIONS);
  const names = [content.name, indexer?.name, collectionName, indexer?.collectionName].filter(
    (name): name is string => Boolean(name),
  );
  const nameLooksOfficial = names.some((name) => LOOKS_OFFICIAL.test(name));
  const lines: string[] = [];
  const unknowns: string[] = [];

  if (input.chain?.status === "not-initialized") {
    lines.push("This contract is not initialized, so it was not proven to be an NFT item.");
  } else if (pointsBack && chain) {
    lines.push(
      chain.index.length <= 12
        ? `The collection confirmed this exact item, #${chain.index}.`
        : "The collection confirmed this exact item. Its internal index is a very long number, so it is not shown here.",
    );
    lines.push("A scam collection can point back at its own item. This proves membership in that collection only.");
  } else if (chain && chain.collection === null) {
    lines.push("This is a collection-less item. There is no collection to confirm it, so membership, owner, royalties, and collection name are not proven here.");
    unknowns.push("Collection membership");
  } else if (chain && input.pointsBack === false) {
    lines.push(
      "The named collection did not return this item. It was not proven to be in that collection.",
    );
    lines.push(`Claimed collection, not confirmed: ${chain.collection}.`);
  } else if (chain) {
    lines.push(
      "The named collection did not give a usable confirmation. Membership is not proven.",
    );
    unknowns.push("Collection membership");
  } else {
    lines.push("This address was not proven to be an NFT item whose collection confirms it.");
    unknowns.push("NFT item");
  }

  if (indexer?.index && chain && indexer.index !== chain.index) {
    lines.push("The indexer and the contract disagree on the item index. Only the contract index was checked with the collection.");
  }
  if (indexer?.collection && chain?.collection && !sameAccount(indexer.collection, chain.collection)) {
    lines.push("The indexer and the contract name different collections. Only the collection that confirmed this item counts.");
  }

  if (ownerDisagreement) {
    lines.push(
      "The contract owner and the indexer owner disagree. The current owner is not proven. The indexer may be stale.",
    );
    unknowns.push("Current owner");
  } else if (provenOwner) {
    lines.push(
      indexerOwner
        ? listing
          ? "Right now the item is held by its GetGems sale contract, not in the seller wallet."
          : "The contract and the indexer name the same current owner, shown below."
        : "The current owner is shown below. The indexer did not confirm an owner.",
    );
  } else if (claimedOwner) {
    lines.push("The contract names an owner, but membership was not confirmed, so that owner is not proven.");
    unknowns.push("Current owner");
  } else if (indexerOwner) {
    lines.push("Only the indexer names an owner. The contract read did not confirm it, so the current owner is not proven.");
    unknowns.push("Current owner");
  } else {
    lines.push("No owner was proven.");
    unknowns.push("Current owner");
  }

  if (content.kind === "on-chain") {
    lines.push(
      content.name
        ? `On-chain name: ${content.name}.`
        : "The on-chain content had no usable name.",
    );
    if (content.description) lines.push(content.description);
    if (completedByCollection) lines.push("The collection completed the on-chain name or picture for this exact item.");
    lines.push(artHidden ? "Art is hidden because the indexer flags this item or collection." : content.image ? "The picture above comes from the on-chain content." : "No usable on-chain picture.");
  } else if (content.kind === "off-chain-unfetched") {
    lines.push("The contract points to metadata outside the chain. SolPortal does not fetch that link; any name, picture, or traits above are the Toncenter indexer copy.");
    unknowns.push("Off-chain metadata");
  } else if (content.kind === "unreadable") {
    lines.push("The on-chain content was not a layout this check reads. It may be only a path or fragment.");
    unknowns.push("On-chain metadata");
  } else {
    lines.push("No item content cell was proven.");
    unknowns.push("On-chain metadata");
  }
  if (indexer?.name && indexer.name !== content.name) lines.push(`Indexer name: ${indexer.name}. Names can be copied; the contract address is the identity.`);
  if (indexer?.description && indexer.description !== content.description) lines.push(indexer.description);
  if (metadataDisagreement) lines.push("On-chain text and indexer text disagree. Neither one is chosen as the real name.");
  if (indexerImage && !content.image) lines.push("The picture above is indexer-supplied for this exact contract, not read from the item cell.");
  if (collectionName) lines.push(`Collection: ${collectionName}.`);
  else if (pointsBack && indexer?.collectionName) lines.push(`Collection, per the indexer: ${indexer.collectionName}.`);
  else unknowns.push("Collection name");

  if (royalty) {
    const dest = royalty.destination ?? "an empty destination";
    lines.push(
      `Collection royalty setting: ${royalty.numerator}/${royalty.denominator} to ${dest}. That is not a price, and it is not proof a marketplace pays it.`,
    );
  } else {
    lines.push("Royalties were not proven. A missing answer is not zero.");
    unknowns.push("Royalties");
  }

  if (listing) {
    lines.push(`Listed now: ${listing.priceGram} GRAM · GetGems via Toncenter. That is this seller asking price for this exact item, not what it is worth, not a floor, and not a promise anyone will pay it.`);
  } else {
    if (indexer?.auctionContract) lines.push("The indexer points to an auction. Auctions are not priced here.");
    else if (indexer?.onSale === true) lines.push("The indexer says this item is on sale, but no exact open GetGems fixed-price listing was proven for it.");
    lines.push("Price unknown. No exact open GetGems fixed-price listing was proven, and no floor or value is guessed. It may still be listed somewhere else.");
    unknowns.push("Price");
  }

  if (!indexer) {
    lines.push("The indexer did not return a usable item row. Scam and NSFW flags are unknown.");
  } else if (indexer.scam || indexer.nsfw) {
    if (indexer.scam) lines.push("Toncenter flags this item or its collection as scam. That flag is the indexer's, not a guarantee either way.");
    if (indexer.nsfw) lines.push("Toncenter flags this item or its collection as NSFW. Art is hidden.");
  } else {
    lines.push("No scam or NSFW flag was set by the indexer. An unset flag is not proof either way.");
  }

  if (official === "yes") lines.push("This collection is on the pinned official Telegram gift list.");
  else if (official === "no") {
    lines.push("This collection is not on the pinned official Telegram gift list.");
    if (nameLooksOfficial) {
      lines.push("The name looks like a Telegram or Fragment gift, but the collection address is not the pinned one. A name is not proof.");
    }
  } else {
    lines.push(
      "Not proven to be an official Telegram gift. No official collection list is pinned. A name, a marketplace, or a picture is not proof.",
    );
    if (nameLooksOfficial) {
      lines.push("The name mentions Telegram or Fragment. That still does not identify an official gift.");
    }
    unknowns.push("Official Telegram gift");
  }

  if (input.readFailed) {
    lines.push("A Toncenter read timed out, was rate-limited, or could not be read. Anything that read missed stays unknown.");
    lines.push(`This read is ${new Date(input.at).toISOString()}. It is not cached.`);
  } else {
    lines.push(`This read is ${new Date(input.at).toISOString()}. It is not cached. A later transfer is not shown here.`);
  }
  lines.push("Read-only. No buy, bid, sell, transfer, or signature. No floor, rarity, value, or profit is claimed.");

  return {
    readOnly: true,
    item: input.item,
    provenNft: pointsBack,
    provenIndex,
    provenCollection,
    claimedCollection: !pointsBack && chain ? chain.collection : null,
    provenOwner,
    claimedOwner,
    indexerOwner,
    ownerDisagreement,
    content,
    indexerName: indexer?.name ?? null,
    indexerDescription: indexer?.description ?? null,
    indexerImage,
    indexerCollectionName: pointsBack ? indexer?.collectionName ?? null : null,
    traits: !pointsBack || indexer?.scam || indexer?.nsfw ? [] : indexer?.traits ?? [],
    metadataDisagreement,
    royalty,
    indexerScam: indexer?.scam === true,
    indexerNsfw: indexer?.nsfw === true,
    indexerOnSale: indexer?.onSale ?? null,
    listing,
    official,
    nameLooksOfficial,
    upstreamIncomplete: input.readFailed,
    lines,
    unknowns,
    at: input.at,
  };
}
