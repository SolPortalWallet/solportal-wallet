// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Commitment preimage + verify, isolated so the entry page can recompute
 * in-browser without pulling the full drop-test module into the static
 * chunk graph (keystore import-cycle guard).
 */
import { sha256 } from "@noble/hashes/sha2.js";

const ID_RE = /^[A-Za-z0-9_-]{22,64}$/;
const SALT_RE = /^[A-Za-z0-9_-]{22,64}$/;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function dropTestCommitmentPreimage(id: string, winningEntry: number, salt: string, rulesHash: string): string {
  return `solportal-drop-test-commitment-v1|${id}|${winningEntry}|${salt}|${rulesHash}`;
}

export function dropTestCommitmentHex(id: string, winningEntry: number, salt: string, rulesHash: string): string {
  return hex(sha256(new TextEncoder().encode(dropTestCommitmentPreimage(id, winningEntry, salt, rulesHash))));
}

export function verifyDropTestCommitmentHex(
  id: string,
  winningEntry: number,
  salt: string,
  commitment: string,
  rulesHash: string,
): boolean {
  if (!ID_RE.test(id) || !Number.isInteger(winningEntry) || winningEntry < 1 || winningEntry > 50 || !SALT_RE.test(salt)) {
    return false;
  }
  return dropTestCommitmentHex(id, winningEntry, salt, rulesHash) === commitment;
}
