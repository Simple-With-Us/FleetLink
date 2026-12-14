import assert from "node:assert/strict";
import test from "node:test";
import { ensureSchema } from "../worker/lib/db.mjs";
import { memoryD1 } from "./helpers/d1.mjs";

// Regression for Sentry FLEETLINK-6 ("This promise was created by a request
// that has since ended"):  ensureSchema used to cache the migration promise
// itself in a module-level WeakMap, so every later request awaited a promise
// created by an earlier, already-ended request.  It must cache only the
// settled schema version and hand each caller a promise of its own.
test("ensureSchema caches the settled version, never the migration promise", async () => {
  const db = await memoryD1();
  const version = await ensureSchema(db);
  assert.equal(typeof version, "number");
  assert.ok(version > 0);
  const calls = db.calls;
  const a = ensureSchema(db);
  const b = ensureSchema(db);
  assert.notStrictEqual(a, b);
  assert.equal(await a, version);
  assert.equal(await b, version);
  assert.equal(db.calls, calls);
});

test("ensureSchema rejects a missing binding", async () => {
  await assert.rejects(ensureSchema(null), /D1 binding DB is missing/);
});
