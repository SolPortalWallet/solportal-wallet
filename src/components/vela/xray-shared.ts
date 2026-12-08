// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Wallet X-ray: display helpers shared by the page and the share card. */
import type { XrayReport } from "@/lib/vela/xray";

export type Severity = "ok" | "info" | "warn" | "danger";

export const SEVERITY_COLOR: Record<Severity, string> = {
  ok: "#14f195",
  info: "#e0b86a",
  warn: "#ff9a4a",
  danger: "#ff6b4a",
};

export const GRADE_COLOR: Record<string, string> = {
  "A+": "#14f195",
  A: "#14f195",
  B: "#e0b86a",
  C: "#f0a34e",
  D: "#ff8a4a",
  F: "#ff6b4a",
};

export function fmtSol(value: number): string {
  if (value === 0) return "0 SOL";
  if (value < 0.0001) return `${value.toFixed(6)} SOL`;
  return `${value.toFixed(4)} SOL`;
}

export type CheckSummary = { key: "delegates" | "spam" | "empty"; label: string; count: number; severity: Severity; short: string };

export function checkSummaries(report: XrayReport): CheckSummary[] {
  return checkSummariesFromCounts({
    delegates: report.delegates.length,
    spam: report.spam.length,
    empty: report.empty.length,
    emptyRentSol: report.emptyRentSol,
  });
}

/** Same three checks from bare counts (the signed share-link summary has no row details). */
export function checkSummariesFromCounts(c: { delegates: number; spam: number; empty: number; emptyRentSol: number }): CheckSummary[] {
  const { delegates: d, spam: s, empty: e } = c;
  return [
    { key: "delegates", label: "Token delegates", count: d, severity: d ? "danger" : "ok", short: d ? `${d} active` : "None" },
    { key: "spam", label: "Likely spam tokens", count: s, severity: s ? "warn" : "ok", short: s ? `${s} found` : "None" },
    { key: "empty", label: "Empty token accounts", count: e, severity: e ? "info" : "ok", short: e ? `${e} · ~${fmtSol(c.emptyRentSol)}` : "None" },
  ];
}
