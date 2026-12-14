import { MIGRATIONS, splitStatements } from "./schema.mjs";

const ready = new WeakMap();
const inflight = new WeakMap();

export function now() {
  return Math.floor(Date.now() / 1000);
}

/**
 * Apply pending migrations once per isolate and database binding.
 *
 * Only two things are remembered, and neither is a settled promise:  the
 * settled schema version (a plain number) and, while a migration is
 * running, its in-flight promise.  The in-flight promise is shared only
 * by requests that are alive at the same time — every caller awaits it,
 * so it always settles inside the lifecycle of the request that created
 * it — and it is deleted the moment it settles.  A promise that outlives
 * its request can never settle in a later one (the Workers
 * handle_cross_request_promise_resolution posture behind Sentry
 * FLEETLINK-6), so nothing promise-shaped may cross a request boundary:
 * a later request either reads the settled version or starts a migration
 * of its own.  A failed attempt records nothing, so the next request
 * retries it.
 */
export function ensureSchema(db) {
  if (!db) return Promise.reject(new Error("D1 binding DB is missing."));
  const settled = ready.get(db);
  if (settled !== undefined) return Promise.resolve(settled);
  let pending = inflight.get(db);
  if (!pending) {
    pending = migrate(db).then(
      (version) => {
        inflight.delete(db);
        ready.set(db, version);
        return version;
      },
      (err) => {
        inflight.delete(db);
        throw err;
      }
    );
    inflight.set(db, pending);
  }
  return pending;
}
async function currentVersion(db) {
  const row = await db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations").first();
  return Number(row?.v ?? 0);
}

export async function migrate(db) {
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)"
  ).run();
  let version = await currentVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    const statements = splitStatements(migration.sql).map((sql) => db.prepare(sql));
    statements.push(
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .bind(migration.version, migration.name, now())
    );
    try {
      await db.batch(statements);
    } catch (err) {
      // Another isolate may have applied the same migration first.
      if (await currentVersion(db) >= migration.version) continue;
      throw err;
    }
    version = migration.version;
  }
  return version;
}

export async function first(db, sql, ...args) {
  return (await db.prepare(sql).bind(...args).first()) ?? null;
}

export async function all(db, sql, ...args) {
  const res = await db.prepare(sql).bind(...args).all();
  return res?.results ?? [];
}

export async function run(db, sql, ...args) {
  const res = await db.prepare(sql).bind(...args).run();
  return Number(res?.meta?.changes ?? 0);
}

export async function getMeta(db, key) {
  const row = await first(db, "SELECT value FROM meta WHERE key = ?", key);
  return row ? row.value : null;
}

export async function setMeta(db, key, value) {
  await run(db, "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, String(value));
}
