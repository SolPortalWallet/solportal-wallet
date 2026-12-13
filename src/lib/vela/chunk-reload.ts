// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

/**
 * Stale-deploy guard. A Home Screen app (or tab) left open across a new Vercel deploy still runs the
 * old build, whose lazy chunks (hashed file names) no longer exist on the server. The next
 * `import()` then fails with "Importing a module script failed." (Safari), "Failed to fetch
 * dynamically imported module" (Chrome) or "error loading dynamically imported module" (Firefox).
 *
 * The fix is one hard reload to pick up the new build, with three rules:
 * - never loops: at most one automatic reload per 30 s (timestamp in sessionStorage);
 * - never interrupts a send / swap / incinerate that is signing or sending: the app shows
 *   "SolPortal updated. Reload to continue" with a Reload button instead;
 * - an action that failed this way shows a friendly line, never the raw browser error.
 */

export const RELOAD_KEY = "sp-chunk-reload";
export const RELOAD_WINDOW_MS = 30_000;
export const UPDATING_MESSAGE = "SolPortal just updated. Reloading…";
export const RELOAD_NEEDED_MESSAGE = "SolPortal updated. Reload to continue.";

const CHUNK_PATTERNS = [
  /importing a module script failed/i,
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /loading (css )?chunk [\w./-]+ failed/i,
  /chunkloaderror/i,
];
// Generic network wording iOS also uses for a missing chunk. Only trusted when the failure came from import().
const IMPORT_ONLY_PATTERNS = [/^load failed$/i, /^failed to fetch$/i, /networkerror when attempting to fetch resource/i];

function messagesOf(error: unknown, depth = 0): string[] {
  if (error == null || depth > 3) return [];
  if (typeof error === "string") return [error];
  if (typeof error !== "object") return [];
  const e = error as { name?: unknown; message?: unknown; cause?: unknown; payload?: unknown };
  const out: string[] = [];
  if (typeof e.name === "string") out.push(e.name);
  if (typeof e.message === "string") out.push(e.message);
  return [...out, ...messagesOf(e.cause, depth + 1), ...messagesOf(e.payload, depth + 1)];
}

/** True when the error means a build chunk could not be loaded (a stale deploy). */
export function isChunkLoadError(error: unknown, opts: { fromImport?: boolean } = {}): boolean {
  if (error instanceof ChunkUpdateError) return true;
  const texts = messagesOf(error);
  if (texts.some((t) => CHUNK_PATTERNS.some((p) => p.test(t)))) return true;
  return Boolean(opts.fromImport) && texts.some((t) => IMPORT_ONLY_PATTERNS.some((p) => p.test(t.trim())));
}

/** Loop guard: reload unless the last automatic reload was under `windowMs` ago. */
export function shouldAutoReload(lastReloadAt: number | null, now: number, windowMs = RELOAD_WINDOW_MS): boolean {
  if (lastReloadAt === null || !Number.isFinite(lastReloadAt)) return true;
  if (lastReloadAt > now) return true; // clock moved backwards: don't trust the stamp
  return now - lastReloadAt >= windowMs;
}

/** The server reports a real, different build than the one running here. */
export function isNewerBuild(mine: string, live: unknown): boolean {
  return typeof live === "string" && live.length > 0 && live !== "dev" && mine !== "dev" && live !== mine;
}

export function parseStamp(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Thrown in place of the raw browser error, so `e.message` is already the friendly line. */
export class ChunkUpdateError extends Error {
  readonly reloading: boolean;
  constructor(reloading: boolean, cause?: unknown) {
    super(reloading ? UPDATING_MESSAGE : RELOAD_NEEDED_MESSAGE);
    this.name = "ChunkUpdateError";
    this.reloading = reloading;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** The friendly line for a stale-deploy error, or null for anything else. */
export function chunkErrorText(error: unknown): string | null {
  if (error instanceof ChunkUpdateError) return error.message;
  return isChunkLoadError(error) ? RELOAD_NEEDED_MESSAGE : null;
}

// ---- shared state: in-flight actions + update banner ----

export type UpdateState = "none" | "available" | "required";
type Snapshot = { state: UpdateState; busy: boolean };

let snapshot: Snapshot = { state: "none", busy: false };
let inFlight = 0;
let reloading = false;
const listeners = new Set<() => void>();

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const fn of listeners) fn();
}

export function subscribeUpdate(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function getUpdateSnapshot(): Snapshot {
  return snapshot;
}

export function isCriticalInFlight(): boolean {
  return inFlight > 0;
}

/** Marks a send / swap / incinerate (signing or sending) so no automatic reload can cut it off. */
export async function runCritical<T>(fn: () => Promise<T>): Promise<T> {
  inFlight++;
  publish({ busy: true });
  try {
    return await fn();
  } finally {
    inFlight = Math.max(0, inFlight - 1);
    publish({ busy: inFlight > 0 });
  }
}

/** A newer build is live (version check). Never downgrades a "required" banner. */
export function markUpdateAvailable(): void {
  if (snapshot.state === "none") publish({ state: "available" });
}

function readStamp(): number | null {
  try {
    return parseStamp(window.sessionStorage.getItem(RELOAD_KEY));
  } catch {
    return null;
  }
}
function writeStamp(now: number) {
  try {
    window.sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch {
    /* storage unavailable: the in-memory flag still stops a second reload in this page */
  }
}

/**
 * Cache-busting recovery URL. A plain reload() can be answered from the same
 * Telegram/WebView HTTP cache that held the old document, so the document URL
 * itself changes. Everything else is kept byte for byte: existing query
 * segments are not re-encoded and the fragment is never parsed or moved into
 * the query — Telegram's signed launch data lives in that fragment, is not
 * sent to the server, and must survive the reload exactly.
 */
export function recoveryUrl(href: string, now: number): string {
  const hashAt = href.indexOf("#");
  const base = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const qAt = base.indexOf("?");
  const path = qAt === -1 ? base : base.slice(0, qAt);
  const kept = qAt === -1 ? [] : base.slice(qAt + 1).split("&").filter((seg) => seg && !seg.startsWith("sp-updated="));
  return `${path}?${[...kept, `sp-updated=${now}`].join("&")}${hash}`;
}

function performReload(): void {
  const loc = window.location;
  try {
    if (typeof loc.replace === "function" && typeof loc.href === "string" && loc.href) {
      loc.replace(recoveryUrl(loc.href, Date.now()));
      return;
    }
  } catch {
    /* fall through to a plain reload */
  }
  loc.reload();
}

/** User tapped Reload (banner or update screen). Not rate limited, but never mid-send. */
export function reloadNow(): void {
  if (typeof window === "undefined" || isCriticalInFlight()) return;
  reloading = true;
  writeStamp(Date.now());
  performReload();
}

/**
 * Handles a stale-deploy error. Returns true when it was one: either a reload is on its way, or the
 * "Reload to continue" banner is up (mid-send, offline, or a reload already happened in the last 30 s).
 */
export function handleChunkError(error: unknown, opts: { fromImport?: boolean } = {}): boolean {
  if (typeof window === "undefined" || !isChunkLoadError(error, opts)) return false;
  if (reloading) return true;
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (isCriticalInFlight() || offline || !shouldAutoReload(readStamp(), Date.now())) {
    publish({ state: "required" });
    return true;
  }
  reloading = true;
  writeStamp(Date.now());
  publish({ state: "required" });
  // A beat so "SolPortal just updated. Reloading…" is readable before the page goes.
  window.setTimeout(performReload, 600);
  return true;
}

export function isReloading(): boolean {
  return reloading;
}

/**
 * Wraps a runtime `import()`. A stale-deploy failure triggers the reload (or banner) and rethrows as
 * ChunkUpdateError, whose message is the friendly line. Other errors pass through untouched.
 */
export async function importFresh<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (handleChunkError(error, { fromImport: true })) throw new ChunkUpdateError(reloading, error);
    throw error;
  }
}

/** React.lazy with the same guard (props allowed: ComponentType alone means no props). While the reload is on its way the Suspense fallback stays up. */
export function lazyWithReload<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): LazyExoticComponent<T> {
  return lazy(() =>
    importFresh(load).catch((error: unknown) => {
      if (error instanceof ChunkUpdateError && error.reloading) return new Promise<never>(() => {});
      throw error;
    }),
  );
}

/** Global safety net: Vite's preload failures and any stale-chunk rejection nobody caught. Idempotent. */
export function installChunkReloadGuard(): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window as { __spChunkGuard?: boolean };
  if (w.__spChunkGuard) return () => {};
  w.__spChunkGuard = true;
  // Vite still rethrows to the caller after this, where importFresh turns it into the friendly line.
  const onPreload = (event: Event) => {
    handleChunkError((event as Event & { payload?: unknown }).payload ?? event, { fromImport: true });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    if (handleChunkError(event.reason)) event.preventDefault();
  };
  window.addEventListener("vite:preloadError", onPreload);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    w.__spChunkGuard = false;
    window.removeEventListener("vite:preloadError", onPreload);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
