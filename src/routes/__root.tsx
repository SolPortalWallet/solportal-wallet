// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { AuthProvider } from "@/lib/auth/provider";
import { useEffect } from "react";
import { startTelegramMiniApp } from "@/lib/telegram/mini-app";
import { capturePartnerRef } from "@/lib/vela/partner-ref";
import { captureWalletRef } from "@/lib/vela/wallet-ref";
import { referralLinksEnabled } from "@/lib/vela/claim-flags";
import { CLAIM_FRAGMENT_GUARD_JS } from "@/lib/vela/claim-scrub";
import { installCrashReporter } from "@/lib/vela/crash-report";
import { installChunkReloadGuard } from "@/lib/vela/chunk-reload";
import { installUpdateCheck } from "@/lib/vela/update-check";
import { DEFAULT_CARD_SKIN_SRC } from "@/lib/vela/card-skins";
import { DomainMigrationBanner } from "@/components/vela/domain-migration-banner";
import appCss from "../styles.css?url";

const APP_NAME = "SolPortal";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: APP_NAME },
      {
        name: "description",
        content:
          "SolPortal is a non-custodial Solana wallet with Jupiter swaps, an Explore directory, and an in-app dApp signer.",
      },
      { name: "theme-color", content: "#09090b" },
      { name: "apple-mobile-web-app-title", content: "SolPortal" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "mobile-web-app-capable", content: "yes" },
    ],
    links: [
      // Google Search shows a site icon only from a crawlable raster favicon (multiple of 48px).
      { rel: "icon", href: "/favicon.ico", sizes: "any" },
      { rel: "icon", type: "image/png", sizes: "192x192", href: "/favicon.png" },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      // Default Home balance-card skin; the card itself loads eagerly with high fetch priority.
      { rel: "preload", as: "image", type: "image/svg+xml", href: DEFAULT_CARD_SKIN_SRC, fetchPriority: "high" },
      // Brand fonts are self-hosted (see @font-face in styles.css); preload the body face.
      { rel: "preload", as: "font", type: "font/woff2", href: "/fonts/outfit-latin-var.woff2", crossOrigin: "anonymous" },
      { rel: "manifest", href: "/__grok/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
    scripts: [
      // Claim links: lift the secret out of the address bar before anything else runs, and keep URL
      // fragments out of analytics (src/lib/vela/claim-scrub.ts). Must stay first.
      { children: CLAIM_FRAGMENT_GUARD_JS },
      { children: "window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};" },
      { src: "/_vercel/insights/script.js", defer: true },
    ],
  }),
  component: RootDocument,
});

function CrashReporter() {
  useEffect(() => installCrashReporter(), []);
  // Telegram Mini App (t.me/SolPortalWalletbot): no-op unless Telegram opened the page.
  useEffect(() => startTelegramMiniApp(), []);
  // Partner ref (?ref=<code> or Telegram start param), kept on the device for SOL -> GRAM swaps.
  useEffect(() => {
    capturePartnerRef();
    // Wallet referral (?ref=sp-…), kept on this device only. Off unless VITE_REFERRAL_LINKS=true.
    if (referralLinksEnabled()) captureWalletRef();
  }, []);
  // Stale-deploy guard (one reload on a missing chunk) + the light "Update available" check.
  useEffect(() => {
    const offGuard = installChunkReloadGuard();
    const offCheck = installUpdateCheck();
    return () => {
      offGuard();
      offCheck();
    };
  }, []);
  return null;
}

/** Installable app: register the service worker on the real site only (not in embedded previews). */
function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (window.self !== window.top) return;
    if (!/^https:/.test(window.location.protocol)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  return null;
}

function RootDocument() {
  return (
    <html lang="en" suppressHydrationWarning style={{ background: "#050506", colorScheme: "dark" }}>
      <head>
        <HeadContent />
      </head>
      {/* Inline dark first paint: no white flash in X/Telegram webviews before CSS loads. */}
      <body style={{ background: "#050506" }}>
        <DomainMigrationBanner />
        <CrashReporter />
        <ServiceWorker />
        <AuthProvider>
          <Outlet />
        </AuthProvider>
        <Scripts />
      </body>
    </html>
  );
}
