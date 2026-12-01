import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ChevronLeft, Download, ScanLine, Share2, ShieldAlert, Sparkles, Trash2, Wrench } from "lucide-react";
import { GhostButton, Mark, PrimaryButton, SectionLabel } from "@/components/vela/ui";
import { isSolanaAddress } from "@/lib/vela/address";
import { XRAY_DISCLAIMER, XRAY_FEE_TX_LIMIT, XRAY_SITE_URL, truncateAddress, type XrayReport } from "@/lib/vela/xray";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; report: XrayReport };

const GRADE_COLOR: Record<string, string> = {
  "A+": "#14f195",
  A: "#14f195",
  B: "#e0b86a",
  C: "#e0b86a",
  D: "#ff9a4a",
  F: "#ff6b4a",
};

function fmtSol(value: number): string {
  if (value === 0) return "0 SOL";
  if (value < 0.0001) return `${value.toFixed(6)} SOL`;
  return `${value.toFixed(4)} SOL`;
}

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function walletAge(report: XrayReport): string {
  const { oldestTxAt, oldestIsFirst, scannedTxs } = report.stats;
  if (!oldestTxAt) return "No transactions found";
  const days = Math.max(0, Math.floor((Date.now() - oldestTxAt) / 86_400_000));
  const span = days >= 365 ? `${(days / 365).toFixed(1)} years` : `${days} days`;
  return oldestIsFirst ? `${span} (first tx ${fmtDate(oldestTxAt)})` : `At least ${span} (oldest of last ${scannedTxs} txs)`;
}

export function XrayView({ initialAddress }: { initialAddress?: string }) {
  const [input, setInput] = useState(initialAddress ?? "");
  const [state, setState] = useState<State>({ kind: "idle" });

  const scan = useCallback(async (raw: string) => {
    const address = raw.trim();
    if (!isSolanaAddress(address)) {
      setState({ kind: "error", message: "That isn't a valid Solana address. Paste a public wallet address (32–44 characters)." });
      return;
    }
    setState({ kind: "loading" });
    try {
      const res = await fetch(`/api/xray?address=${encodeURIComponent(address)}`);
      const body = (await res.json().catch(() => null)) as (XrayReport & { error?: string }) | null;
      if (!res.ok || !body || body.error) throw new Error(body?.error ?? "Couldn't scan that wallet. Try again in a moment.");
      setState({ kind: "done", report: body });
      const url = new URL(window.location.href);
      url.searchParams.set("address", address);
      window.history.replaceState(null, "", url.toString());
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Scan failed." });
    }
  }, []);

  useEffect(() => {
    if (initialAddress && isSolanaAddress(initialAddress)) void scan(initialAddress);
  }, [initialAddress, scan]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void scan(input);
  };

  return (
    <div className="app-frame min-h-dvh text-fg">
      <div className="app-atmosphere" aria-hidden="true">
        <div className="app-atmosphere__orb app-atmosphere__orb--gold" />
        <div className="app-atmosphere__orb app-atmosphere__orb--amber" />
        <div className="app-atmosphere__orb app-atmosphere__orb--teal" />
        <div className="app-atmosphere__grain" />
      </div>
      <main className="relative z-10 mx-auto w-full max-w-lg px-4 pb-16">
        <div className="sticky top-0 z-20 grid h-14 grid-cols-[3rem_1fr_3rem] items-center bg-bg/85 backdrop-blur-md">
          <a href="/" aria-label="Back to SolPortal" className="grid size-11 place-items-center rounded-full text-fg/90 active:bg-surface-2">
            <ChevronLeft className="size-6" aria-hidden />
          </a>
          <h1 className="text-center text-[17px] font-semibold tracking-tight">Wallet X-ray</h1>
          <span className="flex justify-end">
            <span className="rounded-full border border-line px-2 py-1 font-mono text-[9px] tracking-widest text-muted uppercase">Beta</span>
          </span>
        </div>

        <section className="mt-4 rounded-card border border-line/70 bg-surface/90 p-5">
          <div className="flex items-center gap-3">
            <Mark className="size-10" />
            <div>
              <p className="text-base font-semibold">X-ray any Solana wallet</p>
              <p className="text-sm text-muted">Read-only. No wallet connect, no signing.</p>
            </div>
          </div>
          <form onSubmit={onSubmit} className="mt-4 space-y-3">
            <label htmlFor="xray-address" className="sr-only">
              Solana address
            </label>
            <input
              id="xray-address"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Paste a public Solana address"
              autoComplete="off"
              spellCheck={false}
              className="h-12 w-full rounded-control border border-line bg-surface-2 px-4 font-mono text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none"
            />
            <PrimaryButton type="submit" disabled={state.kind === "loading" || !input.trim()}>
              <ScanLine className="mr-2 size-5" aria-hidden />
              {state.kind === "loading" ? "Scanning…" : "Run X-ray"}
            </PrimaryButton>
          </form>
          {state.kind === "error" ? <p className="mt-3 text-sm text-danger">{state.message}</p> : null}
          {state.kind === "loading" ? <p className="mt-3 text-sm text-muted">Reading token accounts and the last {XRAY_FEE_TX_LIMIT} transactions…</p> : null}
        </section>

        {state.kind === "done" ? <ReportCard report={state.report} /> : null}

        <p className="mt-6 text-center text-xs text-muted">{XRAY_DISCLAIMER}</p>
      </main>
    </div>
  );
}

function ReportCard({ report }: { report: XrayReport }) {
  const { score, stats } = report;
  const color = GRADE_COLOR[score.grade] ?? "#e0b86a";
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (shareUrl) URL.revokeObjectURL(shareUrl);
  }, [shareUrl]);

  const makeCard = async () => {
    setBusy(true);
    try {
      const blob = await renderShareCard(report);
      setShareUrl(URL.createObjectURL(blob));
      const file = new File([blob], `solportal-xray-${truncateAddress(report.address).replace("…", "-")}.png`, { type: "image/png" });
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (nav.canShare?.({ files: [file] })) {
        await nav.share({ files: [file], title: "My Wallet X-ray", text: `My wallet got ${score.grade} — ${score.title}. X-ray yours: https://${XRAY_SITE_URL}` }).catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  };

  const fixHref = report.empty.length || report.spam.length ? "/#incinerator" : "/";

  return (
    <section className="mt-4 space-y-4" aria-label="X-ray report card">
      <div className="rounded-card border border-line/70 bg-surface/90 p-5">
        <div className="flex items-center gap-4">
          <div className="grid size-20 shrink-0 place-items-center rounded-2xl border-2 text-4xl font-bold" style={{ borderColor: color, color }}>
            {score.grade}
          </div>
          <div className="min-w-0">
            <p className="text-xl font-semibold tracking-tight">{score.title}</p>
            <p className="text-sm text-muted tabular-nums">Score {score.score} / 100</p>
            <p className="mt-1 truncate font-mono text-xs text-muted" title={report.address}>
              {report.address}
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-card border border-line/70 bg-surface/90 p-5">
        <SectionLabel>Checks</SectionLabel>
        <ul className="mt-3 space-y-4">
          <Check
            icon={<ShieldAlert className="size-5" aria-hidden />}
            title="Token delegates"
            bad={report.delegates.length > 0}
            summary={report.delegates.length ? `${report.delegates.length} active delegate${report.delegates.length === 1 ? "" : "s"} (−${score.deductions.delegates})` : "None found"}
            detail="A delegate can move the approved amount of that token without asking again."
          >
            {report.delegates.slice(0, 6).map((row) => (
              <li key={row.account} className="font-mono text-xs text-muted">
                {row.symbol ?? truncateAddress(row.mint)} → {truncateAddress(row.delegate)} · {row.delegatedAmount.toLocaleString()} {row.program === "token-2022" ? "· Token-2022" : ""}
              </li>
            ))}
          </Check>
          <Check
            icon={<Sparkles className="size-5" aria-hidden />}
            title="Likely spam tokens"
            bad={report.spam.length > 0}
            summary={report.spam.length ? `${report.spam.length} likely spam (−${score.deductions.spam})` : "None found"}
            detail="Unknown tokens with no metadata or price, or names pushing links, claims or airdrops. Don't visit their links."
          >
            {report.spam.slice(0, 6).map((row) => (
              <li key={row.account} className="truncate text-xs text-muted">
                {row.name ?? row.symbol ?? truncateAddress(row.mint)} · {row.reason}
              </li>
            ))}
          </Check>
          <Check
            icon={<Trash2 className="size-5" aria-hidden />}
            title="Empty token accounts"
            bad={report.empty.length > 0}
            summary={report.empty.length ? `${report.empty.length} empty · ~${fmtSol(report.emptyRentSol)} rent reclaimable (−${score.deductions.empty})` : "None found"}
            detail="Closing an empty account returns its rent deposit."
          />
        </ul>
      </div>

      <div className="rounded-card border border-line/70 bg-surface/90 p-5">
        <SectionLabel>Stats</SectionLabel>
        <dl className="mt-3 grid grid-cols-1 gap-3 text-sm">
          <Stat label={`Fees paid · last ${stats.feeTxs} transactions`} value={`${fmtSol(stats.feesSol)} (${stats.paidTxs} paid by this wallet)`} />
          <Stat label="Wallet age" value={walletAge(report)} />
          <Stat label="Most-traded token" value={stats.mostTraded ? `${stats.mostTraded.symbol ?? truncateAddress(stats.mostTraded.mint)} (${stats.mostTraded.count} txs)` : "—"} />
          <Stat label={`Busiest day · last ${stats.scannedTxs} txs (UTC)`} value={stats.busiestDay ? `${stats.busiestDay.date} · ${stats.busiestDay.count} txs` : "—"} />
          <Stat label="Token accounts" value={String(report.tokenAccounts)} />
        </dl>
      </div>

      <div className="grid grid-cols-1 gap-3">
        <GhostButton type="button" onClick={() => void makeCard()} disabled={busy}>
          <Share2 className="mr-2 size-5" aria-hidden />
          {busy ? "Drawing…" : "Share"}
        </GhostButton>
        <a href={fixHref} className="flex h-12 w-full items-center justify-center rounded-control bg-accent px-4 text-base font-semibold text-on-accent">
          <Wrench className="mr-2 size-5" aria-hidden />
          Fix it in SolPortal
        </a>
      </div>

      {shareUrl ? (
        <div className="rounded-card border border-line/70 bg-surface/90 p-3">
          <img src={shareUrl} alt={`Share card: grade ${score.grade}, ${score.title}`} className="w-full rounded-control" />
          <a
            href={shareUrl}
            download={`solportal-xray-${truncateAddress(report.address).replace("…", "-")}.png`}
            className="mt-3 flex h-11 items-center justify-center rounded-control border border-line text-sm font-medium"
          >
            <Download className="mr-2 size-4" aria-hidden />
            Download PNG
          </a>
        </div>
      ) : null}
    </section>
  );
}

function Check({ icon, title, bad, summary, detail, children }: { icon: ReactNode; title: string; bad: boolean; summary: string; detail: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-full border ${bad ? "border-danger/60 text-danger" : "border-[#14f195]/50 text-[#14f195]"}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className={`text-sm ${bad ? "text-fg" : "text-muted"}`}>{summary}</p>
        {bad ? <p className="mt-1 text-xs text-muted">{detail}</p> : null}
        {children ? <ul className="mt-2 space-y-1">{children}</ul> : null}
      </div>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-line/40 pb-2 last:border-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 font-medium tabular-nums">{value}</dd>
    </div>
  );
}

// ---------- share card (canvas, 1200×630) ----------

async function renderShareCard(report: XrayReport): Promise<Blob> {
  if (document.fonts?.ready) await document.fonts.ready.catch(() => undefined);
  const W = 1200;
  const H = 630;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  const sans = '"Outfit", ui-sans-serif, system-ui, sans-serif';
  const mono = '"IBM Plex Mono", ui-monospace, monospace';
  const gold = "#e0b86a";
  const color = GRADE_COLOR[report.score.grade] ?? gold;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#1d1a16");
  bg.addColorStop(1, "#050506");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(980, 120, 10, 980, 120, 520);
  glow.addColorStop(0, "rgba(224,184,106,0.22)");
  glow.addColorStop(1, "rgba(224,184,106,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(224,184,106,0.35)";
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  ctx.fillStyle = gold;
  ctx.font = `500 22px ${mono}`;
  ctx.fillText("WALLET X-RAY · BETA", 72, 96);
  ctx.fillStyle = "#b6ae9f";
  ctx.font = `500 26px ${mono}`;
  ctx.fillText(truncateAddress(report.address), 72, 140);

  // Grade tile
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  roundRect(ctx, 72, 180, 230, 230, 32);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `700 ${report.score.grade.length > 1 ? 120 : 140}px ${sans}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(report.score.grade, 187, 300);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = "#f4efe6";
  ctx.font = `600 54px ${sans}`;
  ctx.fillText(fitText(ctx, report.score.title, 780), 340, 240);
  ctx.fillStyle = "#b6ae9f";
  ctx.font = `400 28px ${sans}`;
  ctx.fillText(`Score ${report.score.score} / 100`, 340, 286);

  const lines = [
    `${report.delegates.length ? "⚠" : "✓"}  Token delegates: ${report.delegates.length || "none"}`,
    `${report.spam.length ? "⚠" : "✓"}  Likely spam tokens: ${report.spam.length || "none"}`,
    `${report.empty.length ? "⚠" : "✓"}  Empty accounts: ${report.empty.length || "none"}${report.empty.length ? ` (~${fmtSol(report.emptyRentSol)})` : ""}`,
    `⛽  Fees, last ${report.stats.feeTxs} txs: ${fmtSol(report.stats.feesSol)}`,
  ];
  ctx.font = `400 28px ${sans}`;
  lines.forEach((line, i) => {
    ctx.fillStyle = line.startsWith("⚠") ? "#ff9a4a" : "#f4efe6";
    ctx.fillText(fitText(ctx, line, 780), 340, 344 + i * 42);
  });

  ctx.fillStyle = "rgba(224,184,106,0.35)";
  ctx.fillRect(72, 520, W - 144, 2);
  ctx.fillStyle = gold;
  ctx.font = `600 30px ${sans}`;
  ctx.fillText("X-rayed by SolPortal", 72, 572);
  ctx.fillStyle = "#b6ae9f";
  ctx.font = `500 24px ${mono}`;
  ctx.textAlign = "right";
  ctx.fillText(XRAY_SITE_URL, W - 72, 572);
  ctx.textAlign = "left";
  ctx.font = `400 16px ${sans}`;
  ctx.fillText(XRAY_DISCLAIMER, 72, 600);

  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png failed"))), "image/png"));
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1);
  return `${out}…`;
}
