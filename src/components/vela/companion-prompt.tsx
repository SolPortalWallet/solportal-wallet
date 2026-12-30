// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

/**
 * Reverse-swap prompt for imported private-key wallets with no companion
 * addresses yet (Joe, 2026-12-30): the refund box is empty because the
 * Solana key makes no other-chain address. Guidance only — the paste field
 * stays usable, and adding companion addresses happens in Security behind
 * its backup gate. Practice shows the same shape, simulated.
 */
export function CompanionPrompt({ network, practice = false, onAddCompanion }: {
  network: string;
  practice?: boolean;
  onAddCompanion?: () => void;
}) {
  return (
    <div data-testid="companion-prompt-reverse" className="mt-3 rounded-[20px] border border-[#ffd21f]/50 bg-[#ffd21f]/5 px-3.5 py-3">
      <p className="text-sm font-semibold">No {network} refund address yet</p>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {practice
          ? `Practice preview: on a real wallet imported with a private key, there is no ${network} address of its own until companion addresses are added. Add companion addresses in Security on the Mainnet Wallet, or paste your own ${network} refund address. No real keys here.`
          : `This wallet was imported with a private key, so it has no ${network} address of its own. Add companion addresses in Security to get one, or paste your own ${network} refund address below — either works.`}
      </p>
      <button
        type="button"
        onClick={onAddCompanion}
        className="mt-2.5 inline-flex min-h-11 items-center rounded-full border border-[#ffd21f]/70 px-4 text-sm font-semibold text-[#ffd21f] active:bg-[#ffd21f]/10"
      >
        Add companion addresses in Security
      </button>
    </div>
  );
}
