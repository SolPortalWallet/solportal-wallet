// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Operator seed request for the closed Giveaway Links fake-counter test.
 *
 * The seed token is a credential: it travels only in the
 * x-drop-test-seed-token header of one same-origin POST. It is never put in
 * a URL, body, storage, log, or analytics call by this helper, and error
 * copy never echoes it. The endpoint deliberately returns the same generic
 * 404 for a wrong token and a disabled test, so this client must not invent
 * an oracle that distinguishes them.
 */
import { DROP_TEST_PREVIEW_ALIAS_ORIGIN, GIVEAWAY_ORIGIN, isDropTestId } from "./drop-test.ts";

/**
 * Test-only canonical host for the closed fake-counter run: the exact
 * Turnstile-authorized branch alias. Seeding through a temporary
 * per-deployment host must never leak that host into the success link,
 * because Turnstile rejects it. Delete with the fake-counter harness;
 * never generalize into the real product.
 */
export const DROP_TEST_ALIAS_ORIGIN = DROP_TEST_PREVIEW_ALIAS_ORIGIN;
export const DROP_TEST_GIVEAWAY_ORIGIN = GIVEAWAY_ORIGIN;

export type DropTestSeedSuccess = {
  ok: true;
  id: string;
  path: string;
  url: string;
  expiresAt: number | null;
};

export type DropTestSeedFailure = {
  ok: false;
  kind: "empty" | "busy" | "refused" | "rate-limited" | "unavailable" | "ambiguous";
  message: string;
};

export type DropTestSeedResult = DropTestSeedSuccess | DropTestSeedFailure;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const AMBIGUOUS =
  "Connection lost. A test may or may not have seeded — do not keep tapping.";

function failure(kind: DropTestSeedFailure["kind"], message: string): DropTestSeedFailure {
  return { ok: false, kind, message };
}

function parseSuccess(body: unknown): DropTestSeedSuccess | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.ok !== true || !isDropTestId(record.id)) return null;
  const path = `/drop-test/${record.id}`;
  if (record.path !== path) return null;
  // Success link must be one of the two pinned origins, never a temporary
  // deployment host or a server-echoed arbitrary URL.
  const url =
    record.url === DROP_TEST_ALIAS_ORIGIN + path || record.url === GIVEAWAY_ORIGIN + path
      ? record.url
      : DROP_TEST_ALIAS_ORIGIN + path;
  if (record.url !== undefined && record.url !== url) return null;
  const snapshot =
    record.snapshot && typeof record.snapshot === "object" && !Array.isArray(record.snapshot)
      ? (record.snapshot as Record<string, unknown>)
      : null;
  const expiresAt =
    snapshot && typeof snapshot.expiresAt === "number" && Number.isFinite(snapshot.expiresAt)
      ? snapshot.expiresAt
      : null;
  return { ok: true, id: record.id, path, url, expiresAt };
}

/**
 * One seeder instance allows one request at a time. A concurrent tap is
 * refused locally instead of creating a second test; the guard releases
 * after the request settles so a deliberate retry still works.
 */
export function createDropTestSeeder(fetchImpl: FetchLike = fetch) {
  let inFlight = false;
  return async (rawToken: string): Promise<DropTestSeedResult> => {
    const token = rawToken.trim();
    if (!token) return failure("empty", "Paste the seed token first. Nothing was seeded.");
    if (inFlight) return failure("busy", "Seeding is already in progress. Do not tap again.");
    inFlight = true;
    try {
      const response = await fetchImpl("/api/drop-test/seed", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-drop-test-seed-token": token,
        },
        body: "{}",
      });
      if (response.status === 201) {
        const body = await response.json().catch(() => null);
        return (
          parseSuccess(body) ??
          failure(
            "ambiguous",
            "The seed response could not be verified. A test may have seeded — do not keep tapping.",
          )
        );
      }
      if (response.status === 404) {
        return failure(
          "refused",
          "Seed refused. Check the token and Preview setup. Nothing was seeded.",
        );
      }
      if (response.status === 429) {
        return failure("rate-limited", "Too many seed attempts. Wait, then try once. Nothing was seeded.");
      }
      if (response.status === 503) {
        return failure("unavailable", "Counter store unavailable. Nothing was seeded.");
      }
      if (response.status === 400 || response.status === 409) {
        return failure("refused", "Seed refused. Nothing was seeded.");
      }
      return failure("ambiguous", AMBIGUOUS);
    } catch {
      return failure("ambiguous", AMBIGUOUS);
    } finally {
      inFlight = false;
    }
  };
}
