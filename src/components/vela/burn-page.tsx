// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { ExternalIncineratorView } from "@/components/vela/external-incinerator-view";
import { useTelegramMode } from "@/lib/telegram/mode";

/**
 * Telegram mode: this page connects an outside wallet (Phantom, Solflare…), which Telegram's blockchain
 * guidelines don't allow in a Mini App, so it points to the in-app cleanup instead. Elsewhere unchanged.
 */
export function BurnPage() {
  const telegram = useTelegramMode();
  if (!telegram) return <ExternalIncineratorView />;
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-base text-pretty text-fg">Connecting an outside wallet isn&apos;t available in Telegram.</p>
      <p className="text-sm text-pretty text-muted">Clean up and reclaim rent from your SolPortal wallet under Assets.</p>
      <a href="/" className="flex h-12 items-center justify-center rounded-control bg-accent px-6 text-base font-bold text-on-accent">
        Back to wallet
      </a>
    </main>
  );
}
