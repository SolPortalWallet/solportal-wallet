// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useState } from "react";
import { BookmarkPlus, Check, Copy, ExternalLink, Send, X } from "lucide-react";
import { isSolanaAddress } from "@/lib/vela/address";
import {
  ADDRESS_NAME_MAX,
  isSavedAddress,
  readAddressBook,
  saveToAddressBook,
} from "@/lib/vela/address-book";
import { shortAddr } from "@/lib/vela/format";
import { GhostButton, PrimaryButton } from "@/components/vela/ui";
import { DragonVideo } from "@/components/vela/dragon-video";
import { OutLink } from "@/components/vela/out-link";
import { useVisibility } from "@/lib/telegram/mode";

const GOLD = "#e0b86a";

/** Public SolPortal Telegram channel, offered after an incinerator success. */
export const CHANNEL_URL = "https://t.me/SolPortalChannel";

/**
 * Shared success sheet for mainnet Send, Swap and Incinerator: the amount floats above a bottom
 * sheet with an engraved gold check, the transaction ID (copy) and a Solscan link.
 * Send also offers to save the recipient to the local address book.
 */
export function MainnetSuccessSheet({
  amount,
  usd,
  subline,
  signatures,
  saveAddress,
  showChannel,
  dragonFire = false,
  onClose,
}: {
  /** e.g. "0.002915478 SOL" */
  amount: string;
  /** e.g. "≈ $0.42"; omitted when there is no price. */
  usd?: string | null;
  /** e.g. "Sent to CNGY…oCzm" */
  subline: string;
  /** First one is the headline transaction; more (incinerator batches) get their own Solscan links. */
  signatures: string[];
  /** Send only: the recipient, offered for the address book unless already saved. */
  saveAddress?: string;
  /** Incinerator only: invite the user to the SolPortal Telegram channel. */
  showChannel?: boolean;
  /** Incinerator done only: earned fire, mounted only on success. Default off (Send/Swap unchanged). */
  dragonFire?: boolean;
  onClose: () => void;
}) {
  const sig = signatures[0] ?? "";
  // Telegram mode: no links out to Solscan (the transaction ID row above copies instead).
  const show = useVisibility();
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(true);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    setSaved(saveAddress ? isSavedAddress(readAddressBook(isSolanaAddress), saveAddress) : true);
  }, [saveAddress]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);

  function copySig() {
    navigator.clipboard?.writeText(sig).then(
      () => setCopied(true),
      () => undefined,
    );
  }

  function save() {
    if (!saveAddress) return;
    saveToAddressBook(saveAddress, name, isSolanaAddress);
    setSaved(true);
    setNaming(false);
  }

  return (
    <div
      className="safe-header absolute inset-0 z-50 flex flex-col overflow-y-auto bg-black/85 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Transaction succeeded"
    >
      <div className="flex flex-1 flex-col items-center justify-end px-6 pt-4 pb-6 text-center">
        {dragonFire ? (
          <div className="mb-4 w-[min(240px,64vw,26dvh)] shrink-0"><DragonVideo variant="landing" /></div>
        ) : null}
        <p className="max-w-full text-[34px] leading-tight font-semibold tracking-tight break-all tabular-nums">
          {amount}
        </p>
        {usd ? <p className="mt-1 text-sm text-muted tabular-nums">{usd}</p> : null}
        <p className="mt-2 text-sm text-fg/85">{subline}</p>
      </div>

      <div
        className="success-rise nav-safe rounded-t-[28px] border-t border-[#e0b86a]/40 px-5 pt-3 pb-6"
        style={{ background: "linear-gradient(180deg, #1d1a14 0%, #121110 70%)" }}
      >
        <div className="flex items-center justify-between">
          <span className="w-10" />
          <span className="h-1 w-10 rounded-full bg-[#e0b86a]/30" aria-hidden />
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="grid size-10 place-items-center rounded-full text-muted active:text-fg"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="mt-1 flex flex-col items-center">
          <span
            className="success-pop relative grid size-20 place-items-center rounded-[24px] border border-[#f5dca0]/60"
            style={{
              background: "linear-gradient(145deg, #f3d48f 0%, #e0b86a 45%, #a9822f 100%)",
              boxShadow:
                "0 10px 30px rgb(224 184 106 / 0.28), inset 0 1px 0 rgb(255 255 255 / 0.45), inset 0 -2px 0 rgb(0 0 0 / 0.18)",
            }}
          >
            <span
              aria-hidden
              className="pointer-events-none absolute inset-1.5 rounded-[19px] border border-[#15130f]/15"
            />
            <Check className="size-10 text-[#15130f]" strokeWidth={3} aria-hidden />
          </span>
          <p className="mt-3 text-xl font-semibold">Success</p>
        </div>

        <dl className="mt-5 divide-y divide-line rounded-control border border-[#e0b86a]/20 bg-surface/60 text-sm">
          <div className="flex items-center justify-between gap-3 px-3 py-3">
            <dt className="text-muted">Transaction ID</dt>
            <dd>
              <button
                type="button"
                onClick={copySig}
                aria-label="Copy transaction ID"
                className="flex items-center gap-1.5 font-mono text-xs active:text-[#e0b86a]"
              >
                {copied ? <span className="font-sans text-[#e0b86a]">Copied</span> : shortAddr(sig)}
                {copied ? (
                  <Check className="size-3.5 text-[#e0b86a]" aria-hidden />
                ) : (
                  <Copy className="size-3.5" style={{ color: GOLD }} aria-hidden />
                )}
              </button>
            </dd>
          </div>
          {show.outboundLinks ? (
          <div className="flex items-center justify-between gap-3 px-3 py-3">
            <dt className="text-muted">Explorer</dt>
            <dd>
              <a
                href={`https://solscan.io/tx/${sig}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 text-sm"
              >
                Solscan <ExternalLink className="size-3.5" style={{ color: GOLD }} aria-hidden />
              </a>
            </dd>
          </div>
          ) : null}
          {signatures.slice(1).map((s, i) => (
            <div key={s} className="flex items-center justify-between gap-3 px-3 py-2.5">
              <dt className="text-xs text-muted">Transaction {i + 2}</dt>
              <dd>
                <OutLink
                  href={`https://solscan.io/tx/${s}`}
                  className="flex items-center gap-1.5 font-mono text-xs"
                  copyText={s}
                  copyLabel={
                    <>
                      {shortAddr(s)} <Copy className="size-3" style={{ color: GOLD }} aria-label="Copy transaction ID" />
                    </>
                  }
                >
                  {shortAddr(s)}{" "}
                  <ExternalLink className="size-3" style={{ color: GOLD }} aria-hidden />
                </OutLink>
              </dd>
            </div>
          ))}
        </dl>

        {saveAddress && naming ? (
          <div className="mt-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted">
                Name (optional) · {shortAddr(saveAddress)}
              </span>
              <input
                value={name}
                autoFocus
                maxLength={ADDRESS_NAME_MAX}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") save();
                }}
                placeholder="e.g. Coinbase, Mom"
                className="h-12 w-full rounded-control border border-line bg-bg px-3 text-base outline-none focus:border-[#e0b86a]"
              />
            </label>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <GhostButton onClick={() => setNaming(false)}>Cancel</GhostButton>
              <PrimaryButton onClick={save}>Save</PrimaryButton>
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-2">
            {saveAddress && !saved ? (
              <PrimaryButton onClick={() => setNaming(true)}>
                <BookmarkPlus className="mr-2 size-4" aria-hidden /> Save address
              </PrimaryButton>
            ) : null}
            {saveAddress && saved ? (
              <p className="text-center text-xs text-[#e0b86a]">
                Address saved · pick it from Saved on the Send screen
              </p>
            ) : null}
            {showChannel ? (
              <a
                href={CHANNEL_URL}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-2 rounded-control border border-[#e0b86a]/30 bg-surface/60 px-3 py-3 text-sm"
              >
                <Send className="size-4" style={{ color: GOLD }} aria-hidden />
                Join our Telegram channel for tips
              </a>
            ) : null}
            <GhostButton onClick={onClose} className="border-[#e0b86a]/30">
              Close
            </GhostButton>
          </div>
        )}
      </div>
    </div>
  );
}
