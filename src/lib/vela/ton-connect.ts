// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON Connect 2.0, wallet side, Telegram only: the pure protocol shapes and parsers.
 *
 * Protocol source: ton-blockchain/ton-connect `spec/` and docs.ton.org, checked 2026-12-11.
 * Nothing here touches keys, the network or storage. Session encryption is ton-connect-crypto.ts,
 * the bridge and sealed session store are ton-connect-client.ts, the manifest proxy is
 * ton-connect-manifest.server.ts, and everything that signs (ton_proof, the multi-message
 * signer and the one payload policy both the sheet and the signer use) lives in the keystore
 * chunk, mainnet-multichain.ts.
 *
 * Beta scope, on purpose: connect (+ ton_proof), disconnect, sendTransaction with at most
 * 4 messages under the existing signer caps (75 GRAM total, 50 USDT total) carrying no payload,
 * a text comment (native messages may also carry an address-bound stateInit, checked in
 * the signer), or a USDT transfer to this wallet's own jetton wallet, and SignData for
 * bounded plain TEXT only (shown verbatim; binary and cell stay refused). No SignMessage, no
 * EmbeddedRequest, no contract calls, no other jettons or NFTs. SolPortal is open beta and
 * not independently audited; the caps are the point, not a detail.
 *
 * Error codes (spec): 0 unknown, 1 bad request, 2 manifest not found, 3 manifest content,
 * 100 unknown app, 300 user declined, 400 method not supported. Consistent local rule for
 * sendTransaction: malformed or mismatched input, the wrong network, a money cap,
 * insufficient balance and an expired request are 1 (Test Runner launch 1443 proved the
 * old 400/0 answers wrong); an unsupported method or shape this beta does not do (items,
 * extra_currency, an opaque payload) stays 400.
 */
import { formatTon, tonAddressIdentity } from "./ton-parse.ts";

export const TON_CONNECT_BRIDGE = "https://connect.ton.org/bridge";
/** Must match the future wallets-list `app_name`. Do not rename casually. */
export const TON_CONNECT_APP_NAME = "solportal";
/** No single exported app version constant exists (more-view has a local display string), so no second stale copy. */
export const TON_CONNECT_APP_VERSION = "beta";
export const TON_CONNECT_NETWORK = "-239"; // mainnet, a STRING in the protocol; testnet is "-3"
export const TON_CONNECT_MAX_MESSAGES = 4;
export const TON_CONNECT_MAX_SESSIONS = 10;
export const TON_CONNECT_SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const TON_CONNECT_FEATURES = [
  { name: "SendTransaction", maxMessages: TON_CONNECT_MAX_MESSAGES, extraCurrencySupported: false },
  // Text ONLY: binary is opaque and a cell's dApp-supplied TL-B schema can label fields
  // misleadingly, so neither is advertised or signed in this beta.
  { name: "SignData", types: ["text"] },
] as const;
export const TON_CONNECT_SIGN_DATA_MAX_TEXT_BYTES = 1024;
/** Absent valid_until: the same short lifetime as a plain send. */
export const TON_CONNECT_DEFAULT_VALID_UNTIL_SECONDS = 120;
/**
 * Longest TON Connect signature SolPortal will make. The current normative spec
 * (ton-blockchain/ton-connect spec/rpc.md, checked 2026-12-14) sets no maximum — only
 * "reject after this moment" — and official docs/Test Runner use +600s, so the old 120s
 * cap silently rewrote valid requests (launch 1443: +180s and +600s BoCs graded wrong).
 * 900s signs those exactly with clock-skew room, while a far-future request is capped
 * to 15 minutes of device time, not a long-lived signed seqno. The keystore signer
 * re-bounds to the same 900s (mainnet-multichain.ts; tests pin both).
 */
export const TON_CONNECT_MAX_VALID_UNTIL_SECONDS = 900;
/**
 * The spec text calls ton_proof `timestamp` a string; the SDK and every wallet in the wild
 * send a number, and verifiers read a number. SolPortal sends a NUMBER. This constant is the
 * one place that conflict is decided.
 */
export const TON_PROOF_TIMESTAMP_IS_NUMBER = true;
export const TON_PROOF_MAX_DOMAIN_BYTES = 128;
export const TON_PROOF_MAX_PAYLOAD_BYTES = 128;

/**
 * Canonical wire wording for manifest connect_errors. The sheet keeps its plain
 * sentence; the bridge gets these exact strings. Evidence: Test Runner launch 1443
 * graded a fake app URL against "App manifest contains invalid app url" verbatim,
 * and the spec names code 2 "App manifest not found" (spec/connect.md). No URL,
 * host or other request detail ever rides in a wire message.
 */
export const TON_CONNECT_MANIFEST_NOT_FOUND = "App manifest not found";
export const TON_CONNECT_MANIFEST_CONTENT = "App manifest content error";
export const TON_CONNECT_INVALID_APP_URL = "App manifest contains invalid app url";
export const TON_CONNECT_MANIFEST_WIRE_MESSAGES = [
  TON_CONNECT_MANIFEST_NOT_FOUND, TON_CONNECT_MANIFEST_CONTENT, TON_CONNECT_INVALID_APP_URL,
] as const;
/**
 * First wallet event id in a session. The spec only asks for an increasing counter,
 * but launch 1443 read our id 0 connect_error as "id is missing" (a falsy check on
 * their side), so counting starts at 1 and the stored next id follows it.
 */
export const TON_CONNECT_FIRST_EVENT_ID = 1;

export class TonConnectError extends Error {
  readonly code: number;
  /** Exact protocol wording for the bridge, when it differs from the sheet sentence. */
  readonly wireMessage: string;
  constructor(code: number, message: string, wireMessage: string = message) {
    super(message);
    this.code = code;
    this.wireMessage = wireMessage;
  }
}
const bad = (message: string) => new TonConnectError(1, message);
const unsupported = (message: string) => new TonConnectError(400, message);

const CLIENT_ID = /^[0-9a-f]{64}$/;
export const isTonConnectClientId = (v: unknown): v is string => typeof v === "string" && CLIENT_ID.test(v);

/* ---------------- launch links ---------------- */

export type TonConnectRequest = {
  manifestUrl: string;
  /** ton_proof payload the app asked for, or null when it did not ask. */
  proofPayload: string | null;
  /** Item names this wallet does not know; answered with per-item 400 errors, never ignored. */
  unknownItems: string[];
};

export type TonConnectLaunch =
  | { kind: "connect"; dAppId: string; request: TonConnectRequest }
  /** Existing-session open link: an id and no request. Queued bridge messages are the point. */
  | { kind: "open"; dAppId: string }
  | { kind: "error"; dAppId: string | null; code: number; message: string };

/**
 * Telegram `startapp=tonconnect-<PACKED>` packing (SDK): percent-encode each component
 * (including -._~), join as a query string, then & -> -, = -> __, % -> --. Not base64.
 * Exported so tests pin the round trip against the decoder below.
 */
export function packTonConnectStartParam(params: Record<string, string>): string {
  const enc = (s: string) =>
    encodeURIComponent(s).replace(/[-._~!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  const query = Object.entries(params).map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&");
  return `tonconnect-${query.replaceAll("&", "-").replaceAll("=", "__").replaceAll("%", "--")}`;
}

/** Decode a packed start param, or null when it is not one. Order matters: --, then __, then -. */
export function unpackTonConnectStartParam(value: string | null | undefined): URLSearchParams | null {
  if (!value || !value.startsWith("tonconnect-")) return null;
  const packed = value.slice("tonconnect-".length);
  if (!packed || packed.length > 8192) return new URLSearchParams();
  return new URLSearchParams(packed.replaceAll("--", "%").replaceAll("__", "=").replaceAll("-", "&"));
}

function parseConnectRequest(raw: string): TonConnectRequest {
  if (raw.length > 4096) throw bad("That connect request is too large.");
  let j: unknown;
  try { j = JSON.parse(raw); } catch { throw bad("That connect request couldn't be read."); }
  const r = j as { manifestUrl?: unknown; items?: unknown } | null;
  if (!r || typeof r !== "object" || typeof r.manifestUrl !== "string" || r.manifestUrl.length > 1024 || !Array.isArray(r.items))
    throw bad("That connect request couldn't be read.");
  let manifest: URL;
  try { manifest = new URL(r.manifestUrl); } catch { throw bad("That app's manifest address isn't valid."); }
  if (manifest.protocol !== "https:") throw bad("That app's manifest must be https.");
  if (r.items.length < 1 || r.items.length > 8) throw bad("That connect request couldn't be read.");
  let addr = 0;
  let proofPayload: string | null = null;
  const unknownItems: string[] = [];
  for (const item of r.items as { name?: unknown; network?: unknown; payload?: unknown }[]) {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || item.name.length > 64) throw bad("That connect request couldn't be read.");
    if (item.name === "ton_addr") {
      addr++;
      if (item.network !== undefined && item.network !== TON_CONNECT_NETWORK)
        throw unsupported("SolPortal connects to TON mainnet only.");
    } else if (item.name === "ton_proof") {
      if (proofPayload !== null || typeof item.payload !== "string") throw bad("That connect request couldn't be read.");
      if (new TextEncoder().encode(item.payload).length > TON_PROOF_MAX_PAYLOAD_BYTES)
        throw bad("That app's proof payload is too long.");
      proofPayload = item.payload;
    } else if (!unknownItems.includes(item.name)) unknownItems.push(item.name);
  }
  if (addr !== 1) throw bad("That connect request doesn't ask for a TON address.");
  return { manifestUrl: r.manifestUrl, proofPayload, unknownItems };
}

/**
 * One launch, from query-shaped params (a direct universal link, or an unpacked Telegram
 * start param). `ret`, `trace_id` and `e` are deliberately ignored: v1 never opens an
 * arbitrary return URL, and EmbeddedRequest is not advertised. Null means "not TON Connect".
 */
export function parseTonConnectParams(params: URLSearchParams): TonConnectLaunch | null {
  const id = params.get("id");
  const r = params.get("r");
  if (id === null && r === null) return null;
  if (!isTonConnectClientId(id)) return { kind: "error", dAppId: null, code: 1, message: "That connect link isn't valid." };
  const v = params.get("v");
  if (v !== null && v !== "2") return { kind: "error", dAppId: id, code: 400, message: "SolPortal speaks TON Connect 2 only." };
  if (r === null) return { kind: "open", dAppId: id };
  if (v !== "2") return { kind: "error", dAppId: id, code: 1, message: "That connect link isn't valid." };
  try {
    return { kind: "connect", dAppId: id, request: parseConnectRequest(r) };
  } catch (e) {
    return { kind: "error", dAppId: id, code: e instanceof TonConnectError ? e.code : 1, message: e instanceof Error ? e.message : "That connect request couldn't be read." };
  }
}

/**
 * The launch a VERIFIED Telegram page load carries, from the start_param
 * inside its HMAC-signed initData and nowhere else.
 *
 * Telegram also puts a direct link's startapp in the unsigned GET parameter
 * tgWebAppStartParam (core.telegram.org/bots/webapps), and this parser used
 * to read that copy first. The re-audit showed why that cannot stand: anyone
 * holding a still-fresh genuine initData could pair it with a different
 * unsigned Connect request, so verification proved "Telegram signed some
 * launch", not this request. The server now returns the signed start_param
 * (mini-app.ts) and only that value reaches here. A normal Mini App open
 * (no start_param, or one that is not TON Connect) is null: the host still
 * serves already-connected sessions over the bridge, it just takes no new
 * request from the URL. There is deliberately no direct-query entry point;
 * TON Connect in SolPortal is Telegram only.
 */
export function tonConnectLaunchFromSignedStartParam(startParam: string | null | undefined): TonConnectLaunch | null {
  const packed = unpackTonConnectStartParam(startParam);
  if (!packed) return null;
  return parseTonConnectParams(packed) ?? { kind: "error", dAppId: null, code: 1, message: "That connect link isn't valid." };
}

/**
 * What the host does with a launch right now. Pure so the phone sequence is testable:
 * a request that arrives while locked WAITS (it is never dropped or consumed), and the
 * same launch is handled once the wallet is unlocked and its sessions are loaded.
 */
export function tonConnectLaunchStep(
  launch: TonConnectLaunch | null,
  wallet: "loading" | "locked" | "no-phrase" | "ok",
  sessionsLoaded: boolean,
): "none" | "error" | "wait" | "no-phrase" | "handle" {
  if (!launch) return "none";
  if (launch.kind === "error") return "error";
  if (wallet === "loading" || wallet === "locked") return "wait";
  if (wallet === "no-phrase") return "no-phrase";
  return sessionsLoaded ? "handle" : "wait";
}

/**
 * TON Connect device platform. SolPortal is a web wallet in Telegram's WebView on
 * every OS, never a native iPhone/Android/Mac app, so the truthful DeviceInfo
 * platform is "browser" whatever Telegram reports. Evidence: launch 1443
 * [Mobile Browser] Connect expected "browser" and graded "iphone" Invalid.
 * Features stay exactly what the wallet does (no ExtraCurrency, no contract calls)
 * even though that test's truncated features predicate also failed; we do not
 * advertise support we refuse at signing time to satisfy a predicate we cannot see.
 */
export function tonConnectPlatform(_tgPlatform?: string | null | undefined): string {
  return "browser";
}

/* ---------------- manifest ---------------- */

export type TonConnectManifest = { url: string; name: string; iconUrl: string; termsOfUseUrl?: string; privacyPolicyUrl?: string };

function httpsUrl(v: unknown, max = 1024): string | null {
  if (typeof v !== "string" || v.length > max) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password ? v : null;
  } catch { return null; }
}

/** Validate a fetched manifest's content. Throws code 3 (manifest content error). */
export function validateTonConnectManifest(json: unknown): TonConnectManifest {
  const m = json as Record<string, unknown> | null;
  const fail = () => { throw new TonConnectError(3, "That app's manifest isn't valid.", TON_CONNECT_MANIFEST_CONTENT); };
  if (!m || typeof m !== "object") fail();
  const url = httpsUrl(m!.url);
  // A bad app URL is its own wire error (launch 1443 grades the exact string);
  // every other content problem keeps the generic content error.
  if (!url) throw new TonConnectError(3, "That app's manifest isn't valid.", TON_CONNECT_INVALID_APP_URL);
  const iconUrl = httpsUrl(m!.iconUrl);
  const name = typeof m!.name === "string" ? m!.name.trim() : "";
  // eslint-disable-next-line no-control-regex
  if (!iconUrl || !name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) fail();
  const out: TonConnectManifest = { url: url!, name, iconUrl: iconUrl! };
  for (const k of ["termsOfUseUrl", "privacyPolicyUrl"] as const) {
    if (m![k] !== undefined) {
      const v = httpsUrl(m![k]);
      if (!v) fail();
      out[k] = v!;
    }
  }
  return out;
}

/**
 * The domain a ton_proof is signed for: the hostname of manifest.url, and nothing odd.
 * No IP hosts, no bare names, no unusual port (a proof for example.com:8443 must not read
 * as a proof for example.com), at most 128 UTF-8 bytes.
 */
export function tonProofDomain(manifestUrlValue: string): string {
  let u: URL;
  try { u = new URL(manifestUrlValue); } catch { throw bad("That app's address isn't valid."); }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || (u.port !== "" && u.port !== "443") || !host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("["))
    throw bad("That app's domain can't be used for signing.");
  if (new TextEncoder().encode(host).length > TON_PROOF_MAX_DOMAIN_BYTES) throw bad("That app's domain is too long.");
  return host;
}

/**
 * Who a manifest actually is. The spec lets a manifest live at any reachable https URL
 * (docs.ton.org, TON Connect get-started) and `manifest.url` is only a CLAIM inside it:
 * a file hosted anywhere can copy a real app's name, icon and URL. The one thing TLS
 * proves is the host that served the final manifest (after redirects), so a domain is
 * proven ONLY when that final host is exactly the claimed `manifest.url` host.
 *
 * Policy (fail closed for signatures, compatible for payments): ton_proof and SignData
 * are refused unless the domain is proven, because those signatures are bound to a domain
 * and a fake manifest must never mint a login proof for someone else's. Connecting and
 * decoded, capped transactions stay allowed for a cross-host manifest (CDN / app.-vs-apex
 * manifests are legitimate and common), with the real serving host shown prominently and
 * the name/icon labelled unproven. Residual, inherent to deep links: this proves who
 * served the manifest, not who sent the link or holds a proof payload — a link pointing
 * at a real app's real manifest reads as that app, so the sheets say to check the host and
 * that you started the request.
 */
export type TonConnectIdentity = {
  /** Final host that served the manifest (TLS), or null for a pre-check session / bad URL. */
  manifestHost: string | null;
  /** Host the manifest claims to be (`manifest.url`), proven or not. */
  claimedHost: string;
  /** The only domain ton_proof/SignData may be signed for, or null = refuse to sign. */
  signingDomain: string | null;
};

export function tonConnectIdentity(manifest: TonConnectManifest, manifestFinalUrl: string | null | undefined): TonConnectIdentity {
  let claimedHost = manifest.url;
  try { claimedHost = new URL(manifest.url).hostname.toLowerCase(); } catch { /* display the raw claim */ }
  let manifestHost: string | null = null;
  if (typeof manifestFinalUrl === "string") {
    try {
      const u = new URL(manifestFinalUrl);
      if (u.protocol === "https:" && (u.port === "" || u.port === "443") && !u.username && !u.password)
        manifestHost = u.hostname.toLowerCase();
    } catch { /* unproven */ }
  }
  let claimed: string | null = null;
  try { claimed = tonProofDomain(manifest.url); } catch { /* IP / odd port / over-long: never a signing domain */ }
  return { manifestHost, claimedHost, signingDomain: claimed !== null && manifestHost === claimed ? claimed : null };
}

export const TON_CONNECT_UNPROVEN_DOMAIN =
  "That app's domain isn't proven: its manifest was not served by the domain it claims. SolPortal won't sign a login proof or text for it.";

/**
 * The TON side of one Connect USDT message, in plain words for the sheet. TEP-74: the
 * attached TON is NOT all refundable gas — `forward_ton_amount` is paid to the USDT
 * recipient with the transfer notification and does not come back, jetton/network fees
 * come out of the rest, and only what is left returns to the response address (the
 * signer requires that to be this wallet). The exact leftover is not knowable before
 * execution (fees/storage), so the sheet shows the exact attached and forwarded amounts
 * and the remainder BEFORE fees, never a promised refund.
 */
export function usdtTonSheetLines(args: { attachedNano: bigint; forwardNano: bigint; response: string }): string[] {
  const ton = (n: bigint) => `${formatTon(n.toString())} GRAM`;
  return [
    `${ton(args.attachedNano)} attached to your USDT wallet — not all of it is gas.`,
    args.forwardNano > 0n
      ? `${ton(args.forwardNano)} of it is forwarded to the USDT recipient and does not come back.`
      : "0 GRAM is forwarded to the USDT recipient.",
    `${ton(args.attachedNano - args.forwardNano)} remains before jetton and network fees; what is left after those fees returns to ${args.response} (your wallet).`,
  ];
}

/* ---------------- events and RPC replies ---------------- */

export type TonConnectAccount = { address: string; publicKey: string; walletStateInit: string; friendly: string };
export type TonProof = { timestamp: number; domain: { lengthBytes: number; value: string }; signature: string; payload: string };

export function buildConnectEvent(args: {
  id: number;
  account: TonConnectAccount;
  proof: TonProof | null;
  /** Set when ton_proof was asked for but refused (unproven domain): a per-item 400, never silent. */
  proofError?: string | null;
  unknownItems: string[];
  platform: string;
}): Record<string, unknown> {
  const items: Record<string, unknown>[] = [
    { name: "ton_addr", address: args.account.address, network: TON_CONNECT_NETWORK, publicKey: args.account.publicKey, walletStateInit: args.account.walletStateInit },
  ];
  if (args.proof) items.push({ name: "ton_proof", proof: args.proof });
  else if (args.proofError) items.push({ name: "ton_proof", error: { code: 400, message: args.proofError } });
  for (const name of args.unknownItems) items.push({ name, error: { code: 400, message: "Not supported by SolPortal beta." } });
  return {
    event: "connect",
    id: args.id,
    payload: {
      items,
      device: {
        platform: args.platform,
        appName: TON_CONNECT_APP_NAME,
        appVersion: TON_CONNECT_APP_VERSION,
        maxProtocolVersion: 2,
        features: TON_CONNECT_FEATURES,
      },
    },
  };
}
export const connectErrorEvent = (id: number, code: number, message: string) => ({ event: "connect_error", id, payload: { code, message } });
export const disconnectEvent = (id: number) => ({ event: "disconnect", id, payload: {} });
export const rpcResult = (id: string, result: unknown) => ({ result, id });
export const rpcError = (id: string, code: number, message: string) => ({ error: { code, message }, id });

export type TonConnectRpc = { method: string; params: string[]; id: string };

/** A decrypted bridge plaintext -> an RPC request, or null when it is not one. */
export function parseTonConnectRpc(json: unknown): TonConnectRpc | null {
  const r = json as { method?: unknown; params?: unknown; id?: unknown } | null;
  if (!r || typeof r !== "object") return null;
  if (typeof r.method !== "string" || r.method.length > 64) return null;
  if (typeof r.id !== "string" || !/^\d{1,15}$/.test(r.id)) return null;
  if (!Array.isArray(r.params) || r.params.length > 4 || !r.params.every((p) => typeof p === "string" && p.length <= 32_768)) return null;
  return { method: r.method, params: r.params as string[], id: r.id };
}

/** RPC ids strictly increase per session. Anything at or below the last accepted id is a replay. */
export function rpcIdIsFresh(lastRpcId: string | null, id: string): boolean {
  return lastRpcId === null || BigInt(id) > BigInt(lastRpcId);
}

/** Approval RPCs held at once across sessions: 4 queued + 1 on screen. */
export const TON_CONNECT_MAX_PENDING_APPROVALS = 5;

export type TonConnectRpcAcceptance =
  | "drop" // replay/stale id: silent, never a second approval
  | "queue" // approval RPC (sendTransaction/signData) within the cap
  | "disconnect" // bypasses the cap and the approval queue entirely
  | "refuse-busy" // approval flood: persist the id, error-reply, retry = new id
  | "refuse-unsupported"; // unknown method: answered at acceptance, no queue slot

/**
 * Pure acceptance decision for one delivered RPC (2026-12-19 Medium: the
 * host checked freshness then awaited persist unserialized, so one
 * ciphertext delivered twice could queue two approvals, and the queue was
 * unbounded). The host serializes check -> persist -> act per session with
 * createKeyedSerialChain and feeds the CURRENT lastRpcId/pending count in,
 * so a concurrent duplicate re-reads state after the first persist and
 * drops. Disconnect is never capped or queued behind approval sheets.
 */
export function tonConnectRpcAcceptance(args: {
  lastRpcId: string | null;
  rpc: TonConnectRpc;
  pendingApprovals: number;
}): TonConnectRpcAcceptance {
  if (!rpcIdIsFresh(args.lastRpcId, args.rpc.id)) return "drop";
  if (args.rpc.method === "disconnect") return "disconnect";
  if (args.rpc.method !== "sendTransaction" && args.rpc.method !== "signData") return "refuse-unsupported";
  return args.pendingApprovals >= TON_CONNECT_MAX_PENDING_APPROVALS ? "refuse-busy" : "queue";
}

/**
 * Run tasks for the same key one at a time, in arrival order; different
 * keys still run concurrently. A failed task never poisons the chain.
 */
export function createKeyedSerialChain(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return (key, task) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    tails.set(key, run);
    void run.catch(() => {}).finally(() => {
      if (tails.get(key) === run) tails.delete(key);
    });
    return run;
  };
}

/* ---------------- sendTransaction (structure; the signer re-checks the money) ---------------- */

export type TonConnectMessageInput = { address: string; amountNano: bigint; payload: string | null; stateInit: string | null };
export type TonConnectTxRequest = { validUntil: number | null; messages: TonConnectMessageInput[] };

/**
 * Structural check of a sendTransaction params[0]. Amounts stay bigint nanotons; caps,
 * addresses and payloads are enforced again in the keystore signer on the exact values
 * signed, so this layer refusing early is convenience, never the enforcement.
 */
export function parseSendTransaction(
  params: string[],
  ownTonAddress: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): TonConnectTxRequest {
  if (params.length !== 1) throw bad("That transaction request couldn't be read.");
  let j: unknown;
  try { j = JSON.parse(params[0]!); } catch { throw bad("That transaction request couldn't be read."); }
  const t = j as Record<string, unknown> | null;
  if (!t || typeof t !== "object") throw bad("That transaction request couldn't be read.");
  if (t.items !== undefined) throw unsupported("SolPortal beta doesn't do structured transaction items yet.");
  // Any network but the mainnet string "-239" — testnet, a number, anything else — is a
  // bad request for this wallet, not an unsupported method.
  if (t.network !== undefined && t.network !== TON_CONNECT_NETWORK) throw bad("SolPortal connects to TON mainnet only.");
  if (t.from !== undefined) {
    if (typeof t.from !== "string" || !tonAddressIdentity(t.from) || tonAddressIdentity(t.from) !== tonAddressIdentity(ownTonAddress))
      throw bad("That transaction is for a different wallet.");
  }
  let validUntil: number | null = null;
  if (t.valid_until !== undefined) {
    if (typeof t.valid_until !== "number" || !Number.isSafeInteger(t.valid_until) || t.valid_until <= 0) throw bad("That transaction expiry isn't valid.");
    validUntil = t.valid_until;
    // Expiry before decoding, balance reads or an approval sheet: an expired request is
    // code 1 even when the wallet also could not cover it.
    signedValidUntil(validUntil, nowSeconds);
  }
  if (!Array.isArray(t.messages) || t.messages.length < 1) throw bad("That transaction has no messages.");
  if (t.messages.length > TON_CONNECT_MAX_MESSAGES)
    throw unsupported(`SolPortal beta signs at most ${TON_CONNECT_MAX_MESSAGES} messages at once.`);
  const messages = (t.messages as Record<string, unknown>[]).map((m) => {
    if (!m || typeof m !== "object") throw bad("That transaction couldn't be read.");
    if (m.extra_currency !== undefined) throw unsupported("SolPortal beta doesn't do extra currencies.");
    if (typeof m.address !== "string" || m.address.length > 80) throw bad("That transaction has a bad address.");
    if (typeof m.amount !== "string" || !/^\d{1,20}$/.test(m.amount)) throw bad("That transaction has a bad amount.");
    let payload: string | null = null;
    if (m.payload !== undefined && m.payload !== null && m.payload !== "") {
      if (typeof m.payload !== "string" || m.payload.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(m.payload))
        throw bad("That transaction payload couldn't be read.");
      payload = m.payload;
    }
    let stateInit: string | null = null;
    if (m.stateInit !== undefined && m.stateInit !== null) {
      if (typeof m.stateInit !== "string" || m.stateInit.length === 0 || m.stateInit.length > 16384 || m.stateInit.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(m.stateInit))
        throw bad("That transaction stateInit couldn't be read.");
      stateInit = m.stateInit;
    }
    return { address: m.address, amountNano: BigInt(m.amount), payload, stateInit };
  });
  return { validUntil, messages };
}

/**
 * The expiry actually signed. A valid requested valid_until is used EXACTLY — Test
 * Runner grades the BoC against it — up to TON_CONNECT_MAX_VALID_UNTIL_SECONDS from now;
 * beyond that it is capped (not refused, so an app asking for an hour still works, and
 * never unbounded). Absent keeps the 120-second plain-send default. A request already
 * expired, or about to be, is refused before anything is signed; a value the v4
 * uint32 field cannot hold is a bad request, never truncated.
 */
export function signedValidUntil(requested: number | null, nowSeconds: number): number {
  if (requested !== null && (!Number.isSafeInteger(requested) || requested <= 0 || requested > 0xffffffff))
    throw bad("That transaction expiry isn't valid.");
  const until = requested === null
    ? nowSeconds + TON_CONNECT_DEFAULT_VALID_UNTIL_SECONDS
    : Math.min(requested, nowSeconds + TON_CONNECT_MAX_VALID_UNTIL_SECONDS);
  if (until <= nowSeconds + 15) throw bad("That transaction request has expired. Ask the app for a new one.");
  return until;
}

/* ---------------- signData (text only; the keystore re-checks and builds the digest) ---------------- */

export type TonConnectSignDataTextPayload = { type: "text"; text: string; network?: string; from?: string };
export type TonConnectSignDataRequest = { text: string; payload: TonConnectSignDataTextPayload };

/**
 * Text a person can actually review, exactly as signed. Rejected: empty, over 1,024 UTF-8
 * bytes (never truncated), controls other than tab/newline, CR, zero-width / bidi / line-
 * separator tricks that make the sheet read differently from the bytes, and unpaired
 * surrogates (UTF-8 encoding would silently replace them). The keystore repeats this check
 * (mainnet-multichain.ts) so a caller cannot route around the parser.
 */
export function checkSignDataText(text: unknown): string {
  if (typeof text !== "string" || text.length === 0) throw bad("That sign request has no text.");
  if (new TextEncoder().encode(text).length > TON_CONNECT_SIGN_DATA_MAX_TEXT_BYTES)
    throw unsupported(`SolPortal beta signs at most ${TON_CONNECT_SIGN_DATA_MAX_TEXT_BYTES} bytes of text, and never truncates it.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/.test(text))
    throw unsupported("That text has hidden or direction-changing characters, so SolPortal won't sign it.");
  if (/(?:^|[^\ud800-\udbff])[\udc00-\udfff]|[\ud800-\udbff](?![\udc00-\udfff])/.test(text))
    throw bad("That sign request isn't valid text.");
  return text;
}

/**
 * One signData params[0] (a JSON-stringified payload, per the RPC spec). Text only, mainnet
 * only, and `from`, when present, must be the session's own wallet. Unknown fields refuse
 * rather than ride along unreviewed; the returned payload is the request's own allowed
 * fields, echoed verbatim in the result.
 */
export function parseSignData(params: string[], ownTonAddress: string): TonConnectSignDataRequest {
  if (params.length !== 1) throw bad("That sign request couldn't be read.");
  let j: unknown;
  try { j = JSON.parse(params[0]!); } catch { throw bad("That sign request couldn't be read."); }
  const t = j as Record<string, unknown> | null;
  if (!t || typeof t !== "object" || Array.isArray(t)) throw bad("That sign request couldn't be read.");
  if (t.type === "binary") throw unsupported("SolPortal beta doesn't sign opaque binary data. Plain text only.");
  if (t.type === "cell") throw unsupported("SolPortal beta doesn't sign TON cells. Plain text only.");
  if (t.type !== "text") throw bad("That sign request couldn't be read.");
  if (Object.keys(t).some((k) => !["type", "text", "network", "from"].includes(k)))
    throw bad("That sign request has fields SolPortal doesn't recognise.");
  if (t.network !== undefined && t.network !== TON_CONNECT_NETWORK) throw unsupported("SolPortal connects to TON mainnet only.");
  if (t.from !== undefined) {
    if (typeof t.from !== "string" || !tonAddressIdentity(t.from) || tonAddressIdentity(t.from) !== tonAddressIdentity(ownTonAddress))
      throw bad("That sign request is for a different wallet.");
  }
  const text = checkSignDataText(t.text);
  const payload: TonConnectSignDataTextPayload = { type: "text", text };
  if (t.network !== undefined) payload.network = t.network as string;
  if (t.from !== undefined) payload.from = t.from as string;
  return { text, payload };
}

/* ---------------- sessions (shape only; sealing is the client's job) ---------------- */

export type TonConnectSession = {
  v: 1;
  /** This wallet's per-session X25519 public key, hex. The bridge client_id. */
  walletClientId: string;
  /** Per-session X25519 secret, base64. Only ever stored sealed under the master key; never logged. */
  sessionSecretB64: string;
  dAppId: string;
  manifestUrl: string;
  /** URL that actually served the manifest after redirects. Absent on pre-check sessions = unproven. */
  manifestFinalUrl?: string;
  manifest: TonConnectManifest;
  /** Bound account: a session never signs for a different wallet than the one that connected. */
  solAddress: string;
  tonAddress: string;
  lastRpcId: string | null;
  nextEventId: number;
  lastEventId: string | null;
  createdAt: number;
  lastUsedAt: number;
};

/**
 * Drop expired sessions (the protocol has no expiry; 90 days idle is SolPortal's own
 * cleanup) and duplicates: a dApp mints a new client id on every connect attempt, so
 * deduping by dAppId alone stacked one row per attempt. One session per bound wallet +
 * manifest URL, newest wins (a fresh user-approved connect replaces the old one; fewer
 * live session secrets, never more). Tradeoff: the same dApp in two browsers keeps only
 * its latest connection to this wallet.
 */
export function pruneTonConnectSessions(sessions: TonConnectSession[], now: number): TonConnectSession[] {
  const byApp = new Map<string, TonConnectSession>();
  for (const s of sessions) {
    if (now - s.lastUsedAt >= TON_CONNECT_SESSION_TTL_MS) continue;
    const key = `${s.solAddress}|${s.tonAddress}|${s.manifestUrl}`;
    const prev = byApp.get(key);
    if (!prev || s.lastUsedAt >= prev.lastUsedAt) byApp.set(key, s);
  }
  return [...byApp.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, TON_CONNECT_MAX_SESSIONS);
}
