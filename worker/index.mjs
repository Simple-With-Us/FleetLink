/**
 * fleetlink-api: the FleetLink Cloudflare Worker.
 *
 * D1 (binding DB) holds people, credentials, teams, and share metadata; R2
 * (binding FLEET_SHARES) holds file bytes.  See docs/multi-user.md for the
 * model and README.md for the API.
 */
import { appleAppSiteAssociation } from "./lib/aasa.mjs";
import { accountRoutes } from "./lib/api/account.mjs";
import { adminRoutes } from "./lib/api/admin.mjs";
import { analyticsRoutes } from "./lib/api/analytics.mjs";
import { botRoutes } from "./lib/api/bots.mjs";
import { rawWrite, shareRoutes } from "./lib/api/shares.mjs";
import { ensureSchema } from "./lib/db.mjs";
import { errorResponse, HttpError, json, redirect, text, wantsJson } from "./lib/http.mjs";
import { isSystemKey } from "./lib/legacy.mjs";
import { handleMcp, handleOAuthProtectedResource } from "./lib/mcp.mjs";
import { serveAsset } from "./lib/pages/assets.mjs";
import { pageRoutes } from "./lib/pages/index.mjs";
import { Router, requestContext } from "./lib/router.mjs";
import { handleUnlock, notFoundPage, serveShare } from "./lib/serve.mjs";
import {
  beginWorkerTrace, captureWorkerException, finishWorkerTrace, recordWorkerSpan, workerRelease
} from "./lib/sentry-scrub.mjs";
import { cachedSettings, loadSettings } from "./lib/settings.mjs";
import { shortcutResponse } from "./lib/shortcut.mjs";
import { getObject } from "./lib/storage.mjs";
import { sweep } from "./lib/sweep.mjs";
import { assertValveOpen, rateLimit, recordUsage } from "./lib/valve.mjs";

const router = new Router();
accountRoutes(router);
shareRoutes(router);
analyticsRoutes(router);
adminRoutes(router);
botRoutes(router);
pageRoutes(router);
router.on("GET", "/api/auth/token", () => json({ error: "gone" }, 410));
router.on("POST", "/api/auth", () => json({ error: "Operator secret sign-in was removed.  Sign in with a passkey, or use your own API token." }, 410));
router.on("GET", "/api/shortcut/download", () => shortcutResponse());

const SUBDOMAIN_EXCEPTIONS = new Set(["www", "api", "admin", "portal"]);

// A healthy answer is reused for a few seconds per isolate, and concurrent
// checks share one probe, so a health-check loop costs no storage listing
// per hit.  Only success is cached:  a failure is always re-probed, and the
// schema can never report stale past the short window.
const HEALTH_CACHE_MS = 5_000;
const healthCache = new WeakMap();

async function probeHealth(env) {
  let storage = false;
  let db = false;
  let schema = null;
  try {
    await env.FLEET_SHARES.list({ limit: 1 });
    storage = true;
  } catch {
    storage = false;
  }
  try {
    schema = await ensureSchema(env.DB);
    db = true;
  } catch {
    db = false;
  }
  const headers = {};
  const release = workerRelease(env);
  if (release) headers["x-fleet-release"] = release;
  const ok = storage && db;
  return { ok, status: ok ? 200 : 503, headers, body: { ok, storage: storage ? "ok" : "error", db: db ? "ok" : "error", schema } };
}

async function health(env) {
  let key = null;
  try { key = env.DB; } catch { key = null; }
  if (!key) {
    const result = await probeHealth(env);
    return json(result.body, result.status, result.headers);
  }
  const hit = healthCache.get(key);
  if (hit?.body && Date.now() - hit.at < HEALTH_CACHE_MS) return json(hit.body, 200, hit.headers);
  if (!hit?.pending) {
    const pending = probeHealth(env).then((result) => {
      if (result.ok) healthCache.set(key, { at: Date.now(), body: result.body, headers: result.headers });
      else healthCache.delete(key);
      return result;
    });
    healthCache.set(key, { ...(hit || {}), pending });
  }
  const result = await healthCache.get(key).pending;
  return json(result.body, result.status, result.headers);
}

function shareHostMatch(hostname, hosts) {
  const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (hosts.includes(host)) return { apex: host, subdomain: null };
  for (const apex of hosts) {
    if (host.endsWith(`.${apex}`)) {
      const sub = host.slice(0, -(apex.length + 1)).split(".")[0];
      return { apex, subdomain: SUBDOMAIN_EXCEPTIONS.has(sub) ? null : sub };
    }
  }
  return { apex: null, subdomain: null };
}

async function systemAsset(request, env, key) {
  const lower = key.toLowerCase();
  if (lower === "robots.txt") {
    const stored = await getObject(env, "robots.txt").catch(() => null);
    return stored ? new Response(stored.body, { headers: { "Content-Type": "text/plain; charset=utf-8" } }) : text("User-agent: *\nDisallow: /api/\nDisallow: /dashboard\nDisallow: /admin\n");
  }
  if (lower === "share-to-fleetlink.shortcut") return shortcutResponse();
  let object = await getObject(env, key, request).catch(() => null);
  if (!object && /^(preview|og-image)\.(png|jpg)$/.test(lower)) object = await getObject(env, "instructions/preview.png").catch(() => null);
  if (!object) return null;
  const headers = new Headers({ "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" });
  object.writeHttpMetadata?.(headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", lower.endsWith(".ico") ? "image/x-icon" : "image/png");
  headers.set("ETag", object.httpEtag);
  return new Response(object.body ?? null, { status: object.body ? 200 : 304, headers });
}

function aasaResponse(env) {
  const body = appleAppSiteAssociation(env) || {
    applinks: { apps: [], details: [{ appIDs: ["CC8UTF7ATG.online.fleetlink.ios"], components: [{ "/": "/*", comment: "All artifact shares" }] }] },
    webcredentials: { apps: ["CC8UTF7ATG.online.fleetlink.ios"] },
    appclips: { apps: ["CC8UTF7ATG.online.fleetlink.ios.Clip"] }
  };
  return new Response(JSON.stringify(body, null, 2), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

const MEDIA_TYPES = { mp4: "video/mp4", webm: "video/webm", jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };

/**
 * Site media too large to bundle (the logo animations) lives in R2 under
 * site/media/, uploaded by scripts/deploy.sh from assets/web/media/.  Range
 * requests are honored, which Safari needs to play MP4.
 */
async function siteMedia(request, env, name) {
  const ext = name.split(".").pop().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(name) || !MEDIA_TYPES[ext]) return null;
  const object = await getObject(env, `site/media/${name}`, request).catch(() => null);
  if (!object) return null;
  const headers = new Headers({
    "Content-Type": MEDIA_TYPES[ext],
    "Cache-Control": "public, max-age=86400",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    ETag: object.httpEtag
  });
  if (!object.body) return new Response(null, { status: 304, headers });
  if (object.range && request.headers.has("range")) {
    const offset = object.range.offset ?? (object.range.suffix != null ? object.size - object.range.suffix : 0);
    const length = object.range.length ?? object.size - offset;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

/** Errors on raw share writes are plain text for curl, JSON for API clients. */
function rawError(request, err) {
  if (wantsJson(request)) return errorResponse(err);
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : "Something went wrong.  Try again.";
  return text(`${request.method === "DELETE" ? "Delete" : "Upload"} rejected: ${message}\n`, status);
}

/** Per-client request limits on the metered endpoints.  Returns a 429 response, or null. */
function floodCheck(request, path, subdomain, settings) {
  const method = request.method;
  let kind = null;
  let limit = 0;
  if (!subdomain && path.startsWith("/api/auth")) {
    kind = "auth";
    limit = settings.rate_auth_per_ip_minute;
  } else if (!subdomain && path.startsWith("/api/")) {
    return null;
  } else if (method === "POST") {
    // The password unlock form posts to /<slug>, or to / on <slug>.<host>.
    // Guesses draw on the auth allowance, counted per client and share so
    // one locked share under attack does not spend another share's budget.
    const segments = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    if ((subdomain ? segments.length === 0 : segments.length === 1) && segments[0] !== "logout") {
      kind = `unlock:${(subdomain || segments[0] || "").toLowerCase()}`;
      limit = settings.rate_auth_per_ip_minute;
    }
    if (!kind) return null;
  } else if (method === "GET" || method === "HEAD") {
    kind = "download";
    limit = settings.rate_download_per_ip_minute;
  } else if (method === "PUT") {
    kind = "upload";
    limit = settings.rate_upload_per_ip_minute;
  }
  if (!kind) return null;
  const wait = rateLimit(request, kind, limit);
  if (!wait) return null;
  return json({ error: "Too many requests.  Slow down and try again shortly.", retry_after_seconds: wait }, 429, { "Retry-After": String(wait) });
}

export async function handleRequest(request, env, exec, deps = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/health" || path === "/health/") {
    // Explicit opt-in leaves existing deep storage/schema probes unchanged.
    if (url.searchParams.get("check") === "live") return json({ ok: true });
    return health(env);
  }
  if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/") return handleOAuthProtectedResource(request);
  if (path === "/.well-known/apple-app-site-association" || path === "/apple-app-site-association") return aasaResponse(env);
  if (path.startsWith("/assets/media/")) return (await siteMedia(request, env, path.slice("/assets/media/".length))) || text("Not found.\n", 404);
  if (path.startsWith("/assets/")) return serveAsset(path.slice("/assets/".length), url) || text("Not found.\n", 404);
  if (path === "/favicon.ico" || path === "/apple-touch-icon.png" || path === "/apple-touch-icon-precomposed.png") {
    return serveAsset(path === "/favicon.ico" ? "favicon.ico" : "apple-touch-icon.png", url);
  }
  if (request.headers.get("x-fleet-auth")) {
    return json({ error: "The X-Fleet-Auth header is retired.  Send an API token as Authorization: Bearer fla_…." }, 401);
  }

  // No router or share handler accepts these methods.
  if (!["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"].includes(request.method))
    return json({ error: "Method not allowed." }, 405);
  const cached = cachedSettings(env);
  let rateChecked = false;
  if (cached) {
    const { subdomain } = shareHostMatch(url.hostname, cached.share_hosts);
    if (!subdomain && path.startsWith("/api/")) {
      const match = router.match(request.method, path);
      if (!match) return json({ error: "Not found." }, 404);
      if (match.methodNotAllowed) return json({ error: "Method not allowed." }, 405);
    }
    const mcp = path === "/mcp" || path === "/mcp/";
    if (mcp) {
      const wait = rateLimit(request, "mcp", cached.rate_mcp_per_ip_minute);
      if (wait) return json({ error: "Too many requests.  Slow down and try again shortly.", retry_after_seconds: wait }, 429, { "Retry-After": String(wait) });
    } else {
      const limited = floodCheck(request, path, subdomain, cached);
      if (limited) return limited;
    }
    rateChecked = true;
  }
  await ensureSchema(env.DB);
  recordUsage(env, exec, { requests: 1 });
  const settings = await loadSettings(env);
  const shareOrigin = `https://${settings.default_share_host}`;
  const { subdomain } = shareHostMatch(url.hostname, settings.share_hosts);

  if (path === "/mcp" || path === "/mcp/") {
    recordWorkerSpan(request, "mcp", path);
    const wait = rateChecked ? 0 : rateLimit(request, "mcp", settings.rate_mcp_per_ip_minute);
    if (wait) return json({ error: "Too many requests.  Slow down and try again shortly.", retry_after_seconds: wait }, 429, { "Retry-After": String(wait) });
    return handleMcp(request, env, shareOrigin, exec);
  }

  const ctx = requestContext(request, env, exec, deps);
  const limited = rateChecked ? null : floodCheck(request, path, subdomain, settings);
  if (limited) return limited;
  if (!subdomain) {
    const match = router.match(request.method, path);
    if (match?.handler) {
      ctx.params = match.params;
      if (path.startsWith("/api/auth")) recordWorkerSpan(request, "auth", path);
      try {
        return await match.handler(ctx);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        return errorResponse(err);
      }
    }
    if (match?.methodNotAllowed) return json({ error: "Method not allowed." }, 405);
    if (path.startsWith("/api/")) return json({ error: "Not found." }, 404);
  }

  // Share paths: /<slug>/<rest>, or <slug>.<share host>/<rest>.
  const segments = path.replace(/^\/+/, "").split("/");
  const slug = subdomain || segments.shift();
  const rest = subdomain ? path.replace(/^\/+/, "") : segments.join("/");
  const method = request.method;
  if (!slug) return notFoundPage(env, request);

  if (method === "GET" || method === "HEAD") {
    if (!subdomain && !rest && isSystemKey(slug)) {
      const asset = await systemAsset(request, env, slug);
      if (asset) return asset;
    }
    recordWorkerSpan(request, "download", path);
    try {
      await assertValveOpen(env, "download", settings);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      return text(`${err.message}\n`, err.status, { "Retry-After": "3600" });
    }
    const served = await serveShare(request, env, exec, { slug, rest, url, origin: shareOrigin, settings, subdomain: Boolean(subdomain) });
    return served || notFoundPage(env, request);
  }
  if (method === "POST" && !rest) return handleUnlock(request, env, slug, url);
  if (method === "PUT" || method === "DELETE") {
    recordWorkerSpan(request, "upload", path);
    try {
      let decodedSlug;
      let decodedRest;
      try {
        decodedSlug = decodeURIComponent(slug);
        decodedRest = decodeURIComponent(rest);
      } catch {
        throw new HttpError(400, "The path is not valid URL encoding.");
      }
      // Slugs match without case; the original spelling names a one-file share's file.
      return await rawWrite(ctx, decodedSlug, decodedRest);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      return rawError(request, err);
    }
  }
  return json({ error: "Method not allowed." }, 405);
}

export default {
  async fetch(request, env, exec) {
    beginWorkerTrace(request, env);
    try {
      const response = await handleRequest(request, env, exec);
      finishWorkerTrace(request, env, exec, response.status);
      return response;
    } catch (err) {
      finishWorkerTrace(request, env, exec, 500);
      const pending = captureWorkerException(err, request, env);
      if (exec?.waitUntil) exec.waitUntil(pending);
      else pending.catch(() => {});
      return errorResponse(err);
    }
  },
  async scheduled(_event, env, exec) {
    const job = sweep(env).catch(() => {});
    if (exec?.waitUntil) exec.waitUntil(job);
    else await job;
  }
};
