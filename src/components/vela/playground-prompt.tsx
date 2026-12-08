// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { FlaskConical } from "lucide-react";
import { writePreference } from "@/lib/vela/network";
import { useVela } from "@/lib/vela/store";
import { GhostButton, Overlay, PrimaryButton } from "@/components/vela/ui";

/**
 * Shown where a Playground (sandbox) feature needs a Playground wallet and there is none, e.g. a
 * mainnet-only user who switched the pill to Playground or opened Stake. Creating one reuses the
 * existing "Add wallet" sheet; nothing here touches the Mainnet Wallet.
 */
export function PlaygroundPrompt({ title = "Playground only", detail, mainnet }: { title?: string; detail?: string; mainnet?: boolean }) {
  const setSheet = useVela((state) => state.setSheet);
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-surface-2 text-accent">
          <FlaskConical className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">{title}</p>
          <p className="mt-1 text-sm text-pretty text-muted">
            {detail ?? "This runs in the Playground with simulated funds. Nothing broadcasts. Create a Playground wallet to try it."}
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <PrimaryButton
          onClick={() => {
            writePreference("sandbox");
            setSheet({ kind: "add-wallet" });
          }}
        >
          Create a Playground wallet
        </PrimaryButton>
        {mainnet ? <GhostButton onClick={() => writePreference("mainnet")}>Back to Mainnet</GhostButton> : null}
      </div>
    </div>
  );
}

/** Fallback for a Playground sheet (Send / Receive) opened with no Playground wallet. */
export function PlaygroundOnlySheet() {
  const setSheet = useVela((state) => state.setSheet);
  return (
    <Overlay label="Playground only" onClose={() => setSheet(null)}>
      <PlaygroundPrompt detail="Simulated send and receive need a Playground wallet. To send or receive real SOL, use your Mainnet Wallet." />
    </Overlay>
  );
}
