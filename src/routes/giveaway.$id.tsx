// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Public mainnet giveaway entry link. Share card is per-drop (banner 1
 * + odds, prize/version from the envelope server-side); canonical and
 * og:url stay generic, and no winner, handle, or secret rides metadata
 * or banner. Entry and claim are deliberate POST taps with Turnstile;
 * page loads count nothing. Winner claim token lives in
 * sessionStorage only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { GiveawayMainnetEntryView, type GiveawayEntryPhase } from "@/components/vela/giveaway-mainnet-entry";
import { GiveawayTurnstile } from "@/components/vela/giveaway-turnstile";
import {
  GIVEAWAY_MAINNET_DESCRIPTION,
  GIVEAWAY_MAINNET_DESCRIPTION_GENERIC,
  GIVEAWAY_MAINNET_DESCRIPTION_LEGACY,
  GIVEAWAY_MAINNET_TITLE,
  GIVEAWAY_RULES_VERSION_WEIGHTED,
  giveawayMainnetOgPath,
  type GiveawayMainnetSnapshot,
} from "@/lib/vela/giveaway-mainnet";

const SITE = "https://app.solportalwallet.com";

type PageData = {
  enabled: boolean;
  siteKey: string | null;
  paused: boolean;
  snapshot: GiveawayMainnetSnapshot | null;
  error: string | null;
};

const getPageData = createServerFn({ method: "GET" })
  .validator((input: { id: string }) => ({ id: typeof input?.id === "string" ? input.id : "" }))
  .handler(async ({ data }): Promise<PageData> => {
    const { getGiveawayPageData } = await import("@/lib/vela/giveaway-mainnet.server");
    const { getRequest, setResponseHeader } = await import("@tanstack/react-start/server");
    let request: Request | null = null;
    try {
      request = getRequest() ?? null;
    } catch {
      request = null;
    }
    return getGiveawayPageData(data.id, {
      request,
      setCookieHeader: (value) => setResponseHeader("set-cookie", value),
    });
  });

export const Route = createFileRoute("/giveaway/$id")({
  loader: ({ params }) => getPageData({ data: { id: params.id } }),
  head: ({ loaderData, params }) => {
    // Version-true share copy: weighted wording only on weighted
    // envelopes, legacy wording on legacy, neutral when unknown.
    // Version copy only while entries are actually open; a claimed,
    // expired, or paused drop gets neutral metadata like its card.
    const live = loaderData?.snapshot?.state === "open" && !loaderData?.paused;
    const version = live ? loaderData?.snapshot?.rulesVersion : undefined;
    const description =
      version === GIVEAWAY_RULES_VERSION_WEIGHTED
        ? GIVEAWAY_MAINNET_DESCRIPTION
        : version === 1
          ? GIVEAWAY_MAINNET_DESCRIPTION_LEGACY
          : GIVEAWAY_MAINNET_DESCRIPTION_GENERIC;
    const alt =
      version === GIVEAWAY_RULES_VERSION_WEIGHTED
        ? "SolPortal Giveaway Links — Solomon guarding a sealed prize chest, 50 entries, entry 1 can win, sealed-spot odds rise as it fills, free entry, fee 0, winner gets the full prize"
        : version === 1
          ? "SolPortal Giveaway Links — Solomon guarding a sealed prize chest, 50 entries, one sealed spot 30-50, entries 1-29 cannot win, free entry, fee 0, winner gets the full prize"
          : "SolPortal Giveaway Links — Solomon guarding a sealed prize chest, 50 entries, one sealed spot, free entry, fee 0, winner gets the full prize";
    const ogImage = `${SITE}${giveawayMainnetOgPath(params.id)}`;
    return {
      meta: [
        { title: GIVEAWAY_MAINNET_TITLE },
        { name: "description", content: description },
        { name: "robots", content: "noindex, nofollow" },
        { name: "referrer", content: "no-referrer" },
        { name: "share-card", content: "route" },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "SolPortal" },
        { property: "og:url", content: `${SITE}/giveaway` },
        { property: "og:title", content: GIVEAWAY_MAINNET_TITLE },
        { property: "og:description", content: description },
        { property: "og:image", content: ogImage },
        { property: "og:image:type", content: "image/png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: alt },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: GIVEAWAY_MAINNET_TITLE },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: ogImage },
        { name: "twitter:image:alt", content: alt },
      ],
      links: [{ rel: "canonical", href: `${SITE}/giveaway` }],
    };
  },
  component: GiveawayRoute,
});

function GiveawayRoute() {
  const { id } = Route.useParams();
  const initial = Route.useLoaderData();
  const [snapshot, setSnapshot] = useState<GiveawayMainnetSnapshot | null>(initial.snapshot);
  const [error, setError] = useState<string | null>(initial.error);
  const [phase, setPhase] = useState<GiveawayEntryPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [claimAddress, setClaimAddress] = useState("");
  const [claimToken, setClaimToken] = useState<string | null>(null);
  const [payoutSig, setPayoutSig] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    try {
      setClaimToken(window.sessionStorage.getItem(`sp-giveaway-claim:${id}`));
    } catch {
      /* storage-partitioned webview: reissue path covers it */
    }
  }, [id]);

  const attemptKey = useCallback(
    (action: string): string => {
      const storageKey = `sp-giveaway:${id}:${action}`;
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
    (action: string) => {
      try {
        window.sessionStorage.removeItem(`sp-giveaway:${id}:${action}`);
      } catch {
        /* cookie dedupe still applies */
      }
    },
    [id],
  );

  const refresh = useCallback(async () => {
    if (!initial.enabled) return;
    try {
      const response = await fetch(`/api/giveaway/${encodeURIComponent(id)}/counter`, {
        headers: { accept: "application/json" },
      });
      const body = (await response.json().catch(() => null)) as { snapshot?: GiveawayMainnetSnapshot } | null;
      if (response.ok && body?.snapshot) {
        setSnapshot(body.snapshot);
        setError(null);
      } else if (response.status === 404) {
        setSnapshot(null);
        setError("not-found");
      }
    } catch {
      /* polling failure leaves last snapshot; entry fails closed server-side */
    }
  }, [id, initial.enabled]);

  useEffect(() => {
    if (!initial.enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 4_000);
    return () => clearInterval(timer);
  }, [initial.enabled, refresh]);

  const post = useCallback(
    async (action: "enter" | "claim" | "reissue") => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setPhase(action === "enter" ? "entering" : "claiming");
      setMessage(null);
      try {
        const response = await fetch(`/api/giveaway/${encodeURIComponent(id)}/entry`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            action,
            idempotencyKey: attemptKey(action),
            turnstileToken: token ?? "",
            ...(action === "claim" ? { claimToken: claimToken ?? "", address: claimAddress.trim() } : {}),
          }),
        });
        const body = (await response.json().catch(() => null)) as {
          outcome?: string;
          ordinal?: number | null;
          count?: number;
          claimToken?: string | null;
          payoutSig?: string | null;
        } | null;
        const outcome = body?.outcome ?? "error";
        if (["winner", "counted", "duplicate-cookie", "duplicate-ip", "claimed", "already-claimed", "reissued"].includes(outcome)) {
          clearAttemptKey(action);
        }
        if (body?.claimToken) {
          setClaimToken(body.claimToken);
          try {
            window.sessionStorage.setItem(`sp-giveaway-claim:${id}`, body.claimToken);
          } catch {
            /* token held in memory for this tab */
          }
        }
        if (body?.payoutSig) setPayoutSig(body.payoutSig);
        switch (outcome) {
          case "winner":
            setPhase("winner");
            setMessage(`You opened it at entry ${body?.ordinal ?? body?.count}. Claim within 48 hours in this browser.`);
            break;
          case "counted":
            setPhase("counted");
            setMessage(`Counted. You are entry ${body?.ordinal ?? body?.count}. One entry per person.`);
            break;
          case "duplicate-cookie":
          case "duplicate-ip":
            setPhase("duplicate");
            setMessage("Already counted from this browser or network. Nothing extra was counted.");
            break;
          case "claimed":
          case "already-claimed":
            setPhase("claimed");
            setMessage("Prize paid to your address. Proof link is on the envelope card.");
            break;
          case "paying":
            setPhase("paying");
            setMessage("Payout sent and confirming. Tap Check payout in a moment — do not claim from another browser.");
            break;
          case "reissued":
            setPhase("winner");
            setMessage("New claim code issued in this browser. Claim your prize below.");
            break;
          case "turnstile-failed":
            setPhase("turnstile-fail");
            setMessage("Anti-bot check did not pass. Nothing was counted or claimed.");
            break;
          case "not-winner":
            setPhase("error");
            setMessage("This browser did not open it, so it cannot claim.");
            break;
          case "invalid-address":
            setPhase("winner");
            setMessage("That address does not look like a Solana address. Check it and try again.");
            break;
          case "paused":
            setPhase("error");
            setMessage("Entries are paused right now. Nothing was counted.");
            break;
          default:
            setPhase("error");
            setMessage(
              outcome.startsWith("closed")
                ? "This envelope is closed. Nothing extra was counted."
                : "That did not go through. Try again from the exact SolPortal link.",
            );
        }
      } catch {
        setPhase("error");
        setMessage("That did not go through. Check your connection and try again.");
      } finally {
        inFlightRef.current = false;
        setToken(null);
        setTurnstileReset((n) => n + 1);
        void refresh();
      }
    },
    [id, token, claimToken, claimAddress, attemptKey, clearAttemptKey, refresh],
  );

  const turnstileAction =
    phase === "winner" || phase === "claiming" || phase === "paying" || snapshot?.state === "opened" || snapshot?.state === "revealed"
      ? "giveaway-claim"
      : "giveaway-entry";

  return (
    <GiveawayMainnetEntryView
      enabled={initial.enabled}
      snapshot={snapshot}
      error={error}
      phase={phase}
      message={message}
      canEnter={Boolean(token)}
      paused={initial.paused}
      turnstileSlot={
        initial.enabled ? (
          <GiveawayTurnstile siteKey={initial.siteKey} action={turnstileAction} resetSignal={turnstileReset} onToken={setToken} />
        ) : null
      }
      claimAddress={claimAddress}
      onClaimAddress={setClaimAddress}
      onEnter={() => void post("enter")}
      onClaim={() => void post("claim")}
      onReissue={() => void post("reissue")}
      hasClaimToken={Boolean(claimToken)}
      payoutSig={payoutSig}
    />
  );
}
