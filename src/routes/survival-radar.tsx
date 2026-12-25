// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
/** Survival Radar was removed and replaced by Solomon Pass (Joe, 2026-12-25).
 *  Old shared links redirect instead of dead-ending. */
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/survival-radar")({
  beforeLoad: () => {
    throw redirect({ to: "/solomon-pass", replace: true });
  },
});
