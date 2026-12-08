// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import type { ReactNode } from "react";

/**
 * App-wide client provider mounted once near the root (in `src/routes/__root.tsx`):
 *
 *   <AuthProvider><Outlet /></AuthProvider>
 *
 * The wallet has no sign-in (the Better Auth scaffold was removed for audit
 * finding M7), so this is a passthrough. It's kept as the single, stable mount
 * point for any future client-side providers (e.g. a toast or theme provider)
 * without churning the root shell.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
