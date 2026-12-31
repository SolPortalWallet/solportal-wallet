// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/**
 * Send amount + review template — Vault Treasury (Joe approved 2026-12-31,
 * JUP still, for ALL coins). One presentation for every sendable coin and
 * ecosystem as each signer turns on: medallion exact logo, live balance/USD,
 * big amount, percent/MAX, recipient paste/scan, exact network, mint or
 * contract shortened with expand, cap/fee once. Review: full recipient,
 * recipient gets, fee maximum, cap share, left in wallet, SolPortal fee $0,
 * finality, swipe carrying amount+symbol+network.
 * Presentation only — parents own amounts, caps, fees and signing. Gated
 * coins never render this form; they keep the picker reason sheet.
 * Live values only: every number here is a prop, nothing is sampled.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, ClipboardPaste, QrCode, ShieldCheck, X } from "lucide-react";
import { TokenMark, engravedGoldButton, medallionRing } from "@/components/vela/ui";

export type SendTemplateCoin = {
  symbol: string;
  /** Exact network in words, e.g. "Solana", "Ethereum", "TON". */
  network: string;
  /** Mode pill suffix, e.g. "Mainnet" or "Practice". */
  mode: string;
  /** Exact-identity logo only (mint/contract/id matched by the parent). */
  image: string | null;
  /** "Mint" / "Contract" / "Native coin" — identity row label. */
  identityLabel: string;
  /** Full mint/contract, or null for a native coin. Shortened until expanded. */
  identity: string | null;
};

function shortIdentity(value: string): string {
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function CoinMedallion({ coin }: { coin: SendTemplateCoin }) {
  return (
    <span className={`relative grid size-24 shrink-0 place-items-center rounded-full border border-[#e0b86a]/60 bg-[radial-gradient(circle_at_50%_35%,#2a2113,#0d0b08_72%)] ${medallionRing} [&>span]:size-16`}>
      <TokenMark symbol={coin.symbol} src={coin.image} borderClassName="border-transparent" />
    </span>
  );
}

function TemplateShell({ coin, title, children }: { coin: SendTemplateCoin; title: string; children: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-[28px] border border-[#e0b86a]/30 bg-[radial-gradient(circle_at_50%_-10%,rgba(224,184,106,0.16),transparent_45%),linear-gradient(180deg,#17130d,#0c0a08_60%)] p-5 shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-serif text-[30px] leading-none font-semibold text-[#f7f1e3]">{title}</h3>
        <span className="shrink-0 rounded-full border border-[#e0b86a]/55 bg-[#e0b86a]/10 px-3 py-1.5 font-mono text-[10px] font-bold tracking-[0.2em] text-[#e0b86a] uppercase">
          {coin.network} · {coin.mode}
        </span>
      </div>
      {children}
    </div>
  );
}

function IdentityRow({ coin }: { coin: SendTemplateCoin }) {
  const [open, setOpen] = useState(false);
  if (!coin.identity) {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[#e0b86a]/25 bg-black/35 px-4 py-3">
        <span className="font-mono text-[11px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">{coin.identityLabel}</span>
        <span className="text-sm text-[#f3e3bd]">Native {coin.network} coin</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      className="mt-4 flex w-full items-center justify-between gap-3 rounded-2xl border border-[#e0b86a]/25 bg-black/35 px-4 py-3 text-left"
    >
      <span className="min-w-0">
        <span className="block font-mono text-[11px] font-bold tracking-[0.22em] text-[#e0b86a] uppercase">{coin.identityLabel}</span>
        <span className="mt-1 block font-mono text-[13px] break-all text-[#f7f1e3]">{open ? coin.identity : shortIdentity(coin.identity)}</span>
      </span>
      <ChevronDown aria-hidden className={`size-5 shrink-0 text-[#e0b86a] transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/** QR scan via the platform BarcodeDetector; honest refusal where unsupported. */
function ScanButton({ onScan }: { onScan: (value: string) => void }) {
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  function stop() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  }
  useEffect(() => stop, []);

  async function start() {
    setNote(null);
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: CanvasImageSource) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setNote("QR scan is not supported in this browser — paste the address instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setScanning(true);
      requestAnimationFrame(async () => {
        const video = videoRef.current;
        if (!video) return stop();
        video.srcObject = stream;
        await video.play().catch(() => undefined);
        const detector = new Detector({ formats: ["qr_code"] });
        const deadline = Date.now() + 60_000;
        while (streamRef.current && Date.now() < deadline) {
          try {
            const codes = await detector.detect(video);
            const raw = codes[0]?.rawValue?.trim();
            if (raw) {
              // Strip a solana: / ethereum: style scheme; the parent validates.
              onScan(raw.replace(/^[a-z]+:/i, "").split("?")[0]!);
              return stop();
            }
          } catch { /* frame not ready */ }
          await new Promise((r) => setTimeout(r, 250));
        }
        stop();
      });
    } catch {
      setNote("Camera unavailable — paste the address instead.");
      stop();
    }
  }

  return (
    <>
      <button type="button" onClick={() => (scanning ? stop() : void start())}
        className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-[#e0b86a]/45 bg-[#e0b86a]/10 px-3.5 text-sm font-bold text-[#f3e3bd]">
        {scanning ? <X className="size-4" aria-hidden /> : <QrCode className="size-4" aria-hidden />} {scanning ? "Stop" : "Scan QR"}
      </button>
      {scanning ? (
        <video ref={videoRef} playsInline muted aria-label="QR scanner camera"
          className="absolute inset-x-5 top-full z-10 mt-2 aspect-square w-[calc(100%-2.5rem)] rounded-2xl border border-[#e0b86a]/50 object-cover" />
      ) : null}
      {note ? <span role="status" className="absolute inset-x-0 top-full mt-2 text-xs text-amber-300">{note}</span> : null}
    </>
  );
}

export function SendAmountTemplate({
  coin, balanceLabel, balanceUsdLabel, amount, onAmount, amountUsdLabel,
  onPercent, percentDisabled, recipient, onRecipient, recipientPlaceholder,
  warning, capLine, error, reviewDisabled, reviewLabel, onReview, onCancel, children,
}: {
  coin: SendTemplateCoin;
  balanceLabel: string;
  balanceUsdLabel: string | null;
  amount: string;
  onAmount: (value: string) => void;
  amountUsdLabel: string | null;
  onPercent: (pct: number) => void;
  percentDisabled?: boolean;
  recipient: string;
  onRecipient: (value: string) => void;
  recipientPlaceholder: string;
  warning: string;
  capLine: string;
  error?: string | null;
  reviewDisabled: boolean;
  reviewLabel: string;
  onReview: () => void;
  onCancel: () => void;
  /** Parent extras (saved addresses, off-curve ack) under the recipient. */
  children?: ReactNode;
}) {
  const idBase = `send-${coin.network.toLowerCase()}-${coin.symbol.toLowerCase()}`;
  return (
    <TemplateShell coin={coin} title={`Send ${coin.symbol}`}>
      <div className="mt-5 flex flex-col items-center text-center">
        <CoinMedallion coin={coin} />
        <p className="mt-4 font-mono text-[11px] font-bold tracking-[0.28em] text-muted uppercase">Balance</p>
        <p className="mt-1 font-serif text-[26px] leading-none font-semibold text-[#f7f1e3] tabular-nums">{balanceLabel}</p>
        {balanceUsdLabel ? <p className="mt-1 text-sm text-[#e0b86a] tabular-nums">{balanceUsdLabel}</p> : null}
      </div>

      <div className="relative mt-5 overflow-hidden rounded-[22px] border border-[#e0b86a]/40 bg-black/45 px-4 pt-4 pb-4 text-center shadow-[inset_0_1px_0_rgba(224,184,106,0.3)]">
        <span aria-hidden className="pointer-events-none absolute inset-1.5 rounded-[18px] border border-[#e0b86a]/15" />
        <label htmlFor={`${idBase}-amount`} className="relative font-mono text-[11px] font-bold tracking-[0.24em] text-[#e0b86a] uppercase">
          Amount ({coin.symbol})
        </label>
        <div className="relative mt-1 flex items-baseline justify-center gap-2">
          <input
            id={`${idBase}-amount`}
            inputMode="decimal"
            value={amount}
            placeholder="0.00"
            onChange={(e) => onAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            className={`min-w-0 bg-transparent text-center font-serif font-semibold tracking-tight text-[#fffaf0] tabular-nums caret-[#e0b86a] outline-none placeholder:text-[#fffaf0]/70 ${amount.length > 9 ? "text-4xl" : amount.length > 6 ? "text-5xl" : "text-6xl"}`}
          />
          <span aria-hidden className="shrink-0 font-serif text-xl text-[#e0b86a]">{coin.symbol}</span>
        </div>
        {amountUsdLabel ? <p className="relative mt-1 text-sm text-muted tabular-nums">≈ {amountUsdLabel}</p> : null}
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2">
        {[25, 50, 75, 100].map((pct) => (
          <button key={pct} type="button" disabled={percentDisabled}
            aria-label={pct === 100 ? "Max amount" : `Send ${pct}%`}
            onClick={() => onPercent(pct)}
            className={`h-12 rounded-full border text-[15px] font-bold tabular-nums disabled:opacity-40 ${pct === 100 ? engravedGoldButton : "border-[#e0b86a]/35 bg-black/35 text-[#f7f1e3] active:bg-[#e0b86a]/15"}`}>
            {pct === 100 ? "MAX" : `${pct}%`}
          </button>
        ))}
      </div>

      <div className="relative mt-5">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${idBase}-to`} className="text-sm font-medium text-[#f7f1e3]">Recipient wallet address</label>
          <span className="ml-auto flex gap-2">
            <button type="button"
              onClick={() => { void navigator.clipboard?.readText().then((t) => t && onRecipient(t.trim())).catch(() => undefined); }}
              className="flex h-10 items-center gap-1.5 rounded-full border border-[#e0b86a]/45 bg-[#e0b86a]/10 px-3.5 text-sm font-bold text-[#f3e3bd]">
              <ClipboardPaste className="size-4" aria-hidden /> Paste
            </button>
            <ScanButton onScan={onRecipient} />
          </span>
        </div>
        <input
          id={`${idBase}-to`}
          value={recipient}
          onChange={(e) => onRecipient(e.target.value)}
          placeholder={recipientPlaceholder}
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          className="mt-2.5 h-14 w-full rounded-2xl border border-[#e0b86a]/35 bg-black/50 px-4 font-mono text-[14px] text-[#f7f1e3] outline-none placeholder:text-[#f7f1e3]/45 focus:border-[#e0b86a]/80"
        />
      </div>
      {children}

      <p className="mt-4 flex gap-2.5 rounded-2xl border border-dashed border-amber-300/40 bg-amber-300/5 px-3.5 py-3 text-[13px] leading-relaxed text-amber-100">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{warning}</span>
      </p>

      <IdentityRow coin={coin} />
      <p className="mt-3 text-center text-xs text-muted">{capLine}</p>
      {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

      <div className="mt-5 grid grid-cols-[1fr_2fr] gap-3">
        <button type="button" onClick={onCancel} className="h-14 rounded-2xl border border-white/10 text-[15px] font-bold">Cancel</button>
        <button type="button" disabled={reviewDisabled} onClick={onReview}
          className={`flex h-14 items-center justify-center rounded-2xl px-4 text-[16px] disabled:opacity-40 ${engravedGoldButton}`}>
          {reviewLabel} →
        </button>
      </div>
    </TemplateShell>
  );
}

export type SendReviewRow = { label: string; value: ReactNode; mono?: boolean };

export function SendReviewTemplate({
  coin, amountLabel, amountUsdLabel, rows, finality, error, onBack, swipe,
}: {
  coin: SendTemplateCoin;
  amountLabel: string;
  amountUsdLabel: string | null;
  rows: SendReviewRow[];
  finality: string;
  error?: string | null;
  onBack: () => void;
  /** Parent's SwipeToConfirm, label carrying amount+symbol+network. */
  swipe: ReactNode;
}) {
  return (
    <TemplateShell coin={coin} title="Review send">
      <div className="mt-5 flex flex-col items-center text-center">
        <CoinMedallion coin={coin} />
        <p className="mt-4 font-serif text-[34px] leading-none font-semibold text-[#f7f1e3] tabular-nums">{amountLabel}</p>
        {amountUsdLabel ? <p className="mt-1.5 text-sm text-muted tabular-nums">≈ {amountUsdLabel}</p> : null}
      </div>

      <dl className="mt-5 overflow-hidden rounded-[22px] border border-[#e0b86a]/35 bg-black/40">
        {rows.map((row) => (
          <div key={row.label} className="flex items-start justify-between gap-4 px-4 py-3 [&+&]:border-t [&+&]:border-white/5">
            <dt className="shrink-0 text-sm text-muted">{row.label}</dt>
            <dd className={`min-w-0 text-right text-sm text-[#f7f1e3] tabular-nums ${row.mono ? "font-mono text-[13px] break-all" : ""}`}>{row.value}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 flex gap-2.5 rounded-2xl border border-dashed border-[#e0b86a]/40 bg-[#e0b86a]/5 px-3.5 py-3 text-[13px] leading-relaxed text-[#f3e3bd]">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-[#e0b86a]" aria-hidden />
        <span>{finality}</span>
      </p>
      {error ? <p role="alert" className="mt-3 rounded-control border border-danger px-3 py-2 text-sm text-danger">{error}</p> : null}

      <div className="mt-5">{swipe}</div>
      <p className="mt-2 text-center text-xs text-muted">Hold and slide to confirm</p>
      <button type="button" onClick={onBack} className="mt-3 h-11 w-full rounded-2xl border border-white/10 text-sm font-bold">Back</button>
    </TemplateShell>
  );
}
