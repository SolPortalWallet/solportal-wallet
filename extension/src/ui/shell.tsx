// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { ReactNode } from "react";
import { NETWORKS, type Network } from "../shared/networks.ts";

export function Shell({ children, right, network }: { children: ReactNode; right?: ReactNode; network?: Network }) {
  return (
    <div className="wrap">
      <div className="top">
        <div className="brand">
          <img src="/icons/icon-48.png" alt="" />
          SolPortal
        </div>
        <div className="row" style={{ flex: "none", alignItems: "center" }}>
          {network && (
            <span
              className={`badge ${network}`}
              data-testid="network-badge"
              title={network === "mainnet" ? "Solana Mainnet: real funds (beta)" : "Solana Devnet: test network, no real funds"}
            >
              {NETWORKS[network].badge}
            </span>
          )}
          {right}
        </div>
      </div>
      {children}
    </div>
  );
}
