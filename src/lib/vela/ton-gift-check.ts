// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure TON Gift Check. Read-only. Identity is the item address.
 *
 * A TEP-62 item is proven only when get_nft_data says it is initialized and
 * the collection's get_nft_address_by_index returns this same item. Metadata
 * is untrusted and sanitized. Off-chain metadata links are not fetched.
 * Anycast addresses are not rewritten.
 *
 * Official Telegram gifts and sales stay unknown while the pin lists below
 * are empty. Do not fill them from a name, a marketplace, or memory.
 *
 * Documented shapes only (no live Toncenter proof yet; tests are self-built
 * mocks until a phone check): TEP-62 methods and uint256 index,
 * https://docs.ton.org/contracts/standard/tokens/nft/nft-reference ;
 * get-method stack, https://docs.ton.org/tvm/get-method ;
 * Toncenter v3, https://docs.ton.org/api/v3/overview .
 * get_nft_data content is individual content. This check does not call the
 * collection get_nft_content, so it never claims full TEP-64 metadata.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { Address, Cell, Dictionary, type Slice } from "@ton/core";
import { cleanNftText, safeNftImage } from "./ton-nfts.ts";
import { indexedToncenter } from "./ton-jettons.ts";
import { tonAddressIdentity } from "./ton-parse.ts";

/**
 * Empty on purpose. An official Telegram, TON, or Fragment source has not
 * published the exact gift-collection addresses this wallet will pin.
 */
export const OFFICIAL_TELEGRAM_GIFT_COLLECTIONS: readonly string[] = [];
/**
 * Empty on purpose. A sale is proven only for a pinned sale contract whose
 * code, seller, NFT, and GRAM price all match. None are pinned.
 */
export const PINNED_SALE_CONTRACTS: readonly { address: string; codeHash: string }[] = [];

const LOOKS_OFFICIAL = /telegram|fragment|official gift|tg gift/i;
const INDEX = /^\d{1,78}$/;
const UINT256 = 1n << 256n;
const isUint256 = (n: bigint) => n >= 0n && n < UINT256;
/** Address cells are small. Anything larger is not parsed. */
const MAX_ADDRESS_BOC = 4096;
/** Item and collection content cells are untrusted. Cap before Cell.fromBase64. */
const MAX_CONTENT_BOC = 16384;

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
  metadataDisagreement: boolean;
  royalty: Royalty | null;
  indexerScam: boolean;
  indexerNsfw: boolean;
  indexerOnSale: boolean | null;
  sale: "unknown";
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
      name: cleanNftText(info.name, 64),
      description: cleanNftText(info.description, 240),
      image: scam || nsfw ? null : safeNftImage(extra._image_medium) ?? safeNftImage(info.image),
      scam,
      nsfw,
      onSale: typeof row.on_sale === "boolean" ? row.on_sale : null,
    },
  };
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
  const content = chain?.content ?? missingContent();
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
    lines.push("get_nft_data says this contract is not initialized. It was not proven to be a TEP-62 item.");
  } else if (pointsBack && chain) {
    lines.push(
      `This item answers get_nft_data as an initialized NFT, index ${chain.index}, and the collection's get_nft_address_by_index returns this same item.`,
    );
    lines.push(`Proven collection: ${chain.collection}.`);
    lines.push("A scam collection can point back at its own item. This proves membership in that collection only.");
  } else if (chain && chain.collection === null) {
    lines.push("get_nft_data says this is an initialized collection-less item. There is no collection to point back, so membership, owner, royalties, and collection name are not proven here.");
    unknowns.push("Collection membership");
  } else if (chain && input.pointsBack === false) {
    lines.push(
      "get_nft_data returned a collection and index, but get_nft_address_by_index did not return this item. It was not proven to be in that collection.",
    );
    lines.push(`Claimed collection, not confirmed: ${chain.collection}.`);
  } else if (chain) {
    lines.push(
      "get_nft_data returned a collection and index, but the collection did not return a usable back-pointer. Membership is not proven.",
    );
    unknowns.push("Collection membership");
  } else {
    lines.push("This address was not proven to be an initialized TEP-62 item whose collection points back at it.");
    unknowns.push("TEP-62 item");
  }

  if (indexer?.index && chain && indexer.index !== chain.index) {
    lines.push(
      `The indexer index is ${indexer.index} and the contract index is ${chain.index}. The back-pointer was checked only at the contract index.`,
    );
  }
  if (indexer?.collection && chain?.collection && !sameAccount(indexer.collection, chain.collection)) {
    lines.push("The indexer collection and the contract collection disagree. Only a confirmed back-pointer is treated as the collection.");
  }

  if (ownerDisagreement) {
    lines.push(
      "The contract owner and the indexer owner disagree. The current owner is not proven. The indexer may be stale.",
    );
    unknowns.push("Current owner");
  } else if (provenOwner) {
    lines.push(
      indexerOwner
        ? `Current owner from get_nft_data, and the indexer names the same account: ${provenOwner}.`
        : `Owner from get_nft_data: ${provenOwner}. The indexer did not confirm an owner.`,
    );
  } else if (claimedOwner) {
    lines.push(`Contract-claimed owner, not proven: ${claimedOwner}. Membership was not confirmed, so this is not a proven owner.`);
    unknowns.push("Current owner");
  } else if (indexerOwner) {
    lines.push(`Indexer owner: ${indexerOwner}. The contract read did not confirm it, so the current owner is not proven.`);
    unknowns.push("Current owner");
  } else {
    lines.push("No owner was proven.");
    unknowns.push("Current owner");
  }

  if (content.kind === "on-chain") {
    lines.push(
      content.name
        ? `Individual item content name (not full collection get_nft_content): ${content.name}.`
        : "Individual item content was read and had no usable name. Full collection get_nft_content was not read.",
    );
    if (content.description) lines.push(`Individual item content description: ${content.description}.`);
    lines.push(artHidden ? "Art is hidden because the indexer flags this item or collection." : content.image ? "Individual-content art is an https image and is shown through the image proxy." : "No usable individual-content image.");
  } else if (content.kind === "off-chain-unfetched") {
    lines.push("Metadata is an off-chain link. It was not fetched. The link is not shown.");
    unknowns.push("Off-chain metadata");
  } else if (content.kind === "unreadable") {
    lines.push("The individual item content was not a metadata layout this check reads. It may be only a path or fragment; full collection get_nft_content was not read.");
    unknowns.push("On-chain metadata");
  } else {
    lines.push("No item content cell was proven.");
    unknowns.push("On-chain metadata");
  }
  if (indexer?.name) lines.push(`Indexer name, not proven from the item cell: ${indexer.name}.`);
  if (indexer?.description) lines.push(`Indexer description, not proven from the item cell: ${indexer.description}.`);
  if (metadataDisagreement) lines.push("On-chain text and indexer text disagree. Neither one is chosen as the real name.");
  if (indexerImage && !content.image) lines.push("Art shown is indexer-supplied, not proven from the item cell, and is fetched through the image proxy.");
  if (collectionName) lines.push(`Collection content name: ${collectionName}.`);
  else unknowns.push("Collection name");

  if (royalty) {
    const dest = royalty.destination ?? "an empty destination";
    lines.push(
      `royalty_params fraction is ${royalty.numerator}/${royalty.denominator} to ${dest}. That is not a price, and it is not proof a marketplace pays it.`,
    );
  } else {
    lines.push("Royalties were not proven. A missing royalty_params result is not zero.");
    unknowns.push("Royalties");
  }

  if (indexer?.onSale === true) lines.push("The indexer says this item is on sale. That flag is not a sale.");
  else if (indexer?.onSale === false) lines.push("The indexer does not say this item is on sale. That is not proof it is unlisted.");
  else lines.push("The indexer did not return a sale flag.");
  lines.push(
    "Sale is unknown. No sale contract is pinned, so the contract, its code, the seller, this NFT, and a GRAM price were not proven.",
  );
  unknowns.push("Sale");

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
  lines.push("Read-only. No buy, bid, sell, transfer, or signature. No floor, rarity, or profit is claimed.");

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
    metadataDisagreement,
    royalty,
    indexerScam: indexer?.scam === true,
    indexerNsfw: indexer?.nsfw === true,
    indexerOnSale: indexer?.onSale ?? null,
    sale: "unknown",
    official,
    nameLooksOfficial,
    upstreamIncomplete: input.readFailed,
    lines,
    unknowns,
    at: input.at,
  };
}
