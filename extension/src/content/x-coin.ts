// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * X coin hover card (Design 2 Solomon Yellow/Black), x.com/twitter.com only
 * (manifest matches). Hover/focus a $TICKER or mint in post text -> card.
 * Read-only: no trading, signing, keys or tracking in X. Buy opens SolPortal.
 */
import { BoundedCache, findCoinHits, fmtChange, fmtPrice, tokenCheckSearchUrl, tokenCheckUrl, X_COIN_CACHE_MAX, X_COIN_SCAN_MAX_NODES, X_COIN_SCAN_MAX_WRAPS, type XCoinHit } from "../shared/x-coin-card.ts";
import type { XCoinLookupResult } from "../shared/x-coin-lookup.ts";

const MARK = "data-solportal-xcoin";
let card: HTMLElement | null = null;
let hideTimer: number | undefined;
const cache = new BoundedCache<Promise<XCoinLookupResult>>(X_COIN_CACHE_MAX);

function lookup(hit: XCoinHit): Promise<XCoinLookupResult> {
  const key = hit.kind === "ticker" ? `$${hit.ticker}` : hit.mint;
  let p = cache.get(key);
  if (!p) {
    p = chrome.runtime.sendMessage({ type: "xcoin:lookup", ...(hit.kind === "ticker" ? { ticker: hit.ticker } : { mint: hit.mint }) })
      .then((r) => (r as XCoinLookupResult) ?? { state: "unknown", label: key })
      .catch(() => ({ state: "unknown", label: key } as XCoinLookupResult));
    cache.set(key, p);
  }
  return p;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function render(result: XCoinLookupResult | null, hit: XCoinHit): string {
  const label = hit.kind === "ticker" ? `$${hit.ticker}` : "Solana mint";
  const head = `<div style="display:flex;justify-content:space-between;align-items:center">
    <div><div style="color:#ffd21f;font-weight:800;letter-spacing:.04em">◆ SOLPORTAL</div>
    <div style="color:#a8a29e;font-size:12px">Coin hover card</div></div>
    <span style="background:#ffd21f;color:#000;font-weight:700;border-radius:999px;padding:3px 10px;font-size:12px">${esc(label)}</span></div>
    <hr style="border:0;border-top:1px solid #3f3a1f;margin:12px 0">`;
  if (!result) return `${head}<div style="color:#e7e5e4">Checking…</div>`;
  if (result.state === "unverified-mint") {
    const t = result.token;
    return `${head}<div style="font-size:22px;font-weight:800">${esc(t.name)}</div>
      <div style="color:#a8a29e">$${esc(t.symbol.toUpperCase())} · Solana · Not verified</div>
      <div style="word-break:break-all;color:#d6d3d1;font-size:12px;margin:10px 0">Mint: ${esc(t.mint)}</div>
      <p style="color:#fca5a5;font-size:13px;line-height:1.45">This mint is not verified. Copycats use the same name and ticker, so there is no buy door here.</p>
      <a href="${tokenCheckUrl(t.mint)}" target="_blank" rel="noopener noreferrer"
        style="display:block;text-align:center;border:1px solid #a8a29e;color:#fff;font-weight:800;border-radius:14px;padding:13px;text-decoration:none">Check this mint in SolPortal →</a>
      <div style="text-align:center;color:#a8a29e;font-size:12px;margin-top:8px">Opens SolPortal · check the full mint</div>`;
  }
  if (result.state !== "verified") {
    const note = result.state === "unverified"
      ? "Not verified as one coin. Copycats use the same ticker, so there is no buy door here."
      : "Couldn't check this mint right now.";
    return `${head}<div style="font-size:20px;font-weight:800">${esc(label)}</div>
      <p style="color:#d6d3d1;font-size:13px;line-height:1.45">${note}</p>
      <a href="${tokenCheckSearchUrl()}" target="_blank" rel="noopener noreferrer"
        style="display:block;text-align:center;background:#ffd21f;color:#000;font-weight:800;border-radius:14px;padding:13px;text-decoration:none">Check in SolPortal →</a>
      <div style="text-align:center;color:#a8a29e;font-size:12px;margin-top:8px">Opens SolPortal · start small</div>`;
  }
  const t = result.token;
  return `${head}
    <div style="font-size:24px;font-weight:800">${esc(t.name)}</div>
    <div style="color:#a8a29e">$${esc(t.symbol.toUpperCase())} · Solana${t.verified ? " · Verified" : ""}</div>
    <div style="word-break:break-all;color:#a8a29e;font-size:12px;margin-top:6px">Mint: ${esc(t.mint)}</div>
    <div style="display:flex;gap:10px;align-items:center;margin:12px 0">
      <span style="font-size:34px;font-weight:800">${fmtPrice(t.priceUsd)}</span>
      <span style="background:#052e16;color:#4ade80;border-radius:999px;padding:4px 10px;font-weight:700">${fmtChange(result.change24hPct)}</span></div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:10px">
      ${["Market cap", "Volume 24h", "Liquidity"].map((k) => `<div style="border:1px solid #3f3a1f;border-radius:12px;padding:9px"><div style="color:#a8a29e;font-size:11px">${k}</div><div style="font-weight:800;font-size:17px">—</div></div>`).join("")}
    </div>
    <a href="${tokenCheckUrl(t.mint)}" target="_blank" rel="noopener noreferrer"
      style="display:flex;justify-content:space-between;border:1px solid #166534;background:#052e16;color:#fff;border-radius:12px;padding:11px 13px;text-decoration:none;margin-bottom:10px">
      <span style="font-weight:700">✓ Token Check</span><span style="color:#4ade80;font-weight:700">Check in SolPortal</span></a>
    <a href="${tokenCheckUrl(t.mint)}" target="_blank" rel="noopener noreferrer"
      style="display:block;text-align:center;background:#ffd21f;color:#000;font-weight:800;border-radius:14px;padding:14px;text-decoration:none;font-size:17px">Buy in SolPortal →</a>
    <div style="text-align:center;color:#a8a29e;font-size:12px;margin-top:8px">Opens SolPortal · start small</div>`;
}

function show(anchor: HTMLElement, hit: XCoinHit) {
  window.clearTimeout(hideTimer);
  card?.remove();
  card = document.createElement("div");
  card.setAttribute(MARK, "card");
  const r = anchor.getBoundingClientRect();
  card.style.cssText = `position:fixed;z-index:2147483647;width:min(360px,calc(100vw - 24px));
    left:${Math.max(12, Math.min(r.left, window.innerWidth - 372))}px;
    top:${Math.min(r.bottom + 10, window.innerHeight - 420)}px;
    background:#0a0a09;color:#fff;border:2px solid #ffd21f;border-radius:20px;
    padding:18px;font-family:system-ui,sans-serif;box-shadow:0 18px 50px rgba(0,0,0,.65)`;
  card.innerHTML = render(null, hit);
  card.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
  card.addEventListener("mouseleave", scheduleHide);
  document.body.appendChild(card);
  void lookup(hit).then((result) => { if (card?.isConnected) card.innerHTML = render(result, hit); });
}
function scheduleHide() { hideTimer = window.setTimeout(() => card?.remove(), 250); }

function wrapTextNode(node: Text) {
  const hits = findCoinHits(node.data);
  if (!hits.length) return;
  const frag = document.createDocumentFragment();
  let at = 0;
  for (const { hit, index, length } of hits) {
    frag.append(node.data.slice(at, index));
    const span = document.createElement("span");
    span.textContent = node.data.slice(index, index + length);
    span.setAttribute(MARK, "hit");
    span.tabIndex = 0;
    span.style.cssText = "background:#ffd21f;color:#000;font-weight:700;border-radius:5px;padding:0 3px;cursor:pointer";
    span.addEventListener("mouseenter", () => show(span, hit));
    span.addEventListener("mouseleave", scheduleHide);
    span.addEventListener("focus", () => show(span, hit));
    span.addEventListener("blur", scheduleHide);
    frag.append(span);
    at = index + length;
  }
  frag.append(node.data.slice(at));
  node.replaceWith(frag);
}

function scan(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const p = n.parentElement;
      if (!p || p.closest(`[${MARK}],a,script,style,textarea,input,[contenteditable="true"]`)) return NodeFilter.FILTER_REJECT;
      return findCoinHits((n as Text).data).length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  let visited = 0;
  while (walker.nextNode() && visited++ < X_COIN_SCAN_MAX_NODES) nodes.push(walker.currentNode as Text);
  nodes.slice(0, X_COIN_SCAN_MAX_WRAPS).forEach(wrapTextNode);
}

scan(document.body);
// Audit L12: scan only what changed, never the whole body on every mutation.
// Added subtrees are collected (bounded), our own card/marks are ignored, and
// scans pause while the tab is hidden.
let queued = false;
const pendingRoots = new Set<Node>();
new MutationObserver((records) => {
  for (const r of records) {
    for (const node of r.addedNodes) {
      if (node instanceof HTMLElement && node.closest(`[${MARK}]`)) continue;
      if (pendingRoots.size < 20) pendingRoots.add(node);
    }
  }
  if (queued || !pendingRoots.size) return;
  queued = true;
  window.setTimeout(() => {
    queued = false;
    if (document.hidden) { pendingRoots.clear(); return; }
    const roots = [...pendingRoots];
    pendingRoots.clear();
    for (const root of roots) if (root.isConnected) scan(root);
  }, 600);
}).observe(document.body, { childList: true, subtree: true });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") card?.remove(); });
