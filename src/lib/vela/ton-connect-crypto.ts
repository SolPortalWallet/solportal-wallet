// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * TON Connect session encryption: one X25519 keypair per session, nacl.box per message,
 * exactly as the official protocol specifies (tweetnacl is what the SDK itself uses; it was
 * already in the lockfile through @ton/crypto and is now an exact direct dependency).
 * @noble/curves is deliberately NOT used here: it is keystore-chunk-only
 * (scripts/key-bundle.mjs), and session keys are not wallet keys.
 *
 * Wire form: base64( 24-byte fresh nonce || nacl.box(utf8 JSON, nonce, recipient, sender) ).
 * The bridge sees ciphertext and two client ids, nothing else. Session secrets are never
 * logged and are stored only sealed under the master key (ton-connect-client.ts).
 */
import nacl from "tweetnacl";
import { isTonConnectClientId } from "./ton-connect.ts";

export const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function bytesOfHex(s: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/.test(s) || s.length % 2) return null;
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export const b64Of = (b: Uint8Array) => {
  let bin = "";
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin);
};
export function bytesOfB64(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    const bin = atob(s);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch { return null; }
}

export type TonConnectKeyPair = { clientId: string; secretKey: Uint8Array };

export function newTonConnectKeyPair(): TonConnectKeyPair {
  const kp = nacl.box.keyPair();
  return { clientId: hexOf(kp.publicKey), secretKey: kp.secretKey };
}

/** Encrypt one protocol JSON value for a peer client id. Fresh nonce every message. */
export function encryptTonConnectMessage(value: unknown, secretKey: Uint8Array, peerClientId: string): string {
  const peer = isTonConnectClientId(peerClientId) ? bytesOfHex(peerClientId) : null;
  if (!peer || peer.length !== 32 || secretKey.length !== 32) throw new Error("Bad TON Connect session.");
  const nonce = nacl.randomBytes(24);
  const box = nacl.box(new TextEncoder().encode(JSON.stringify(value)), nonce, peer, secretKey);
  const wire = new Uint8Array(nonce.length + box.length);
  wire.set(nonce);
  wire.set(box, nonce.length);
  return b64Of(wire);
}

/**
 * Decrypt one bridge envelope. The envelope's `from` must be exactly the session's peer:
 * the bridge is untrusted, and a message from anyone else is discarded, not decrypted.
 * Any failure (tamper, wrong peer, malformed) is null, never a guess.
 */
export function decryptTonConnectMessage(envelope: unknown, secretKey: Uint8Array, expectedPeerClientId: string): unknown | null {
  const e = envelope as { from?: unknown; message?: unknown } | null;
  if (!e || typeof e !== "object" || e.from !== expectedPeerClientId || typeof e.message !== "string" || e.message.length > 65_536) return null;
  const peer = bytesOfHex(expectedPeerClientId);
  const wire = bytesOfB64(e.message);
  if (!peer || peer.length !== 32 || secretKey.length !== 32 || !wire || wire.length <= 24) return null;
  const plain = nacl.box.open(wire.subarray(24), wire.subarray(0, 24), peer, secretKey);
  if (!plain) return null;
  try { return JSON.parse(new TextDecoder().decode(plain)) as unknown; } catch { return null; }
}
