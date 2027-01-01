// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Sign-In With Solana (SIWS, `solana:signIn`) message construction.
 *
 * The site supplies fields; SolPortal builds the exact text that gets signed.
 * The domain is forced to the requesting origin's host, the address is the
 * wallet that would sign, and the Chain ID is forced to the network selected
 * in the extension — a site cannot collect a login signature naming another
 * site, another wallet, or the other network (signatures carry no cluster,
 * so an unbound Devnet sign-in could be replayed as a Mainnet login).
 * Every site-supplied field is single-line printable text: a newline in the
 * statement/nonce/etc. could forge extra fields (URI, Chain ID) below the
 * ones shown, so injection-shaped input is refused, never sanitized into a
 * different message than the site asked for. Optional fields the site did
 * not send are not invented (except domain/address/Chain ID above); expired,
 * not-yet-valid and future-dated requests are refused at build time, and the
 * background rebuilds at signing time so expiry is rechecked then.
 */

export type SignInInput = {
  domain?: string;
  address?: string;
  statement?: string;
  uri?: string;
  version?: string;
  chainId?: string;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
};

export type SignInContext = {
  /** Requesting origin, e.g. "https://app.example.com" (from the sender, never the page). */
  origin: string;
  /** Wallet address that would sign. */
  address: string;
  network: "mainnet" | "devnet";
  /** Milliseconds since epoch; injected for tests. */
  now?: number;
};

export type BuiltSignIn = {
  text: string;
  domain: string;
  address: string;
  chainId: string;
  statement?: string;
  uri?: string;
  nonce?: string;
  issuedAt?: string;
  expirationTime?: string;
};

const FIELDS = [
  "domain",
  "address",
  "statement",
  "uri",
  "version",
  "chainId",
  "nonce",
  "issuedAt",
  "expirationTime",
  "notBefore",
  "requestId",
  "resources",
] as const;

/** Shape check for untrusted protocol input (content-script boundary). */
export function isSignInInput(value: unknown): value is SignInInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  for (const key of Object.keys(v)) {
    if (!(FIELDS as readonly string[]).includes(key)) return false;
  }
  for (const key of FIELDS) {
    if (key === "resources") continue;
    const field = v[key];
    if (field !== undefined && (typeof field !== "string" || field.length > 2048)) return false;
  }
  const resources = v.resources;
  if (
    resources !== undefined &&
    (!Array.isArray(resources) ||
      resources.length > 10 ||
      resources.some((r) => typeof r !== "string" || r.length > 512))
  )
    return false;
  return true;
}

function refuse(reason: string): never {
  throw new Error(`Refused: ${reason} Nothing was signed.`);
}

/** Single-line printable text (no control characters, no line breaks, no edge spaces). */
function singleLine(name: string, value: string, max: number): string {
  if (value.length === 0 || value.length > max) refuse(`this sign-in ${name} is empty or too long.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/.test(value) || value !== value.trim())
    refuse(`this sign-in ${name} contains line breaks or hidden characters, which could forge extra sign-in fields.`);
  return value;
}

function parseTime(name: string, value: string): number {
  singleLine(name, value, 64);
  // EIP-4361 times are ISO 8601 with a timezone; anything looser ("tomorrow",
  // a bare date) could display one moment and mean another to the verifier.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value))
    refuse(`this sign-in ${name} ("${value}") is not an ISO 8601 date and time with a timezone.`);
  const t = Date.parse(value);
  if (!Number.isFinite(t)) refuse(`this sign-in ${name} ("${value}") is not a readable date and time.`);
  return t;
}

/** Which network a site-supplied Chain ID names, or null when it names neither. */
function chainNetwork(chainId: string): "mainnet" | "devnet" | null {
  const c = chainId.trim().toLowerCase();
  if (c === "solana:mainnet" || c === "solana:mainnet-beta" || c === "mainnet" || c === "mainnet-beta")
    return "mainnet";
  if (c === "solana:devnet" || c === "devnet") return "devnet";
  return null;
}

/**
 * Build the exact SIWS text for this requester, or throw a refusal naming why.
 * Call again right before signing (expiry and binding are rechecked then).
 */
export function buildSignInMessage(input: SignInInput, ctx: SignInContext): BuiltSignIn {
  const now = ctx.now ?? Date.now();
  let originUrl: URL;
  try {
    originUrl = new URL(ctx.origin);
  } catch {
    refuse("SolPortal could not read which site is asking to sign in.");
  }
  if (originUrl!.protocol !== "https:" && originUrl!.protocol !== "http:")
    refuse("sign-in only works for http and https sites.");
  const domain = originUrl!.host.toLowerCase();
  if (input.domain !== undefined) {
    const named = singleLine("domain", input.domain, 253).toLowerCase().replace(/\.$/, "");
    if (named !== domain.replace(/\.$/, ""))
      refuse(
        `this is a sign-in for ${named}, but ${domain} is asking you to sign it. Signing would let ${domain} log in as you at ${named}.`,
      );
  }
  if (input.address !== undefined && input.address !== ctx.address)
    refuse("this sign-in names a different wallet address than the one that would sign it.");

  const canonicalChain = ctx.network === "mainnet" ? "solana:mainnet" : "solana:devnet";
  let chainId = canonicalChain;
  if (input.chainId !== undefined) {
    singleLine("Chain ID", input.chainId, 64);
    const named = chainNetwork(input.chainId);
    if (!named) refuse(`this sign-in Chain ID ("${input.chainId}") is not a Solana network SolPortal supports.`);
    if (named !== ctx.network)
      refuse(
        `this sign-in is for ${input.chainId}, but SolPortal is on ${ctx.network === "mainnet" ? "Mainnet" : "Devnet"}. A signature carries no network, so it could be replayed there. Switch networks in SolPortal and ask the site to try again.`,
      );
    // Keep the site's own spelling (e.g. "mainnet") once it is proven to name
    // the selected network, so its verifier sees the Chain ID it sent.
    chainId = input.chainId.trim();
  }

  const statement = input.statement !== undefined ? singleLine("statement", input.statement, 500) : undefined;

  let uri: string | undefined;
  if (input.uri !== undefined) {
    singleLine("URI", input.uri, 512);
    let uriUrl: URL;
    try {
      uriUrl = new URL(input.uri);
    } catch {
      refuse("this sign-in URI is not a readable address.");
    }
    if (uriUrl!.protocol !== "https:" && uriUrl!.protocol !== "http:")
      refuse("this sign-in URI is not an http or https address.");
    if (uriUrl!.host.toLowerCase() !== domain)
      refuse(`this sign-in names ${domain} but its URI points at ${uriUrl!.host.toLowerCase()}.`);
    if (uriUrl!.username || uriUrl!.password) refuse("this sign-in URI contains a username or password.");
    uri = input.uri;
  }

  if (input.version !== undefined && input.version !== "1")
    refuse(`this sign-in version ("${singleLine("version", input.version, 16)}") is not supported; only version 1 is.`);

  let nonce: string | undefined;
  if (input.nonce !== undefined) {
    nonce = singleLine("nonce", input.nonce, 128);
    if (nonce.length < 8 || /\s/.test(nonce))
      refuse("this sign-in nonce is too short or contains spaces; a nonce must be at least 8 characters with no spaces.");
  }

  const issuedAt = input.issuedAt !== undefined ? parseTime("Issued At time", input.issuedAt) : undefined;
  const expiration =
    input.expirationTime !== undefined ? parseTime("Expiration Time", input.expirationTime) : undefined;
  const notBefore = input.notBefore !== undefined ? parseTime("Not Before time", input.notBefore) : undefined;
  if (expiration !== undefined && expiration <= now)
    refuse("this sign-in request has already expired. Ask the site for a fresh one.");
  if (notBefore !== undefined && notBefore > now)
    refuse("this sign-in request is not valid yet (its Not Before time is in the future).");
  if (issuedAt !== undefined && issuedAt > now + 5 * 60_000)
    refuse("this sign-in request is dated in the future. Check your clock or ask the site for a fresh one.");
  if (issuedAt !== undefined && expiration !== undefined && expiration <= issuedAt)
    refuse("this sign-in expires before it was issued.");

  const requestId = input.requestId !== undefined ? singleLine("request ID", input.requestId, 128) : undefined;
  if (requestId !== undefined && /\s/.test(requestId)) refuse("this sign-in request ID contains spaces.");

  let resources: string[] | undefined;
  if (input.resources !== undefined) {
    if (input.resources.length === 0) refuse("this sign-in Resources list is empty.");
    resources = input.resources.map((r) => {
      singleLine("resource", r, 512);
      let u: URL;
      try {
        u = new URL(r);
      } catch {
        refuse(`this sign-in resource ("${r}") is not a readable address.`);
      }
      if (u!.protocol !== "https:" && u!.protocol !== "http:")
        refuse("a sign-in resource is not an http or https address.");
      return r;
    });
  }

  const lines = [`${domain} wants you to sign in with your Solana account:`, ctx.address, ""];
  if (statement) lines.push(statement, "");
  if (uri) lines.push(`URI: ${uri}`);
  if (input.version !== undefined) lines.push(`Version: ${input.version}`);
  lines.push(`Chain ID: ${chainId}`);
  if (nonce) lines.push(`Nonce: ${nonce}`);
  if (input.issuedAt !== undefined) lines.push(`Issued At: ${input.issuedAt}`);
  if (input.expirationTime !== undefined) lines.push(`Expiration Time: ${input.expirationTime}`);
  if (input.notBefore !== undefined) lines.push(`Not Before: ${input.notBefore}`);
  if (requestId) lines.push(`Request ID: ${requestId}`);
  if (resources) lines.push("Resources:", ...resources.map((r) => `- ${r}`));

  return {
    text: lines.join("\n"),
    domain,
    address: ctx.address,
    chainId,
    statement,
    uri,
    nonce,
    issuedAt: input.issuedAt,
    expirationTime: input.expirationTime,
  };
}
