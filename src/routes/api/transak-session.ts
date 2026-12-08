// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { createFileRoute } from "@tanstack/react-router";
import { handleTransakSession, handleTransakStatus } from "@/lib/vela/transak.server";

/** Transak Buy, staging (test mode) only. See transak.server.ts. */
export const Route = createFileRoute("/api/transak-session")({
  server: {
    handlers: {
      GET: async () => handleTransakStatus(),
      POST: async ({ request }) => handleTransakSession(request),
    },
  },
});
