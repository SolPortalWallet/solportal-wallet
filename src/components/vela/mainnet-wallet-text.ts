// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Pure rules and copy for the Solana Mainnet Wallet screen, by mode and wallet kind.
 *
 * In Telegram this screen is the Solana section under Assets: Receive is Solana only (the TON
 * address lives on TON Home, and Ethereum / BNB Chain / Bitcoin chips don't belong in the Mini
 * App), and the notes under it must not mention what Telegram mode hides — the in-app browser,
 * site approvals, Practice mode. A private-key wallet has no recovery phrase in any mode, so its
 * backup note names the key, never a phrase. Outside Telegram the chains and the phrase-wallet
 * copy are exactly what they were.
 */

/**
 * Networks the Solana wallet's Receive offers: Solana only in Telegram, undefined (ReceivePanel's
 * default, every chain) outside it. TON Home passes ["ton"] itself.
 */
export function solanaReceiveChains(telegram: boolean): readonly ["sol"] | undefined {
  return telegram ? ["sol"] : undefined;
}

/**
 * Under a non-Solana Receive address. TON sending shipped in Telegram, so TON Home must not
 * still call it "coming soon"; on the web (and for the other chains) it still is.
 */
export function receivePhraseNote(telegram: boolean, chainId: string, chainName: string): string {
  const made = "Made from your recovery phrase on this device.";
  return telegram && chainId === "ton"
    ? made
    : `${made} Sending from ${chainName} in SolPortal is coming soon; your phrase also opens this address in other wallets.`;
}

export type MainnetWalletNotes = {
  /** What restores this wallet if this device's data goes away. */
  backup: string;
  /** Beta caps and what uses this wallet, in this mode. */
  beta: string;
};

/** The two notes under the Solana wallet's actions. Caps are passed in so this stays pure copy. */
export function mainnetWalletNotes({
  telegram,
  phraseWallet,
  sendCapSol,
  swapCapSol,
  dappCapSol,
}: {
  telegram: boolean;
  /** False for a wallet imported from a private key (no recovery phrase). */
  phraseWallet: boolean;
  sendCapSol: number;
  swapCapSol: number;
  /** Site-approval cap; named on the web only (Telegram has no site approvals). */
  dappCapSol: number;
}): MainnetWalletNotes {
  const cleared = telegram
    ? "If this device's SolPortal data is cleared, this wallet is removed from this device."
    : "Deleting the Home Screen app or clearing Safari data removes this wallet from this device.";
  const backup = phraseWallet
    ? `Your recovery phrase is your backup. ${cleared}`
    : `This wallet was imported from a private key, so it has no recovery phrase. Keep that private key backed up somewhere safe. ${cleared}`;
  const beta = telegram
    ? `Beta: up to ${sendCapSol} SOL per send and ${swapCapSol} SOL per swap. Swap, SOL → GRAM and Incinerator use this wallet.${phraseWallet ? " Your TON address is on TON Home." : ""}`
    : `Beta: up to ${sendCapSol} SOL per send, ${swapCapSol} SOL per swap and ${dappCapSol} SOL per site approval. Swap, Incinerator and the in-app browser use this wallet. Card buy is not live yet (Coinbase staging is in review). To practice with practice funds, turn on Practice mode in More › Settings & security.`;
  return { backup, beta };
}
