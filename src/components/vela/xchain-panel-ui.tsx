// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Small pieces both cross-chain directions draw the same way (detail rows, expiry clock). */
import { useEffect, useState, type ReactNode } from "react";
import { XCHAIN_GOLD } from "@/components/vela/xchain-panel-format";


function mmss(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** Live mm:ss until the deposit address expires. */
export function XchainCountdown({ iso }: { iso: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const left = new Date(iso).getTime() - now;
  if (!Number.isFinite(left)) return <>—</>;
  return <span className={left < 5 * 60_000 ? "text-danger" : ""}>{left > 0 ? mmss(left) : "Expired"}</span>;
}


export function XchainRow({ k, v, strong, gold, mono, tone }: { k: string; v: ReactNode; strong?: boolean; gold?: boolean; mono?: boolean; tone?: "ok" | "bad" }) {
  const cls = [strong ? "font-semibold" : "", mono ? "font-mono text-xs" : "", "tabular-nums", tone === "ok" ? "text-emerald-300" : tone === "bad" ? "text-danger" : ""].join(" ");
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted">{k}</dt>
      <dd className={cls} style={gold ? { color: XCHAIN_GOLD } : undefined}>
        {v}
      </dd>
    </div>
  );
}
