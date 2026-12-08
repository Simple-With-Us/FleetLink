/** Routes for a person's own account: passkeys, sessions, profile, tokens, and teams. */
import { z } from "zod";
import { audit } from "../audit.mjs";
import { assertSameOrigin, parseAgentLimits } from "../auth.mjs";
import { BotLimitsBody } from "./bots.mjs";
import { first, now, run } from "../db.mjs";
import { ensureFleetOwner } from "../fleet.mjs";
import { badRequest, cookie, json, parseWith, readBody, redirect, wantsJson } from "../http.mjs";
import {
  addPasskeyOptions, addPasskeyVerify, listPasskeys, loginOptions, loginVerify,
  registerOptions, registerVerify, removePasskey, renamePasskey
} from "../passkeys.mjs";
import { clearSessionCookieHeader, deleteSessionByToken, listSessions, revokeOtherSessions, revokeSession, SESSION_COOKIE } from "../sessions.mjs";
import { addMember, createTeam, deleteTeam, getTeam, listTeams, membership, removeMember, renameTeam, updateMember } from "../teams.mjs";
import { createToken, listTokens, revokeToken } from "../tokens.mjs";
import { accountSummary, assertEmailFree, cleanDisplayName, cleanEmail, closeAccount, effectiveQuotas } from "../users.mjs";

const UpdateMeBody = z.object({
  display_name: z.string().max(200).optional(),
  email: z.string().max(254).nullable().optional(),
  default_team_id: z.string().max(64).nullable().optional(),
  bot_default_mode: z.enum(["legacy", "account", "manual"]).optional(),
  bot_default_limits: BotLimitsBody.nullable().optional(),
  bot_team_only: z.boolean().optional()
}).strict();

const DeleteMeBody = z.object({ confirm: z.literal("delete my account") }).strict();

async function principalSummary(ctx, principal) {
  const ownerId = await ensureFleetOwner(ctx.env);
  const summary = await accountSummary(ctx.env, principal.user, await ctx.settings());
  if (principal.user.kind !== "agent") {
    const bots = await first(ctx.env.DB, "SELECT COUNT(*) AS n FROM users WHERE kind = 'agent' AND manager_id = ? AND status != 'deleted'", principal.user.id);
    summary.bots = { count: Number(bots?.n ?? 0), fleet_owner: ownerId === principal.user.id };
    const mode = ["account", "manual"].includes(principal.user.bot_default_mode) ? principal.user.bot_default_mode : "legacy";
    summary.bot_defaults = { mode, limits: mode === "manual" ? parseAgentLimits(principal.user.bot_default_limits) : null, team_only: principal.user.bot_team_only === 1 };
  }
  summary.auth = { kind: principal.kind };
  // A token that follows its manager reports the manager's current quotas.
  if (principal.limitsUser) {
    summary.quotas = effectiveQuotas(principal.limitsUser, await ctx.settings());
    summary.auth.limits_from = "manager";
  }
  if (principal.token) summary.auth.token = { id: principal.token.id, name: principal.token.name, team_id: principal.token.team_id };
  return summary;
}

async function logout(ctx) {
  const { request, env } = ctx;
  const bearer = (request.headers.get("authorization") || "").match(/^Bearer\s+([0-9a-f]{64})\s*$/i)?.[1];
  const session = bearer || cookie(request, SESSION_COOKIE);
  // A cookie sign-out is a cookie-authenticated write like any other:  only
  // this host may ask for it.  A bearer sign-out is not ambient and skips it.
  if (!bearer && session) assertSameOrigin(request, { viaCookie: true });
  await deleteSessionByToken(env, session);
  const headers = { "Set-Cookie": clearSessionCookieHeader() };
  if (request.method === "POST" && (wantsJson(request) || bearer || new URL(request.url).pathname.startsWith("/api/"))) {
    return json({ ok: true }, 200, headers);
  }
  return redirect("/login?signed_out=1", 303, headers);
}

export function accountRoutes(router) {
  router.on("POST", "/api/auth/passkey/register/options", async (ctx) => registerOptions(ctx.request, ctx.env, await readBody(ctx.request), ctx.deps));
  router.on("POST", "/api/auth/passkey/register/verify", async (ctx) => registerVerify(ctx.request, ctx.env, await readBody(ctx.request), ctx.deps));
  router.on("POST", "/api/auth/passkey/authenticate/options", async (ctx) => loginOptions(ctx.request, ctx.env, await readBody(ctx.request), ctx.deps));
  router.on("POST", "/api/auth/passkey/authenticate/verify", async (ctx) => loginVerify(ctx.request, ctx.env, await readBody(ctx.request), ctx.deps));
  router.on("POST", "/api/auth/logout", logout);
  router.on("POST", "/logout", logout);
  router.on("GET", "/api/auth", async (ctx) => {
    const principal = await ctx.principal().catch(() => null);
    if (!principal) return json({ authenticated: false });
    return json({ authenticated: true, ...(await principalSummary(ctx, principal)) });
  });

  router.on("GET", "/api/me", async (ctx) => json(await principalSummary(ctx, await ctx.auth())));
  router.on("PATCH", "/api/me", async (ctx) => {
    const principal = await ctx.person();
    const input = parseWith(UpdateMeBody, await readBody(ctx.request));
    const sets = [];
    const args = [];
    if (input.display_name !== undefined) {
      sets.push("display_name = ?");
      args.push(cleanDisplayName(input.display_name));
    }
    if (input.email !== undefined) {
      const email = cleanEmail(input.email);
      await assertEmailFree(ctx.env.DB, email, principal.user.id);
      sets.push("email = ?");
      args.push(email);
    }
    if (input.default_team_id !== undefined) {
      const trimmed = input.default_team_id ? String(input.default_team_id).trim() : "";
      const defTeam = trimmed || null;
      if (defTeam) {
        const team = await first(ctx.env.DB, "SELECT id FROM teams WHERE id = ?", defTeam);
        if (!team) throw badRequest("Team not found.");
        if (!principal.isAdmin && !(await membership(ctx.env, defTeam, principal.user.id))) {
          throw badRequest("You are not a member of that team.");
        }
      }
      sets.push("default_team_id = ?");
      args.push(defTeam);
    }
    if (input.bot_default_mode !== undefined || input.bot_default_limits !== undefined) {
      const mode = input.bot_default_mode ?? (["legacy", "account", "manual"].includes(principal.user.bot_default_mode) ? principal.user.bot_default_mode : "legacy");
      if (input.bot_default_limits !== undefined && input.bot_default_limits !== null && mode !== "manual") throw badRequest("bot_default_limits requires manual mode.");
      sets.push("bot_default_mode = ?");
      args.push(mode);
      if (mode === "manual") {
        const caps = input.bot_default_limits === null ? {} : { ...(parseAgentLimits(principal.user.bot_default_limits) || {}) };
        if (input.bot_default_limits) for (const [key, value] of Object.entries(input.bot_default_limits)) {
          if (value == null) delete caps[key]; else caps[key] = value;
        }
        sets.push("bot_default_limits = ?");
        args.push(Object.keys(caps).length ? JSON.stringify(caps) : null);
      } else {
        sets.push("bot_default_limits = ?");
        args.push(null);
      }
    }
    if (input.bot_team_only !== undefined) {
      sets.push("bot_team_only = ?");
      args.push(input.bot_team_only ? 1 : 0);
    }
    if (sets.length) {
      try {
        await run(ctx.env.DB, `UPDATE users SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...args, now(), principal.user.id);
      } catch (err) {
        if (/UNIQUE/i.test(String(err?.message))) throw badRequest("That email is already used by another account.");
        throw err;
      }
    }
    const fresh = await ctx.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(principal.user.id).first();
    return json(await principalSummary(ctx, { ...principal, user: fresh }));
  });
  router.on("DELETE", "/api/me", async (ctx) => {
    const principal = await ctx.person();
    parseWith(DeleteMeBody, await readBody(ctx.request));
    await closeAccount(ctx.env, principal.user.id, principal.user.id);
    return json({ ok: true, deleted: true }, 200, { "Set-Cookie": clearSessionCookieHeader() });
  });

  router.on("GET", "/api/me/passkeys", async (ctx) => json({ passkeys: await listPasskeys(ctx.env, (await ctx.person()).user.id) }));
  router.on("POST", "/api/me/passkeys/options", async (ctx) => addPasskeyOptions(ctx.request, ctx.env, await ctx.person(), await readBody(ctx.request), ctx.deps));
  router.on("POST", "/api/me/passkeys/verify", async (ctx) => addPasskeyVerify(ctx.request, ctx.env, await ctx.person(), await readBody(ctx.request), ctx.deps));
  router.on("PATCH", "/api/me/passkeys/:id", async (ctx) => {
    const principal = await ctx.person();
    const body = await readBody(ctx.request);
    await renamePasskey(ctx.env, principal.user.id, ctx.params.id, body.name);
    return json({ passkeys: await listPasskeys(ctx.env, principal.user.id) });
  });
  router.on("DELETE", "/api/me/passkeys/:id", async (ctx) => {
    const principal = await ctx.person();
    await removePasskey(ctx.env, principal.user.id, ctx.params.id);
    return json({ passkeys: await listPasskeys(ctx.env, principal.user.id) });
  });

  router.on("GET", "/api/me/sessions", async (ctx) => {
    const principal = await ctx.person();
    return json({ sessions: await listSessions(ctx.env, principal.user.id, principal.sessionId) });
  });
  router.on("DELETE", "/api/me/sessions", async (ctx) => {
    const principal = await ctx.person();
    const revoked = await revokeOtherSessions(ctx.env, principal.user.id, principal.sessionId);
    await audit(ctx.env, principal.user.id, "session.revoke_others", principal.user.id, { revoked });
    return json({ revoked, sessions: await listSessions(ctx.env, principal.user.id, principal.sessionId) });
  });
  router.on("DELETE", "/api/me/sessions/:id", async (ctx) => {
    const principal = await ctx.person();
    if (!(await revokeSession(ctx.env, principal.user.id, ctx.params.id))) return json({ error: "Session not found." }, 404);
    return json({ sessions: await listSessions(ctx.env, principal.user.id, principal.sessionId) });
  });

  router.on("GET", "/api/tokens", async (ctx) => {
    const principal = await ctx.person();
    const settings = await ctx.settings();
    const tokens = await listTokens(ctx.env, principal.user.id);
    const quota = principal.user.token_quota ?? settings.default_token_quota;
    return json({ tokens, quota, can_create: tokens.length < quota });
  });
  router.on("POST", "/api/tokens", async (ctx) => {
    const principal = await ctx.person();
    return json(await createToken(ctx.env, principal.user, await ctx.settings(), await readBody(ctx.request)), 201);
  });
  router.on("DELETE", "/api/tokens/:id", async (ctx) => {
    const principal = await ctx.person();
    if (!(await revokeToken(ctx.env, principal.user.id, ctx.params.id))) return json({ error: "Token not found." }, 404);
    return json({ ok: true });
  });

  router.on("GET", "/api/teams", async (ctx) => json({ teams: await listTeams(ctx.env, (await ctx.auth()).user.id) }));
  router.on("POST", "/api/teams", async (ctx) => json({ team: await createTeam(ctx.env, (await ctx.person()).user.id, await readBody(ctx.request)) }, 201));
  router.on("GET", "/api/teams/:id", async (ctx) => json({ team: await getTeam(ctx.env, ctx.params.id, (await ctx.auth()).user.id) }));
  router.on("PATCH", "/api/teams/:id", async (ctx) => json({ team: await renameTeam(ctx.env, ctx.params.id, (await ctx.person()).user.id, await readBody(ctx.request)) }));
  router.on("DELETE", "/api/teams/:id", async (ctx) => {
    await deleteTeam(ctx.env, ctx.params.id, (await ctx.person()).user.id);
    return json({ ok: true });
  });
  router.on("POST", "/api/teams/:id/members", async (ctx) => json({ team: await addMember(ctx.env, ctx.params.id, (await ctx.person()).user.id, await readBody(ctx.request)) }, 201));
  router.on("PATCH", "/api/teams/:id/members/:userId", async (ctx) => json({ team: await updateMember(ctx.env, ctx.params.id, (await ctx.person()).user.id, ctx.params.userId, await readBody(ctx.request)) }));
  router.on("DELETE", "/api/teams/:id/members/:userId", async (ctx) => {
    await removeMember(ctx.env, ctx.params.id, (await ctx.person()).user.id, ctx.params.userId);
    return json({ ok: true });
  });
}
