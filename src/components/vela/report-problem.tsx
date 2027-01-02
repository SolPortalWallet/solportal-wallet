// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useState, type ReactNode } from "react";
import { Bug, Check, Copy } from "lucide-react";
import { formatProblemReport } from "@/lib/vela/report-problem";
import { SettingsRow } from "@/components/vela/more-ui";
import { Overlay } from "@/components/vela/ui";

/**
 * More → Report a problem. One tap builds the allowlisted report (report-problem.ts), tries
 * the clipboard, and always shows the exact text so the user reviews it before sharing.
 * Nothing is sent or stored; if the clipboard is refused the text stays selectable.
 */
export function ReportProblemRow({
  version,
  telegram,
  renderTrigger,
}: {
  version: string;
  telegram: boolean;
  /** Web More drawer tile instead of the list row; same open/report flow. */
  renderTrigger?: (open: () => void) => ReactNode;
}) {
  const [report, setReport] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function open() {
    const text = formatProblemReport({
      version,
      build: __SP_BUILD_ID__,
      surface: telegram ? "telegram" : "web",
      userAgent: navigator.userAgent,
      pathname: window.location.pathname,
      online: navigator.onLine,
    });
    setReport(text);
    setCopied(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* selectable fallback below */
    }
  }

  return (
    <>
      {renderTrigger ? (
        renderTrigger(() => void open())
      ) : (
        <SettingsRow icon={Bug} tone="gold" title="Report a problem" subtitle="Copy a safe report to share. Nothing is sent" onClick={() => void open()} />
      )}
      {report ? (
        <Overlay label="Report a problem" onClose={() => setReport(null)}>
          <h2 className="text-xl font-semibold tracking-tight">Report a problem</h2>
          <p className="mt-2 text-sm leading-relaxed text-pretty text-muted">
            Nothing is sent. Review before sharing. Never add your recovery phrase. Only uncaught app errors from this page load are included; errors a screen already showed you are not.
          </p>
          <textarea
            readOnly
            value={report}
            rows={9}
            aria-label="Safe problem report"
            onFocus={(event) => event.currentTarget.select()}
            className="mt-4 w-full resize-none rounded-card border border-[#e0b86a]/40 bg-[#171410] p-3 font-mono text-xs leading-relaxed text-[#f4ead2] shadow-[inset_0_1px_0_rgb(224_184_106/0.18)] focus-visible:outline-2 focus-visible:outline-[#e0b86a]"
          />
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(report).then(() => setCopied(true)).catch(() => setCopied(false))}
            className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-control border border-[#e0b86a]/70 text-base font-bold text-[#160f04] shadow-[inset_0_1px_0_rgb(255_255_255/0.45)] active:scale-[0.99]"
            style={{ background: "linear-gradient(180deg, #f0d18a, #e0b86a 55%, #c9973f)" }}
          >
            {copied ? <Check className="size-5" aria-hidden /> : <Copy className="size-5" aria-hidden />}
            {copied ? "Copied" : "Copy report"}
          </button>
          {copied ? null : <p className="mt-2 text-center text-xs text-muted">If copying is blocked, tap the text and copy it yourself.</p>}
        </Overlay>
      ) : null}
    </>
  );
}
