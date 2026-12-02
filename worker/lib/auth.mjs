import { audit } from "./audit.mjs";
import { first, now } from "./db.mjs";
import { cookie, forbidden, unauthorized } from "./http.mjs";
import { lookupSession, SESSION_COOKIE, SESSION_TOKEN } from "./sessions.mjs";
import { API_TOKEN, lookupToken, STANDARD_LIMITS_USER, tokenLimitsUser } from "./tokens.mjs";

/**
 * A principal is who a request acts as:
 *   { kind: "session" | "token", user, isAdmin, sessionId?, token?, limitsUser?, limitsOverride?, viaCookie }
 * limitsUser, when set, is whose limits apply (a bot that follows its manager).
 * limitsOverride, when set, clamps that tier with a bot's manual caps.
 * Every credential resolves to a real user row: an API token (a person's user
 * token or a bot's assigned token) or a website session.  There is no shared
 * secret presentation: the retired agent server credential and operator
 * secret authenticate nothing.
 */

/** A bot's manual caps come from JSON on its user row; anything unusable is ignored. */
export function parseAgentLimits(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The limit policy a bot works under (users.agent_limit_mode):
 *   'legacy'  - the shipped behavior:  the bot's own, widest tier.  Existing
 *               bots keep it; nothing about their limits changes.
 *   'account' - the bot follows its manager's live allowance, so a change to
 *               the manager reaches the bot on its next request and the bot is
 *               never wider than its manager.  A missing or inactive manager
 *               falls back to the standard person's limits, never wider.
 *   'manual'  - the manager's live allowance clamped by the bot's stored caps;
 *               a cap can only tighten, never widen.
 *   'inherit' - the manager's current account-wide default (bot_default_mode /
 *               bot_default_limits), resolved live;  an explicit per-bot mode
 *               always wins over it.
 * A bot without a mode, or not a bot at all:  no resolution.
 */
export async function agentLimitsResolution(env, user) {
  const mode = user?.kind === "agent" ? (user.agent_inherits_defaults === 1 ? "inherit" : user.agent_limit_mode) : null;
  if (mode !== "account" && mode !== "manual" && mode !== "inherit") return {};
  const manager = user.manager_id ? await first(env.DB, "SELECT * FROM users WHERE id = ? AND status = 'active' AND kind = 'person'", user.manager_id) : null;
  if (mode === "inherit") {
    // The manager's current default policy, resolved on every request.  A
    // default of 'legacy' is the widest tier, as an explicit policy choice.
    // A missing or inactive manager fails CLOSED:  the standard person's
    // limits, never wider - an opted-in bot must not fall back to the widest
    // tier just because its manager is gone.
    if (!manager) return { limitsUser: STANDARD_LIMITS_USER };
    const inherited = manager.bot_default_mode === "account" || manager.bot_default_mode === "manual" ? manager.bot_default_mode : "legacy";
    if (inherited === "legacy") return {};
    const resolution = { limitsUser: manager };
    if (inherited === "manual") resolution.limitsOverride = parseAgentLimits(manager.bot_default_limits);
    return resolution;
  }
  const limitsUser = manager ?? STANDARD_LIMITS_USER;
  if (mode === "manual") return { limitsUser, limitsOverride: parseAgentLimits(user.agent_limits) };
  return { limitsUser };
}

function bearer(request) {
  const match = (request.headers.get("authorization") || "").match(/^Bearer\s+(\S+)\s*$/i);
  return match ? match[1] : "";
}

function principalFor(kind, user, extra = {}) {
  if (user.status === "disabled") throw forbidden("This account is disabled.  Ask a FleetLink admin to enable it.");
  if (user.status !== "active") throw unauthorized("This account no longer exists.");
  // An agent account never acts as a site admin, even if given the role.
  return { kind, user, isAdmin: user.role === "admin" && user.kind !== "agent", viaCookie: false, ...extra };
}

/**
 * Read-only view of a manager's account for one bot.  Only when the manager
 * switched it on for that bot (users.manager_view), only GET/HEAD, only these
 * read routes.  The principal is the manager as a non-admin token caller, so
 * nothing manages the account, and tokens, sessions, passkeys and every admin
 * route stay out of reach.
 */
const VIEW_AS_ROUTES = [/^\/api\/me$/, /^\/api\/shares$/, /^\/api\/shares\/[^/]+$/, /^\/api\/shares\/[^/]+\/analytics$/, /^\/api\/analytics$/, /^\/api\/teams$/];

async function viewAsManager(env, found, request, background) {
  const bot = found.user;
  const method = request.method.toUpperCase();
  if (bot.status !== "active") throw forbidden("This account is disabled.  Ask a FleetLink admin to enable it.");
  if (bot.kind !== "agent" || bot.manager_view !== 1 || !bot.manager_id) throw forbidden("This bot has not been given a read-only view of its manager's account.  The manager turns it on in the dashboard's Bots tab.");
  if (method !== "GET" && method !== "HEAD") throw forbidden("A manager view is read-only.");
  const path = new URL(request.url).pathname;
  if (!VIEW_AS_ROUTES.some((re) => re.test(path))) throw forbidden("A manager view cannot read that route.");
  const manager = await first(env.DB, "SELECT * FROM users WHERE id = ? AND status = 'active' AND kind = 'person'", bot.manager_id);
  if (!manager) throw forbidden("The bot's manager is not active.");
  const seen = await first(env.DB, "SELECT 1 AS n FROM audit_events WHERE actor_id = ? AND action = 'bot.view_as' AND created_at > ?", bot.id, now() - 3600).catch(() => null);
  if (!seen) {
    const write = audit(env, bot.id, "bot.view_as", manager.id, { path });
    if (background) background(write); else await write;
  }
  return { kind: "token", user: manager, isAdmin: false, viaCookie: false, token: found.token, viewAs: { botId: bot.id }, readOnly: true };
}

async function fromToken(env, secret, request = null, background = null) {
  const found = await lookupToken(env, secret);
  if (!found) throw unauthorized("That API token is not valid, has expired, or was revoked.");
  if (request && (request.headers.get("x-fleet-view-as") || "").trim()) {
    if (request.headers.get("x-fleet-view-as").trim().toLowerCase() !== "manager") throw forbidden("X-Fleet-View-As only accepts manager.");
    return viewAsManager(env, found, request, background);
  }
  const botLimits = await agentLimitsResolution(env, found.user);
  const limitsUser = botLimits.limitsUser ?? (await tokenLimitsUser(env, found.user, found.token));
  return principalFor("token", found.user, { token: found.token, ...(limitsUser ? { limitsUser } : {}), ...(botLimits.limitsOverride ? { limitsOverride: botLimits.limitsOverride } : {}) });
}

async function fromSession(env, token, viaCookie) {
  const found = await lookupSession(env, token);
  if (!found) {
    if (viaCookie) return null;
    throw unauthorized("That session has expired.  Sign in again.");
  }
  return principalFor("session", found.user, { sessionId: found.sessionId, sessionToken: token, viaCookie });
}

/**
 * Resolve the request's credential.  No credential is null.  A presented but
 * invalid header credential is a 401, so a typo never silently downgrades to
 * anonymous.  A stale cookie is ignored, because public pages must still load.
 */
export async function resolvePrincipal(request, env, background) {
  if (request.headers.has("x-fleet-agent")) {
    throw unauthorized("The shared agent secret is retired.  Create an API token on your FleetLink dashboard and send it as Authorization: Bearer fla_….");
  }
  const presented = bearer(request);
  if (presented) {
    if (API_TOKEN.test(presented)) return fromToken(env, presented, request, background);
    if (SESSION_TOKEN.test(presented)) return fromSession(env, presented, false);
    throw unauthorized("That credential is not valid.");
  }
  const tokenHeader = (request.headers.get("x-fleet-token") || "").trim();
  if (tokenHeader) return fromToken(env, tokenHeader, request, background);
  const sessionCookie = cookie(request, SESSION_COOKIE);
  if (sessionCookie && SESSION_TOKEN.test(sessionCookie)) return fromSession(env, sessionCookie, true);
  return null;
}

/** Same as resolvePrincipal, but any failure is anonymous.  For public pages only. */
export async function optionalPrincipal(request, env) {
  try {
    return await resolvePrincipal(request, env);
  } catch {
    return null;
  }
}

/**
 * Cookie credentials are ambient, so a write made with one must come from this
 * host.  Header and bearer credentials are not ambient and skip the check.
 */
export function assertSameOrigin(request, principal) {
  if (!principal?.viaCookie) return;
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    throw forbidden("Cross-site request refused.");
  }
}

export function requireAdmin(principal) {
  if (!principal) throw unauthorized();
  if (!principal.isAdmin) throw forbidden("Admins only.");
  return principal;
}

export function requireSessionUser(principal) {
  if (!principal) throw unauthorized();
  if (principal.kind !== "session") throw forbidden("Sign in with your passkey to do that.");
  return principal;
}
