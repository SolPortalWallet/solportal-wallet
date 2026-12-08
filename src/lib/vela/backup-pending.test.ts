// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKUP_PENDING_KEY, takeLaunchReminder, clearBackupPending, isBackupPending, markBackupPending, parseBackupPending } from "@/lib/vela/backup-pending";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

test("backup pending: parse ignores junk", () => {
  assert.deepEqual(parseBackupPending(null), []);
  assert.deepEqual(parseBackupPending("nope"), []);
  assert.deepEqual(parseBackupPending('{"a":1}'), []);
  assert.deepEqual(parseBackupPending('["A","A",3,""]'), ["A"]);
});

test("backup pending: mark, check, clear per address", () => {
  const s = memStore();
  assert.equal(isBackupPending("A", s), false);
  markBackupPending("A", s);
  markBackupPending("A", s);
  markBackupPending("B", s);
  assert.deepEqual(parseBackupPending(s.getItem(BACKUP_PENDING_KEY)), ["A", "B"]);
  assert.equal(isBackupPending("A", s), true);
  clearBackupPending("A", s);
  assert.equal(isBackupPending("A", s), false);
  assert.equal(isBackupPending("B", s), true);
  assert.equal(isBackupPending(null, s), false);
});

test("backup pending: skipping uses up this launch's reminder", () => {
  // Marking (Skip during setup) uses up this launch's reminder.
  markBackupPending("C", memStore());
  assert.equal(takeLaunchReminder(), false);
});
