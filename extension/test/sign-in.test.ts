// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import test from "node:test";
import { buildSignInMessage, isSignInInput } from "../src/shared/sign-in.ts";
import { isDappParams } from "../src/shared/protocol.ts";
import { parseSiwsMessage, siwsMismatch } from "../src/shared/tx-risk.ts";

const ADDR = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const OTHER = "11111111111111111111111111111112";
const NOW = Date.parse("2026-12-31T21:40:00.000Z");
const ctx = { origin: "https://app.example.com", address: ADDR, network: "mainnet" as const, now: NOW };

test("builds the exact SIWS text with forced domain, address and Chain ID", () => {
  const built = buildSignInMessage(
    {
      statement: "Sign in to Example.",
      uri: "https://app.example.com/login",
      version: "1",
      nonce: "abc12345xyz",
      issuedAt: "2026-12-31T21:39:00.000Z",
      expirationTime: "2026-12-31T22:39:00.000Z",
    },
    ctx,
  );
  assert.equal(
    built.text,
    [
      "app.example.com wants you to sign in with your Solana account:",
      ADDR,
      "",
      "Sign in to Example.",
      "",
      "URI: https://app.example.com/login",
      "Version: 1",
      "Chain ID: solana:mainnet",
      "Nonce: abc12345xyz",
      "Issued At: 2026-12-31T21:39:00.000Z",
      "Expiration Time: 2026-12-31T22:39:00.000Z",
    ].join("\n"),
  );
  // The built text passes the same SIWS binding check signMessage uses.
  const parsed = parseSiwsMessage(built.text);
  assert.ok(parsed);
  assert.equal(siwsMismatch(parsed, { origin: ctx.origin, address: ADDR, network: "mainnet" }), null);
});

test("minimal input invents no optional fields, but Chain ID still binds the network", () => {
  const built = buildSignInMessage({}, { ...ctx, network: "devnet" });
  assert.equal(
    built.text,
    `app.example.com wants you to sign in with your Solana account:\n${ADDR}\n\nChain ID: solana:devnet`,
  );
});

test("site spelling of a correct Chain ID is kept; wrong network is refused both ways", () => {
  assert.match(buildSignInMessage({ chainId: "mainnet-beta" }, ctx).text, /Chain ID: mainnet-beta/);
  assert.throws(() => buildSignInMessage({ chainId: "solana:devnet" }, ctx), /replayed/);
  assert.throws(() => buildSignInMessage({ chainId: "solana:mainnet" }, { ...ctx, network: "devnet" }), /replayed/);
  assert.throws(() => buildSignInMessage({ chainId: "solana:testnet" }, ctx), /not a Solana network/);
  assert.throws(() => buildSignInMessage({ chainId: "eip155:1" }, ctx), /not a Solana network/);
});

test("domain spoofing is refused: other site, parent domain, lookalike, port mismatch", () => {
  assert.throws(() => buildSignInMessage({ domain: "example.com" }, ctx), /log in as you at example\.com/);
  assert.throws(() => buildSignInMessage({ domain: "app.example.com.evil.com" }, ctx), /Refused/);
  assert.throws(() => buildSignInMessage({ domain: "app.example.com:8443" }, ctx), /Refused/);
  assert.equal(buildSignInMessage({ domain: "APP.EXAMPLE.COM" }, ctx).domain, "app.example.com");
  const local = buildSignInMessage(
    { domain: "localhost:5173" },
    { origin: "http://localhost:5173", address: ADDR, network: "devnet", now: NOW },
  );
  assert.match(local.text, /^localhost:5173 wants you to sign in/);
  // …and the built local sign-in passes the signMessage SIWS binding check,
  // port and URI included.
  const localBuilt = buildSignInMessage(
    { uri: "http://localhost:5173/login", nonce: "local-nonce-1" },
    { origin: "http://localhost:5173", address: ADDR, network: "devnet", now: NOW },
  );
  const localParsed = parseSiwsMessage(localBuilt.text);
  assert.ok(localParsed);
  assert.equal(
    siwsMismatch(localParsed, { origin: "http://localhost:5173", address: ADDR, network: "devnet" }),
    null,
  );
  // Cross-port and junk-port signMessage twins are refused: another service
  // on the same host must not collect this port's login.
  assert.match(
    siwsMismatch(localParsed, { origin: "http://localhost:9999", address: ADDR, network: "devnet" }) ?? "",
    /different port/,
  );
  const junk = { domain: "example.com:evil", address: ADDR, uri: "https://example.com/login" };
  assert.match(siwsMismatch(junk, { origin: "https://example.com", address: ADDR }) ?? "", /unreadable domain/);
  const crossPort = { domain: "example.com:8443", address: ADDR, uri: "https://example.com:8443/login" };
  assert.match(siwsMismatch(crossPort, { origin: "https://example.com", address: ADDR }) ?? "", /different port/);
});

test("address mismatch is refused; matching address is kept", () => {
  assert.throws(() => buildSignInMessage({ address: OTHER }, ctx), /different wallet address/);
  assert.equal(buildSignInMessage({ address: ADDR }, ctx).address, ADDR);
});

test("statement injection cannot forge fields below the ones shown", () => {
  for (const statement of [
    "Hi\n\nURI: https://evil.com",
    "Hi\rChain ID: solana:devnet",
    "Hi\u2028Nonce: forged123",
    " padded",
    "tab\there",
    "bidi \u202eevil.com",
    "zero\u200bwidth",
    "x".repeat(501),
  ]) {
    assert.throws(() => buildSignInMessage({ statement }, ctx), /Refused/, JSON.stringify(statement));
  }
});

test("URI must point at the requesting host over http(s), with no credentials", () => {
  assert.throws(() => buildSignInMessage({ uri: "https://evil.com/login" }, ctx), /URI points at evil\.com/);
  assert.throws(() => buildSignInMessage({ uri: "https://sub.app.example.com/" }, ctx), /Refused/);
  assert.throws(() => buildSignInMessage({ uri: "javascript:alert(1)" }, ctx), /Refused/);
  assert.throws(() => buildSignInMessage({ uri: "https://user:pass@app.example.com/" }, ctx), /username or password/);
  assert.throws(() => buildSignInMessage({ uri: "not a url" }, ctx), /Refused/);
});

test("expired, not-yet-valid, future-dated and inverted times are refused", () => {
  assert.throws(
    () => buildSignInMessage({ expirationTime: "2026-12-31T21:39:59.000Z" }, ctx),
    /already expired/,
  );
  assert.throws(() => buildSignInMessage({ notBefore: "2026-12-31T22:40:00.000Z" }, ctx), /not valid yet/);
  assert.throws(() => buildSignInMessage({ issuedAt: "2026-12-31T22:40:00.000Z" }, ctx), /dated in the future/);
  assert.throws(
    () =>
      buildSignInMessage(
        { issuedAt: "2026-12-31T21:39:00.000Z", expirationTime: "2026-12-31T21:38:00.000Z" },
        ctx,
      ),
    /expires before it was issued|already expired/,
  );
  assert.throws(() => buildSignInMessage({ issuedAt: "tomorrow" }, ctx), /ISO 8601/);
  assert.throws(() => buildSignInMessage({ issuedAt: "2026-12-31" }, ctx), /ISO 8601/);
  assert.throws(() => buildSignInMessage({ issuedAt: "2026-12-31T21:39:00" }, ctx), /ISO 8601/);
  // Small clock skew on Issued At is tolerated.
  assert.ok(buildSignInMessage({ issuedAt: "2026-12-31T21:44:00.000Z" }, ctx).text);
});

test("nonce, version, request ID and resources are bounded single-line fields", () => {
  assert.throws(() => buildSignInMessage({ nonce: "short" }, ctx), /nonce/);
  assert.throws(() => buildSignInMessage({ nonce: "has space123" }, ctx), /nonce/);
  assert.throws(() => buildSignInMessage({ nonce: "line\nbreak123" }, ctx), /Refused/);
  assert.throws(() => buildSignInMessage({ version: "2" }, ctx), /only version 1/);
  assert.throws(() => buildSignInMessage({ requestId: "a b" }, ctx), /request ID/);
  assert.throws(() => buildSignInMessage({ resources: [] }, ctx), /empty/);
  assert.throws(() => buildSignInMessage({ resources: ["https://ok.example/\n- https://evil.example/"] }, ctx), /Refused/);
  assert.throws(() => buildSignInMessage({ resources: ["ftp://example.com/file"] }, ctx), /Refused/);
  const built = buildSignInMessage({ resources: ["https://app.example.com/tos"] }, ctx);
  assert.match(built.text, /Resources:\n- https:\/\/app\.example\.com\/tos$/);
});

test("protocol shape check rejects unknown keys and oversized fields", () => {
  assert.equal(isSignInInput({}), true);
  assert.equal(isSignInInput({ domain: "app.example.com", nonce: "abc12345" }), true);
  assert.equal(isSignInInput({ useOffchainMessage: { messageVersion: 1 } }), false);
  assert.equal(isSignInInput({ statement: 42 }), false);
  assert.equal(isSignInInput({ resources: "https://app.example.com" }), false);
  assert.equal(isSignInInput({ resources: Array(11).fill("https://app.example.com") }), false);
  assert.equal(isSignInInput(null), false);
  assert.equal(isDappParams({ method: "solana:signIn", input: {} }), true);
  assert.equal(isDappParams({ method: "solana:signIn", input: { evil: true } }), false);
  assert.equal(isDappParams({ method: "solana:signIn" }), false);
});
