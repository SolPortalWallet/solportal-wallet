// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Isolated-world relay. It only forwards dApp requests (method + serialized params)
 * to the service worker and results back to the page. It never sees keys or the
 * password; those stay in extension-only storage the content script cannot read.
 */
import { CONTENT_TAG, isInpageRequest, type ContentResponse, type DappResultMsg } from "../shared/protocol.ts";

const inflight = new Set<string>();

function reply(msg: Omit<ContentResponse, "tag">) {
  const out: ContentResponse = { tag: CONTENT_TAG, ...msg };
  window.postMessage(out, window.location.origin);
}

window.addEventListener("message", (event: MessageEvent) => {
  // Only our own window (not iframes, not other windows) and only same-origin posts.
  if (event.source !== window || event.origin !== window.location.origin) return;
  if (!isInpageRequest(event.data)) return;
  const { id, params } = event.data;
  if (inflight.has(id)) return;
  inflight.add(id);
  chrome.runtime
    .sendMessage({ type: "dapp:request", id, params })
    .then((res: { done: boolean; ok?: boolean; result?: unknown; error?: ContentResponse["error"] } | undefined) => {
      if (!res) {
        inflight.delete(id);
        reply({ id, ok: false, error: { code: -32603, message: "SolPortal did not answer." } });
      } else if (res.done) {
        inflight.delete(id);
        reply({ id, ok: !!res.ok, result: res.result, error: res.error });
      }
      // else: waiting on the approval window; the result arrives via onMessage below.
    })
    .catch(() => {
      inflight.delete(id);
      reply({ id, ok: false, error: { code: -32603, message: "SolPortal extension is unavailable (reload the page)." } });
    });
});

chrome.runtime.onMessage.addListener((raw: unknown, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false; // only from our service worker
  const msg = raw as DappResultMsg;
  if (msg?.type !== "dapp:result" || typeof msg.id !== "string" || !inflight.has(msg.id)) return false;
  inflight.delete(msg.id);
  reply({ id: msg.id, ok: msg.ok, result: msg.result, error: msg.error });
  return false;
});
