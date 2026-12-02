import assert from "node:assert/strict";
import test from "node:test";
import { ensureSchema } from "../worker/lib/db.mjs";
import { MIGRATIONS } from "../worker/lib/schema.mjs";
import { makeEnv } from "./helpers/harness.mjs";

test("migration 13 retires the legacy tag and changes nothing else about a share", async () => {
  const env = await makeEnv();
  await ensureSchema(env.DB);
  const ts = 1000;
  for (const [id, slug, source] of [["a", "old-one", "legacy"], ["b", "api-one", "api"]]) {
    await env.DB.prepare(
      "INSERT INTO shares (id, slug, owner_id, kind, source, file_count, total_bytes, renewals, created_at, updated_at) VALUES (?, ?, \"usr_operator\", \"files\", ?, 1, 7, 0, ?, ?)"
    ).bind(id, slug, source, ts, ts).run();
  }
  const step = MIGRATIONS.find((m) => m.version === 13);
  assert.ok(step, "migration 13 exists");
  await env.DB.exec(step.sql);
  const rows = (await env.DB.prepare("SELECT slug, source, owner_id, total_bytes FROM shares WHERE id IN (\"a\", \"b\") ORDER BY id").all()).results;
  assert.deepEqual(rows.map((r) => r.source), ["web", "api"]);
  assert.deepEqual(rows.map((r) => r.owner_id), ["usr_operator", "usr_operator"]);
  assert.deepEqual(rows.map((r) => r.total_bytes), [7, 7]);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE source = \"legacy\"").first()).n, 0);
});
