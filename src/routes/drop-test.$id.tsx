// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { DropTestPageView, type DropTestPhase } from "@/components/vela/drop-test-page";
import {
  DROP_TEST_DESCRIPTION,
  DROP_TEST_OG_PATH,
  DROP_TEST_TITLE,
  type DropTestSnapshot,
} from "@/lib/vela/drop-test";

const SITE = "https://giveaway.solportalwallet.com";

type PageData = {
  enabled: boolean;
  siteKey: string | null;
  fakeVerifier: boolean;
  snapshot: DropTestSnapshot | null;
  error: string | null;
};

const getPageData = createServerFn({ method: "GET" })
  .validator((input: { id: string }) => ({ id: typeof input?.id === "string" ? input.id : "" }))
  .handler(async ({ data }): Promise<PageData> => {
    const { getDropTestPageData } = await import("@/lib/vela/drop-test.server");
    const { getRequest, setResponseHeader } = await import("@tanstack/react-start/server");
    let request: Request | null = null;
    try {
      request = getRequest() ?? null;
    } catch {
      request = null;
    }
    return getDropTestPageData(data.id, {
      request,
      setCookieHeader: (value) => setResponseHeader("set-cookie", value),
    });
  });

export const Route = createFileRoute("/drop-test/$id")({
  loader: ({ params }) => getPageData({ data: { id: params.id } }),
  head: () => ({
    meta: [
      { title: DROP_TEST_TITLE },
      { name: "description", content: DROP_TEST_DESCRIPTION },
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
      { name: "share-card", content: "route" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: "SolPortal" },
      { property: "og:url", content: `${SITE}/drop-test` },
      { property: "og:title", content: DROP_TEST_TITLE },
      { property: "og:description", content: DROP_TEST_DESCRIPTION },
      { property: "og:image", content: `${SITE}${DROP_TEST_OG_PATH}` },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { property: "og:image:alt", content: "SolPortal Giveaway Links gold envelope emblem and flame logo — Practice only, no real prize, fee 0" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: DROP_TEST_TITLE },
      { name: "twitter:description", content: DROP_TEST_DESCRIPTION },
      { name: "twitter:image", content: `${SITE}${DROP_TEST_OG_PATH}` },
      { name: "twitter:image:alt", content: "SolPortal Giveaway Links gold envelope emblem and flame logo — Practice only, no real prize, fee 0" },
    ],
    links: [{ rel: "canonical", href: `${SITE}/drop-test` }],
  }),
  component: DropTestRoute,
});

type TurnstileApi = {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove?: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

function DropTestRoute() {
  const { id } = Route.useParams();
  const initial = Route.useLoaderData();
  const [snapshot, setSnapshot] = useState<DropTestSnapshot | null>(initial.snapshot);
  const [error, setError] = useState<string | null>(initial.error);
  const [phase, setPhase] = useState<DropTestPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(initial.fakeVerifier ? "fake-pass" : null);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  // One idempotency key per attempt, persisted until a terminal outcome, so
  // a double-tap or a retry after a lost response replays instead of
  // counting twice.
  const attemptKey = useCallback(
    (action: "enter" | "claim"): string => {
      const storageKey = `sp-drop-test:${id}:${action}`;
      try {
        const existing = window.sessionStorage.getItem(storageKey);
        if (existing) return existing;
        const fresh = crypto.randomUUID();
        window.sessionStorage.setItem(storageKey, fresh);
        return fresh;
      } catch {
        return crypto.randomUUID();
      }
    },
    [id],
  );
  const clearAttemptKey = useCallback(
    (action: "enter" | "claim") => {
      try {
        window.sessionStorage.removeItem(`sp-drop-test:${id}:${action}`);
      } catch {
        // Storage-partitioned webview: the page-load cookie still dedupes.
      }
    },
    [id],
  );

  const refresh = useCallback(async () => {
    if (!initial.enabled) return;
    try {
      const response = await fetch(`/api/drop-test/${encodeURIComponent(id)}/counter`, {
        headers: { accept: "application/json" },
      });
      const body = (await response.json().catch(() => null)) as { snapshot?: DropTestSnapshot; error?: string } | null;
      if (response.ok && body?.snapshot) {
        setSnapshot(body.snapshot);
        setError(null);
      } else if (response.status === 404) {
        setSnapshot(null);
        setError("not-found");
      }
    } catch {
      // Polling failure leaves the last snapshot on screen; entry still fails
      // closed server-side if Redis/Turnstile is unavailable.
    }
  }, [id, initial.enabled]);

  useEffect(() => {
    if (!initial.enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") await refresh();
      if (!cancelled) timer = setTimeout(tick, 3_000 + Math.random() * 2_000);
    };
    timer = setTimeout(tick, 3_000 + Math.random() * 2_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [initial.enabled, refresh]);

  const turnstileAction = snapshot?.state === "opened" ? "drop-test-claim" : "drop-test-entry";

  useEffect(() => {
    if (!initial.enabled || initial.fakeVerifier || !initial.siteKey || !widgetRef.current) return;
    let cancelled = false;
    const render = () => {
      if (cancelled || !widgetRef.current || !window.turnstile || widgetIdRef.current) return;
      widgetIdRef.current = window.turnstile.render(widgetRef.current, {
        sitekey: initial.siteKey!,
        action: turnstileAction,
        callback: (value) => setToken(value),
        "expired-callback": () => setToken(null),
        "error-callback": () => {
          setToken(null);
          setPhase("turnstile-fail");
          setMessage("Anti-bot check failed to load. Nothing was counted. Try the exact SolPortal test link again.");
        },
      });
    };
    if (window.turnstile) {
      render();
    } else {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.onload = render;
      script.onerror = () => {
        setPhase("turnstile-fail");
        setMessage("Anti-bot check could not load. Nothing was counted.");
      };
      document.head.appendChild(script);
    }
    return () => {
      cancelled = true;
      // Entry and claim tokens are action-bound: tear the widget down when
      // the state flips so the claim token is minted for drop-test-claim.
      if (widgetIdRef.current) window.turnstile?.remove?.(widgetIdRef.current);
      widgetIdRef.current = null;
      setToken(null);
    };
  }, [initial.enabled, initial.fakeVerifier, initial.siteKey, turnstileAction, snapshot?.state]);

  const post = useCallback(
    async (action: "enter" | "claim") => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setPhase("entering");
      setMessage(null);
      try {
        const response = await fetch(`/api/drop-test/${encodeURIComponent(id)}/entry`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            action,
            idempotencyKey: attemptKey(action),
            turnstileToken: token ?? "",
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          outcome?: string;
          count?: number;
          ordinal?: number | null;
          winner?: boolean;
        } | null;
        const outcome = body?.outcome ?? "error";
        const terminal = [
          "winner",
          "counted",
          "duplicate-cookie",
          "duplicate-ip",
          "claimed-sim",
          "already-claimed-sim",
          "not-winner",
          "cap-reached",
        ].includes(outcome) || outcome.startsWith("closed");
        if (terminal) clearAttemptKey(action);
        if (outcome === "winner") {
          setPhase("winner");
          setMessage(`You opened the fake envelope at entry ${body?.ordinal ?? body?.count}. Fake-claim before the short window ends.`);
        } else if (outcome === "counted") {
          setPhase("counted");
          setMessage(`Counted. You are entry ${body?.ordinal ?? body?.count}. One entry per person.`);
        } else if (outcome === "duplicate-cookie" || outcome === "duplicate-ip") {
          setPhase("duplicate");
          setMessage("Already counted from this browser or network. Nothing extra was counted.");
        } else if (outcome === "claimed-sim" || outcome === "already-claimed-sim") {
          setPhase("claimed");
          setMessage("Fake claim complete. No prize was paid.");
        } else if (outcome === "not-winner") {
          setPhase("error");
          setMessage("This browser did not open it, so it cannot fake-claim.");
        } else if (outcome === "turnstile-failed") {
          setPhase("turnstile-fail");
          setMessage(
            action === "claim"
              ? "Anti-bot check did not pass. Nothing was claimed."
              : "Anti-bot check did not pass. Nothing was counted.",
          );
        } else if (outcome === "rate-limited-ip") {
          setPhase("error");
          setMessage("Too many attempts from this network. Nothing extra was counted.");
        } else if (outcome === "paused-budget") {
          setPhase("error");
          setMessage("The test command budget paused entries. Nothing was counted.");
        } else if (outcome.startsWith("closed-") || outcome === "cap-reached" || outcome === "closed") {
          setPhase("error");
          setMessage("This fake envelope is closed. Nothing extra was counted.");
        } else {
          setPhase("error");
          setMessage("Entry was not counted. Try again from the exact SolPortal test link.");
        }
      } catch {
        setPhase("error");
        setMessage("Entry was not counted. Check your connection and try again.");
      } finally {
        inFlightRef.current = false;
        if (!initial.fakeVerifier) {
          setToken(null);
          if (widgetIdRef.current) window.turnstile?.reset(widgetIdRef.current);
        }
        void refresh();
      }
    },
    [attemptKey, clearAttemptKey, id, initial.fakeVerifier, refresh, token],
  );

  return (
    <DropTestPageView
      enabled={initial.enabled}
      snapshot={snapshot}
      error={error}
      phase={phase}
      message={message}
      canEnter={Boolean(token)}
      canClaim={Boolean(token)}
      fakeVerifier={initial.fakeVerifier}
      turnstileSlot={
        initial.enabled && !initial.fakeVerifier ? (
          <div ref={widgetRef} style={{ minHeight: 65, marginBottom: 14 }} aria-label="Anti-bot check" />
        ) : null
      }
      onEnter={() => void post("enter")}
      onClaim={() => void post("claim")}
    />
  );
}
