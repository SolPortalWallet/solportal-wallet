import type { ReactNode } from "react";

export function Shell({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="wrap">
      <div className="top">
        <div className="brand">
          <img src="/icons/icon-48.png" alt="" />
          SolPortal
        </div>
        <div className="row" style={{ flex: "none", alignItems: "center" }}>
          <span className="badge" title="This extension only works on Solana devnet">DEVNET</span>
          {right}
        </div>
      </div>
      {children}
    </div>
  );
}
