// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { SOL_HOME_LOGO, TON_NATIVE_LOGO, TON_USDT_LOGO, TON_VOLYA_LOGO } from "./market.ts";
describe("local coin marks",()=>{it("every pinned local picture exists and is not empty",()=>{for(const p of [SOL_HOME_LOGO,TON_NATIVE_LOGO,TON_USDT_LOGO,TON_VOLYA_LOGO]){assert.ok(p.startsWith("/"));assert.ok(statSync(new URL(`../../../public${p}`,import.meta.url)).size>0,p)}})});
