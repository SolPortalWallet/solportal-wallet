// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(n:string)=>readFileSync(new URL(n,import.meta.url),"utf8");
describe("X-ray ledger skin",()=>{
 it("is bronze and still, with status words and handlers intact",()=>{
  const x=read("./xray-view.tsx"), css=read("../../styles.css"), stat=read("./xray-stat-sheet.tsx");
  assert.match(x,/xray-plaque/); assert.match(x,/xray-medallion/); assert.match(stat,/xray-ledger-tile/);
  assert.match(x,/"Clear"/); assert.match(x,/onOpen=\{setStatOpen\}/); assert.match(stat,/aria-haspopup="dialog"/);
  const skin=css.slice(css.indexOf(".xray-plaque"),css.indexOf(".xray-gold-text"));
  assert.doesNotMatch(skin,/animation|url\(|@font-face/);
  assert.match(x,/severity === "ok" \? "#8fbf7f" : SEVERITY_COLOR/);
 });
});
