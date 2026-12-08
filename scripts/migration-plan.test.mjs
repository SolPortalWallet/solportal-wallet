// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isMigrationFile, migrationName, pendingMigrations } from "./migration-plan.mjs";

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/nested/0001_a.sql"), "0001_a.sql");
  assert.equal(migrationName("0001_a.sql"), "0001_a.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  // Basename keying: a database that already has the file must not run it twice.
  assert.deepEqual(pendingMigrations(["/migrations/0001_a.sql"], ["0001_a.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped (readdir also yields subdirectories)", () => {
  assert.equal(isMigrationFile("nested"), false);
  assert.deepEqual(pendingMigrations(["nested", "README.md"], []), []);
});
