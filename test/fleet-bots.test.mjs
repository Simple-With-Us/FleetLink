import assert from "node:assert/strict";
import test from "node:test";
import { FLEET_BOTS } from "../worker/lib/fleet-roster.mjs";
import { OPERATOR_USER_ID } from "../worker/lib/schema.mjs";
import { agentUserId } from "../worker/lib/schema.mjs";
import { call, callJson, makeAdmin, makeEnv, OWNER_TOKEN, signUp } from "./helpers/harness.mjs";
const OWNER_EMAIL = "owner@example.com";

// A bot acts with its own API token, minted for it by the harness admin (a
// site admin may mint for any bot) and cached per env:  the production shape
// since the shared agent credential was retired.
const botTokens = new WeakMap();
async function bot(env, seat) {
  let per = botTokens.get(env);
  if (!per) { per = new Map(); botTokens.set(env, per); }
  if (!per.has(seat)) {
    const minted = await callJson(env, "POST", `/api/bots/${agentUserId(seat)}/tokens`, { auth: { operator: true }, json: { name: "test" } });
    if (minted.status !== 201) throw new Error(`mint for ${seat} failed ${minted.status} ${JSON.stringify(minted.data)}`);
    per.set(seat, minted.data.token);
  }
  return { headers: { authorization: `Bearer ${per.get(seat)}` } };
}

async function rpcTool(env, opts, name, args = {}) {
  const res = await callJson(env, "POST", "/mcp", { ...opts, json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  const result = res.data.result;
  return { error: result.isError ? result.content[0].text : null, data: result.isError ? null : JSON.parse(result.content[0].text) };
}

async function fleet() {
  const env = await makeEnv({ FLEET_OWNER_EMAIL: OWNER_EMAIL });
  const jay = await signUp(env, "Jay", { email: OWNER_EMAIL });
  return { env, jay };
}

test("every fleet bot exists up front, as an admin of the Fleet team", async () => {
  const env = await makeEnv();
  await call(env, "GET", "/api/shares"); // the first request applies the migrations
  assert.equal(FLEET_BOTS.length, 36);
  const seats = FLEET_BOTS.map((b) => b.seat);
  for (const seat of ["CLAUDE", "CODEX", "AG", "CURSOR", "GROK", "GROK-WEB", "CLUTCH", "MM", "FX", "MC", "OPENCODE", "MA", "JET", "ECHO", "WISE", "BF-PUBLISHER", "GB-TRADER"]) {
    assert.ok(seats.includes(seat), seat);
  }
  const rows = (await env.DB.prepare("SELECT u.agent_seat, u.kind, m.role FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = 'team_fleet' WHERE u.kind = 'agent'").all()).results;
  assert.equal(rows.length, 36);
  assert.ok(rows.every((r) => r.role === "admin"), "every bot is a Fleet team admin");
  assert.equal((await env.DB.prepare("SELECT name FROM teams WHERE id = 'team_fleet'").first()).name, "Fleet");
});

test("the fleet owner is found by FLEET_OWNER_EMAIL, owns the Fleet team, and manages every bot", async () => {
  const { env, jay } = await fleet();
  const me = await callJson(env, "GET", "/api/me", { auth: jay });
  assert.deepEqual(me.data.bots, { count: 36, fleet_owner: true });
  const teams = await callJson(env, "GET", "/api/teams", { auth: jay });
  assert.deepEqual(teams.data.teams.map((t) => [t.id, t.name, t.my_role, t.members.length]), [["team_fleet", "Fleet", "owner", 38]]);
  const bots = await callJson(env, "GET", "/api/bots", { auth: jay });
  assert.equal(bots.data.fleet_owner, true);
  assert.equal(bots.data.bots.length, 36);
  assert.ok(bots.data.bots.every((b) => b.manager_id === jay.user.id));

  // Somebody else with no email match is not the owner and has no bots.
  const eve = await signUp(env, "Eve", { email: "eve@example.com" });
  assert.deepEqual((await callJson(env, "GET", "/api/me", { auth: eve })).data.bots, { count: 0, fleet_owner: false });
  assert.equal((await callJson(env, "GET", "/api/bots", { auth: eve })).data.bots.length, 0);
  assert.equal((await callJson(env, "PATCH", "/api/bots/usr_agent_jet", { auth: eve, json: { status: "disabled" } })).status, 404);
  // A seat not on the roster gets an account only when the owner creates it
  // explicitly; presenting a seat name provisions nothing.
  const added = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "NEWBOT" } });
  assert.equal(added.status, 201);
  const fresh = await rpcTool(env, (await bot(env, "NEWBOT")), "fleetlink_whoami");
  assert.equal(fresh.data.user.id, "usr_agent_newbot");
  assert.equal(fresh.data.user.manager_id, jay.user.id);
});

test("bots and the owner edit and overwrite each other's team work;  the owner manages bots' personal shares too", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  // A bot's new share lands in the Fleet team with edit access.
  const made = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_create_share", { markdown: "v1", slug: "codex-plan" });
  assert.deepEqual(made.data.share.team, { id: "team_fleet", name: "Fleet", access: "edit" });
  // Another bot overwrites the same file over the raw path and the tool.
  assert.equal((await call(env, "PUT", "/codex-plan/note.md", { ...(await bot(env, "CLAUDE")), body: "v2", headers: { ...(await bot(env, "CLAUDE")).headers, accept: "application/json" } })).status, 200);
  assert.equal((await rpcTool(env, (await bot(env, "GROK")), "fleetlink_add_file", { slug: "codex-plan", path: "note.md", markdown: "v3" })).error, null);
  assert.equal(await (await call(env, "GET", "/codex-plan/note.md?raw=1")).text(), "v3");
  // The owner overwrites it too, and a bot overwrites the owner's team share.
  assert.equal((await call(env, "PUT", "/api/shares/codex-plan/files/note.md", { auth: jay, body: "jay", headers: { "content-type": "text/markdown" } })).status, 201);
  await callJson(env, "POST", "/api/shares", { auth: jay, json: { slug: "jay-brief", team_id: "team_fleet" } });
  await call(env, "PUT", "/api/shares/jay-brief/files/brief.md", { auth: jay, body: "jay v1", headers: { "content-type": "text/markdown" } });
  assert.equal((await rpcTool(env, (await bot(env, "BF-FIXER")), "fleetlink_add_file", { slug: "jay-brief", path: "brief.md", markdown: "fixed" })).error, null);
  assert.equal(await (await call(env, "GET", "/jay-brief/brief.md?raw=1")).text(), "fixed");
  // Even a view-only team share:  bots are team admins.
  await callJson(env, "PATCH", "/api/shares/jay-brief", { auth: jay, json: { team_access: "view" } });
  assert.equal((await rpcTool(env, (await bot(env, "GB-FIXER")), "fleetlink_add_file", { slug: "jay-brief", path: "more.md", text: "x" })).error, null);
  // Jay's personal shares stay protected from team members, but his agents can view and edit them.
  await callJson(env, "POST", "/api/shares", { auth: jay, json: { slug: "jay-private" } });
  const jayPriv = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_get_share", { slug: "jay-private" });
  assert.equal(jayPriv.error, null);
  assert.equal(jayPriv.data.share.can_edit, true);
  assert.equal(jayPriv.data.share.can_manage, false);
  // Team-only is on for the fleet owner, so the bot can read but not write into the personal share.
  assert.match((await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_add_file", { slug: "jay-private", path: "agent.md", markdown: "from bot" })).error, /move it to a team/);
  assert.equal((await callJson(env, "GET", "/api/shares/jay-private", { auth: jay })).data.share.file_count, 0);
  const eve = await signUp(env, "Eve Out", { email: "eveout@example.com" });
  assert.equal((await callJson(env, "GET", "/api/shares/jay-private", { auth: eve })).status, 404);
  assert.equal((await callJson(env, "GET", "/api/shares?scope=manager", { auth: eve })).status, 403);
  const mgrList = await callJson(env, "GET", "/api/shares?scope=manager", (await bot(env, "CODEX")));
  assert.equal(mgrList.status, 200);
  assert.ok(mgrList.data.shares.some((s) => s.slug === "jay-private"));
  // The MCP list tool accepts the same manager scope as the HTTP API.
  const mgrTool = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_list_shares", { scope: "manager" });
  assert.equal(mgrTool.error, null);
  assert.ok(mgrTool.data.shares.some((s) => s.slug === "jay-private"));

  // The fleet owner requires team sharing, so a bot's personal ask is refused.
  const refused = await rpcTool(env, (await bot(env, "AG")), "fleetlink_create_share", { text: "draft", slug: "ag-draft", personal: true });
  assert.match(refused.error, /requires its bots to share new posts with a team/);
  // With the policy off, a bot's personal share is hidden from the other bots, but its manager sees and manages it.
  assert.equal((await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_team_only: false } })).data.bot_defaults.team_only, false);
  const secret = await rpcTool(env, (await bot(env, "AG")), "fleetlink_create_share", { text: "draft", slug: "ag-draft", personal: true });
  assert.equal(secret.data.share.visibility, "personal");
  assert.equal((await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_get_share", { slug: "ag-draft" })).error, "Share not found.");
  const mine = await callJson(env, "GET", "/api/shares?scope=bots", { auth: jay });
  assert.deepEqual(mine.data.shares.map((s) => [s.slug, s.owner.is_bot, s.can_manage]).sort(), [["ag-draft", true, true], ["codex-plan", true, true]]);
  assert.equal((await callJson(env, "PATCH", "/api/shares/ag-draft", { auth: jay, json: { team_id: "team_fleet" } })).status, 200);
  assert.equal((await callJson(env, "DELETE", "/api/shares/ag-draft", { auth: jay })).status, 200);
  // With the policy off the bot writes into Jay's personal share again.
  assert.equal((await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_add_file", { slug: "jay-private", path: "agent.md", markdown: "from bot" })).error, null);
  assert.equal(await (await call(env, "GET", "/jay-private/agent.md?raw=1")).text(), "from bot");
});

test("team-only bot sharing: the fleet owner and new accounts default on, bots cannot post or make personal", async () => {
  const { env, jay } = await fleet();
  const me = await callJson(env, "GET", "/api/me", { auth: jay });
  assert.equal(me.data.bot_defaults.team_only, true);
  // The operator owns the Fleet team until the owner claims it, and the default turns the policy on for it too.
  const op = await env.DB.prepare("SELECT bot_team_only FROM users WHERE id = ?").bind(OPERATOR_USER_ID).first();
  assert.equal(op.bot_team_only, 1);
  // An account created after the migration gets the new default.
  const eve = await signUp(env, "Eve", { email: "eve-teamonly@example.com" });
  assert.equal((await callJson(env, "GET", "/api/me", { auth: eve })).data.bot_defaults.team_only, true);

  // An ordinary bot post lands in the Fleet team as before; an explicit personal ask is refused and creates nothing.
  const made = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_create_share", { markdown: "v1", slug: "teamonly-plan" });
  assert.equal(made.error, null);
  assert.deepEqual(made.data.share.team, { id: "team_fleet", name: "Fleet", access: "edit" });
  const refused = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_create_share", { text: "mine", slug: "teamonly-secret", personal: true });
  assert.match(refused.error, /requires its bots to share new posts with a team/);
  assert.equal((await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_get_share", { slug: "teamonly-secret" })).error, "Share not found.");
  const raw = await call(env, "PUT", "/teamonly-raw/note.md", { ...(await bot(env, "CLAUDE")), body: "v1", headers: { ...(await bot(env, "CLAUDE")).headers, "x-fleet-personal": "1", accept: "application/json" } });
  assert.equal(raw.status, 400);
  assert.equal((await callJson(env, "GET", "/api/shares/teamonly-raw", { auth: jay })).status, 404);

  // A bot cannot take its own share out of the team; the manager still can.
  assert.match((await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_make_personal", { slug: "teamonly-plan" })).error, /requires its bots to keep their shares in a team/);
  const personal = await callJson(env, "PATCH", "/api/shares/teamonly-plan", { auth: jay, json: { team_id: null } });
  assert.equal(personal.data.share.visibility, "personal");

  // The manager turns the policy off and the bot posts personal again.
  assert.equal((await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_team_only: false } })).data.bot_defaults.team_only, false);
  const free = await rpcTool(env, (await bot(env, "CODEX")), "fleetlink_create_share", { text: "mine", slug: "teamonly-secret", personal: true });
  assert.equal(free.error, null);
  assert.equal(free.data.share.visibility, "personal");
});

test("team-only bots cannot write files or links into personal shares until the main account moves them to a team", async () => {
  const env = await makeEnv();
  const pat = await signUp(env, "Pat", { email: "pat-writes@example.com" });
  const patBot = (await callJson(env, "POST", "/api/bots", { auth: pat, json: { seat: "pat-w" } })).data.bot;
  const tok = (await callJson(env, "POST", `/api/bots/${patBot.id}/tokens`, { auth: pat, json: { name: "t" } })).data.token;
  const as = { auth: { ["token"]: tok } };
  // Policy off:  the bot builds a personal file share and a personal link.
  await callJson(env, "PATCH", "/api/me", { auth: pat, json: { bot_team_only: false } });
  await rpcTool(env, as, "fleetlink_create_share", { text: "x", slug: "pat-files", personal: true });
  await rpcTool(env, as, "fleetlink_create_link", { url: "https://a.example", slug: "pat-link", personal: true });
  assert.equal((await rpcTool(env, as, "fleetlink_add_file", { slug: "pat-files", path: "a.md", markdown: "a" })).error, null);
  // Policy on:  bot writes into a team-less share are refused and nothing changes...
  await callJson(env, "PATCH", "/api/me", { auth: pat, json: { bot_team_only: true } });
  assert.match((await rpcTool(env, as, "fleetlink_add_file", { slug: "pat-files", path: "b.md", markdown: "b" })).error, /move it to a team/);
  assert.match((await rpcTool(env, as, "fleetlink_update_share", { slug: "pat-link", url: "https://b.example" })).error, /move it to a team/);
  const grant = await rpcTool(env, as, "fleetlink_upload_url", { slug: "pat-files", path: "c.md" });
  assert.equal((await call(env, "PUT", grant.data.upload.upload_url, { body: "c", headers: { "content-type": "text/markdown" } })).status, 403);
  assert.equal((await callJson(env, "GET", "/api/shares/pat-files", { auth: pat })).data.share.file_count, 2);
  assert.equal((await callJson(env, "GET", "/api/shares/pat-link", { auth: pat })).data.share.target_url, "https://a.example/");
  // ...while reads stay open to the manager's bot.
  assert.equal((await rpcTool(env, as, "fleetlink_get_share", { slug: "pat-files" })).error, null);
  // The main account moves the share into its own team:  writes open up.
  const team = (await callJson(env, "POST", "/api/teams", { auth: pat, json: { name: "Pat Team" } })).data.team;
  const moved = await callJson(env, "PATCH", "/api/shares/pat-files", { auth: pat, json: { team_id: team.id } });
  assert.equal(moved.data.share.team.id, team.id);
  assert.equal((await rpcTool(env, as, "fleetlink_add_file", { slug: "pat-files", path: "b.md", markdown: "b" })).error, null);
  // A missing manager closes writes into the personal link, but team-visible writes still work.
  await env.DB.prepare("UPDATE users SET manager_id = NULL WHERE id = ?").bind(patBot.id).run();
  assert.match((await rpcTool(env, as, "fleetlink_update_share", { slug: "pat-link", url: "https://b.example" })).error, /no active main account/);
  assert.equal((await rpcTool(env, as, "fleetlink_add_file", { slug: "pat-files", path: "c.md", markdown: "c" })).error, null);
  // Manager back:  an atomic move-to-team plus link edit in one update succeeds - the guard sees the post-move team.
  await env.DB.prepare("UPDATE users SET manager_id = ? WHERE id = ?").bind(pat.user.id, patBot.id).run();
  await env.DB.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES (?, ?, 'member', 0)").bind(team.id, patBot.id).run();
  const atomic = await callJson(env, "PATCH", "/api/shares/pat-link", { auth: as.auth, json: { team_id: team.id, url: "https://b.example" } });
  assert.equal(atomic.status, 200);
  assert.equal(atomic.data.share.target_url, "https://b.example/");
  assert.equal(atomic.data.share.team.id, team.id);
});

test("team-only enforcement fails closed when the manager is missing or disabled, and an opted-out manager is respected", async () => {
  const env = await makeEnv();
  const pat = await signUp(env, "Pat", { email: "pat-orphan@example.com" });
  const patBot = (await callJson(env, "POST", "/api/bots", { auth: pat, json: { seat: "pat-orph" } })).data.bot;
  const tok = (await callJson(env, "POST", `/api/bots/${patBot.id}/tokens`, { auth: pat, json: { name: "t" } })).data.token;
  const as = { auth: { ["token"]: tok } };
  // Active manager with the default-on policy:  the personal ask is refused.
  const refused = await rpcTool(env, as, "fleetlink_create_share", { text: "x", slug: "orph-1", personal: true });
  assert.match(refused.error, /requires its bots to share new posts with a team/);
  // Disabled manager:  the policy cannot be checked, so the write is refused and nothing is created.
  await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(pat.user.id).run();
  const closed = await rpcTool(env, as, "fleetlink_create_share", { text: "x", slug: "orph-2" });
  assert.match(closed.error, /no active main account/);
  assert.equal((await callJson(env, "GET", "/api/shares/orph-2", { auth: { operator: true } })).status, 404);
  // Missing manager:  same, for a personal ask and an ordinary post alike.
  await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(pat.user.id).run();
  await env.DB.prepare("UPDATE users SET manager_id = NULL WHERE id = ?").bind(patBot.id).run();
  const closed2 = await rpcTool(env, as, "fleetlink_create_share", { text: "x", slug: "orph-3", personal: true });
  assert.match(closed2.error, /no active main account/);
  assert.equal((await callJson(env, "GET", "/api/shares/orph-3", { auth: { operator: true } })).status, 404);

  // A valid manager who opted out keeps personal posting...
  const eve = await signUp(env, "Eve", { email: "eve-optout@example.com" });
  await callJson(env, "PATCH", "/api/me", { auth: eve, json: { bot_team_only: false } });
  const eveBot = (await callJson(env, "POST", "/api/bots", { auth: eve, json: { seat: "eve-bot" } })).data.bot;
  const eveTok = (await callJson(env, "POST", `/api/bots/${eveBot.id}/tokens`, { auth: eve, json: { name: "t" } })).data.token;
  const asEve = { auth: { ["token"]: eveTok } };
  const free = await rpcTool(env, asEve, "fleetlink_create_share", { text: "x", slug: "eve-pers", personal: true });
  assert.equal(free.error, null);
  assert.equal(free.data.share.visibility, "personal");
  // ...and losing that manager closes team moves too, without touching the share.
  await env.DB.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ('team_fleet', ?, 'member', 0)").bind(eveBot.id).run();
  await env.DB.prepare("UPDATE users SET manager_id = NULL WHERE id = ?").bind(eveBot.id).run();
  const move = await rpcTool(env, asEve, "fleetlink_share_to_team", { slug: "eve-pers", team_id: "team_fleet" });
  assert.match(move.error, /no active main account/);
  assert.equal((await callJson(env, "GET", "/api/shares/eve-pers", { auth: { operator: true } })).data.share.visibility, "personal");
});

test("bots work with the widest limits:  admin file sizes, any lifetime, no storage quota", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  const who = await rpcTool(env, (await bot(env, "MA")), "fleetlink_whoami");
  assert.equal(who.data.limits.max_file_bytes, 1024 * 1024 * 1024);
  assert.equal(who.data.limits.forever_allowed, true);
  assert.equal(who.data.limits.max_file_days, null);
  assert.equal(who.data.quotas.storage_bytes, null);
  assert.equal(who.data.quotas.token_quota, 100);
  const forever = await rpcTool(env, (await bot(env, "MA")), "fleetlink_create_share", { text: "keep", slug: "ma", days: "forever" });
  assert.equal(forever.error, null);
  assert.equal(forever.data.share.expires_at, null);
  const long = await rpcTool(env, (await bot(env, "MA")), "fleetlink_create_link", { url: "https://example.com", days: 3650 });
  assert.equal(long.error, null);
});

test("the manager gives a bot tokens, renames, disables, and adds bots;  a bot rotates its own token", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  const made = await callJson(env, "POST", "/api/bots/usr_agent_codex/tokens", { auth: jay, json: { name: "codex mac" } });
  assert.equal(made.status, 201);
  assert.match(made.data.token, /^fla_[0-9a-f]{64}$/);
  const as = await callJson(env, "GET", "/api/me", { auth: { ["token"]: made.data.token } });
  assert.deepEqual([as.data.user.id, as.data.user.kind, as.data.auth.kind], ["usr_agent_codex", "agent", "token"]);
  // The token acts as the bot:  its share lands in the Fleet team.
  const share = await callJson(env, "POST", "/api/shares", { auth: { ["token"]: made.data.token }, json: { slug: "from-token" } });
  assert.equal(share.data.share.team.id, "team_fleet");
  const tokens = await callJson(env, "GET", "/api/bots/usr_agent_codex/tokens", { auth: jay });
  assert.equal(tokens.data.tokens.length, 1);
  assert.equal((await callJson(env, "DELETE", `/api/bots/usr_agent_codex/tokens/${tokens.data.tokens[0].id}`, { auth: jay })).status, 200);
  assert.equal((await callJson(env, "GET", "/api/me", { auth: { ["token"]: made.data.token } })).status, 401);

  assert.equal((await callJson(env, "PATCH", "/api/bots/usr_agent_codex", { auth: jay, json: { display_name: "Codex" } })).data.bot.display_name, "Codex");
  const codexCreds = await bot(env, "CODEX");
  assert.equal((await callJson(env, "PATCH", "/api/bots/usr_agent_codex", { auth: jay, json: { status: "disabled" } })).status, 200);
  assert.equal((await callJson(env, "GET", "/api/me", codexCreds)).status, 403);
  assert.equal((await callJson(env, "POST", "/api/bots/usr_agent_codex/tokens", { auth: jay, json: { name: "x" } })).status, 403);

  const added = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "qa-bot", display_name: "QA" } });
  assert.equal(added.status, 201);
  assert.deepEqual([added.data.bot.id, added.data.bot.seat, added.data.bot.manager_id], ["usr_agent_qa_bot", "QA-BOT", jay.user.id]);
  assert.equal((await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "QA-BOT" } })).status, 409);
  assert.equal((await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "x y" } })).status, 400);
  // Tokens and agents cannot manage bots.
  assert.equal((await callJson(env, "GET", "/api/bots", (await bot(env, "CLAUDE")))).status, 403);

  const minted = await callJson(env, "POST", "/api/agent/token", { ...(await bot(env, "OPENCODE")), json: {} });
  assert.equal(minted.status, 201);
  assert.deepEqual([minted.data.seat, minted.data.user_id, minted.data.api_token.name], ["OPENCODE", "usr_agent_opencode", "OPENCODE via simple-tools"]);
  assert.equal((await callJson(env, "GET", "/api/me", { auth: { ["token"]: minted.data.token } })).data.user.id, "usr_agent_opencode");
  assert.equal((await callJson(env, "POST", "/api/agent/token", { auth: jay, json: {} })).status, 403);
});

test("a site admin can claim the fleet when no email matches", async () => {
  const env = await makeEnv();
  const ada = await signUp(env, "Ada");
  assert.deepEqual((await callJson(env, "GET", "/api/me", { auth: ada })).data.bots, { count: 0, fleet_owner: false });
  assert.equal((await callJson(env, "POST", "/api/admin/fleet/claim", { auth: ada })).status, 403);
  await makeAdmin(env, ada);
  const before = await callJson(env, "GET", "/api/admin/fleet", { auth: ada });
  assert.deepEqual([before.data.owner, before.data.bots, before.data.unmanaged], [null, 36, 36]);
  // Claiming needs a signed-in person: even an admin's API token is refused.
  assert.equal((await callJson(env, "POST", "/api/admin/fleet/claim", { auth: { ["token"]: OWNER_TOKEN } })).status, 400);
  const claimed = await callJson(env, "POST", "/api/admin/fleet/claim", { auth: ada });
  assert.deepEqual([claimed.data.owner_id, claimed.data.bots], [ada.user.id, 36]);
  const after = await callJson(env, "GET", "/api/admin/fleet", { auth: ada });
  assert.deepEqual([after.data.owner.id, after.data.unmanaged], [ada.user.id, 0]);
  assert.deepEqual((await callJson(env, "GET", "/api/me", { auth: ada })).data.bots, { count: 36, fleet_owner: true });
  const audit = await callJson(env, "GET", "/api/admin/audit", { auth: ada });
  assert.ok(audit.data.events.some((e) => e.action === "fleet.owner"));
});

test("a bot token can follow its manager's limits live:  nothing is copied, so a change to the manager reaches it at once", async () => {
  const env = await makeEnv();
  const pat = await signUp(env, "Pat");
  // This test exercises limits, not sharing:  Pat's bot is in no team, so opt out of the team-only default.
  await callJson(env, "PATCH", "/api/me", { auth: pat, json: { bot_team_only: false } });
  const botUser = (await callJson(env, "POST", "/api/bots", { auth: pat, json: { seat: "pat-bot" } })).data.bot;
  const follow = await callJson(env, "POST", `/api/bots/${botUser.id}/tokens`, { auth: pat, json: { name: "follows", limits_from: "manager" } });
  assert.equal(follow.status, 201);
  assert.equal(follow.data.api_token.limits_from, "manager");
  const own = (await callJson(env, "POST", `/api/bots/${botUser.id}/tokens`, { auth: pat, json: { name: "own" } })).data.token;
  const who = async (token) => (await rpcTool(env, { auth: { token } }, "fleetlink_whoami")).data.limits;

  // Pat is a regular person:  the following token has the standard limits;  the bot's own token has the widest.
  assert.deepEqual([(await who(follow.data.token)).max_file_bytes, (await who(follow.data.token)).follows], [100 * 1024 * 1024, "manager"]);
  assert.equal((await who(own)).max_file_bytes, 1024 * 1024 * 1024);
  assert.equal((await rpcTool(env, { auth: { ["token"]: follow.data.token } }, "fleetlink_create_share", { text: "x", days: "forever" })).error, "Only admins can make a share that never expires.");
  // Pat's storage quota applies to what the following token stores.
  await callJson(env, "PATCH", `/api/admin/users/${pat.user.id}`, { auth: { operator: true }, json: { storage_quota_bytes: 10 } });
  const me = await callJson(env, "GET", "/api/me", { auth: { ["token"]: follow.data.token } });
  assert.deepEqual([me.data.quotas.storage_bytes, me.data.auth.limits_from], [10, "manager"]);
  assert.equal((await rpcTool(env, { auth: { ["token"]: follow.data.token } }, "fleetlink_create_share", { text: "more than ten bytes" })).error?.includes("storage quota"), true);
  assert.equal((await rpcTool(env, { auth: { ["token"]: own } }, "fleetlink_create_share", { text: "more than ten bytes" })).error, null);

  // Pat becomes a site admin:  the following token gets the admin limits on its next request, with no new token.
  await callJson(env, "PATCH", `/api/admin/users/${pat.user.id}`, { auth: { operator: true }, json: { role: "admin", storage_quota_bytes: null } });
  assert.equal((await who(follow.data.token)).max_file_bytes, 1024 * 1024 * 1024);
  assert.equal((await rpcTool(env, { auth: { ["token"]: follow.data.token } }, "fleetlink_create_share", { text: "x", days: "forever" })).error, null);
  // A disabled manager means the standard limits, never wider.
  await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(pat.user.id).run();
  assert.equal((await who(follow.data.token)).max_file_bytes, 100 * 1024 * 1024);

  // Only a bot with a manager can have one.
  const person = await signUp(env, "Robin");
  assert.equal((await callJson(env, "POST", "/api/tokens", { auth: person, json: { name: "x", limits_from: "manager" } })).status, 400);
});

test("a bot can rotate its own token, keeping its limits scope; only its manager can change the scope", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  // The manager gives JET a manager-following token; rotation preserves it.
  const follow = (await callJson(env, "POST", "/api/bots/usr_agent_jet/tokens", { auth: jay, json: { name: "follows", limits_from: "manager" } })).data.token;
  const minted = await callJson(env, "POST", "/api/agent/token", { auth: { ["token"]: follow }, json: {} });
  assert.equal(minted.status, 201);
  assert.equal(minted.data.api_token.limits_from, "manager");
  const me = await callJson(env, "GET", "/api/me", { auth: { ["token"]: minted.data.token } });
  assert.deepEqual([me.data.user.id, me.data.auth.limits_from], ["usr_agent_jet", "manager"]);
  // An own-scope token cannot widen itself through rotation.
  const widen = await callJson(env, "POST", "/api/agent/token", { ...(await bot(env, "JET")), json: { limits_from: "manager" } });
  assert.equal(widen.status, 400);
  const kept = await callJson(env, "POST", "/api/agent/token", { ...(await bot(env, "JET")), json: {} });
  assert.equal(kept.status, 201);
  assert.equal(kept.data.api_token.limits_from, "own");
});

test("self-rotation keeps the presenting token's caps instead of resetting to the widest", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  const narrow = await callJson(env, "POST", "/api/bots/usr_agent_jet/tokens", {
    auth: jay,
    json: { name: "narrow", max_file_mb: 1, max_days: 2, allow_links: false, team_id: "team_fleet", expires_in_days: 5 }
  });
  assert.equal(narrow.status, 201, JSON.stringify(narrow.data));
  assert.deepEqual(
    [narrow.data.api_token.max_file_bytes, narrow.data.api_token.max_ttl_seconds, narrow.data.api_token.allow_links, narrow.data.api_token.team_id],
    [1024 * 1024, 2 * 86400, false, "team_fleet"]
  );
  const rotated = await callJson(env, "POST", "/api/agent/token", { auth: { ["token"]: narrow.data.token }, json: {} });
  assert.equal(rotated.status, 201, JSON.stringify(rotated.data));
  assert.deepEqual(
    [rotated.data.api_token.max_file_bytes, rotated.data.api_token.max_ttl_seconds, rotated.data.api_token.allow_links, rotated.data.api_token.team_id, rotated.data.api_token.expires_at],
    [1024 * 1024, 2 * 86400, false, "team_fleet", narrow.data.api_token.expires_at]
  );
  // Asking for a longer life still ends no later than the presenting token.
  const greedy = await callJson(env, "POST", "/api/agent/token", { auth: { ["token"]: narrow.data.token }, json: { expires_in_days: 365 } });
  assert.equal(greedy.status, 201, JSON.stringify(greedy.data));
  assert.equal(greedy.data.api_token.expires_at, narrow.data.api_token.expires_at);
});

test("fleet bot tokens under the fleet owner can post forever, renew forever, and create forever short links", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });
  const minted = await callJson(env, "POST", "/api/bots/usr_agent_codex/tokens", { auth: jay, json: { name: "codex-forever", limits_from: "manager" } });
  assert.equal(minted.status, 201);
  const token = (minted.data.token);

  // whoami shows forever_allowed is true and admin file caps
  const who = await rpcTool(env, { auth: { token } }, "fleetlink_whoami");
  assert.equal(who.data.limits.forever_allowed, true);
  assert.equal(who.data.limits.max_file_bytes, 1024 * 1024 * 1024);
  assert.equal(who.data.limits.max_file_days, null);
  assert.equal(who.data.limits.max_link_days, null);

  // MCP create share with days: "forever"
  const created = await rpcTool(env, { auth: { token } }, "fleetlink_create_share", { text: "forever bot note", slug: "codex-forever", days: "forever" });
  assert.equal(created.error, null);
  assert.equal(created.data.share.expires_at, null);

  // MCP create link with days: "forever"
  const link = await rpcTool(env, { auth: { token } }, "fleetlink_create_link", { url: "https://example.com/forever", slug: "forever-link", days: "forever" });
  assert.equal(link.error, null);
  assert.equal(link.data.share.expires_at, null);

  // Raw PUT with X-Expire-Days: forever
  const rawPut = await call(env, "PUT", "/put-forever/file.txt", { auth: { token }, body: "raw forever", headers: { "content-type": "text/plain", "x-expire-days": "forever" } });
  assert.equal(rawPut.status, 200);
  const detail = await callJson(env, "GET", "/api/shares/put-forever", { auth: { token } });
  assert.equal(detail.data.share.expires_at, null);

  // Renew an expiring share to forever via MCP fleetlink_renew_share
  const expiring = await rpcTool(env, { auth: { token } }, "fleetlink_create_share", { text: "temporary note", slug: "to-renew", days: 3 });
  assert.notEqual(expiring.data.share.expires_at, null);
  const renewed = await rpcTool(env, { auth: { token } }, "fleetlink_renew_share", { slug: "to-renew", days: "forever" });
  assert.equal(renewed.error, null);
  assert.equal(renewed.data.share.expires_at, null);

  // HTTP POST /api/shares/:slug/renew with days: "forever"
  const expiringHttp = await callJson(env, "POST", "/api/shares", { auth: { token }, json: { slug: "http-renew", days: 3 } });
  assert.notEqual(expiringHttp.data.share.expires_at, null);
  const renewedHttp = await callJson(env, "POST", "/api/shares/http-renew/renew", { auth: { token }, json: { days: "forever" } });
  assert.equal(renewedHttp.status, 200);
  assert.equal(renewedHttp.data.share.expires_at, null);
});

test("a bot's limit modes: legacy keeps the widest tier, account follows the manager live, manual caps the manager's allowance", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });

  // Existing bots default to legacy: the shipped widest tier, unchanged.
  const view = await callJson(env, "GET", "/api/bots", { auth: jay });
  assert.ok(view.data.bots.every((b) => b.limit_mode === "legacy" && b.limits === null));

  // Manual maxes: stored, shown, and enforced through the simple-tools path.
  const patched = await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limit_mode: "manual", limits: { max_file_days: 2, max_file_mb: 1 } } });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.bot.limit_mode, "manual");
  assert.deepEqual(patched.data.bot.limits, { max_file_days: 2, max_file_mb: 1 });
  // A partial update merges into the stored caps instead of dropping the rest;  an explicit null deletes one.
  const merged = await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limit_mode: "manual", limits: { max_link_days: 30 } } });
  assert.deepEqual(merged.data.bot.limits, { max_file_days: 2, max_file_mb: 1, max_link_days: 30 });
  const deleted = await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limits: { max_file_mb: null, max_link_days: null } } });
  assert.deepEqual(deleted.data.bot.limits, { max_file_days: 2 });
  await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limits: { max_file_mb: 1 } } });
  const capped = await rpcTool(env, (await bot(env, "MA")), "fleetlink_create_share", { text: "x", slug: "ma-capped", days: 5 });
  assert.equal(capped.error, "File shares last at most 2 days.");
  const within = await rpcTool(env, (await bot(env, "MA")), "fleetlink_create_share", { text: "x", slug: "ma-within", days: 2 });
  assert.equal(within.error, null);
  const forever = await rpcTool(env, (await bot(env, "MA")), "fleetlink_create_share", { text: "x", slug: "ma-forever", days: "forever" });
  assert.equal(forever.error, "Only admins can make a share that never expires.");
  const who = await rpcTool(env, (await bot(env, "MA")), "fleetlink_whoami");
  assert.equal(who.data.limits.max_file_bytes, 1 * 1024 * 1024);
  assert.equal(who.data.limits.forever_allowed, false);

  // Manual caps also reach a bot's API tokens.
  await callJson(env, "PATCH", "/api/bots/usr_agent_codex", { auth: jay, json: { limit_mode: "manual", limits: { max_link_days: 10 } } });
  const tok = await callJson(env, "POST", "/api/bots/usr_agent_codex/tokens", { auth: jay, json: { name: "codex capped" } });
  const link = await callJson(env, "POST", "/api/links", { auth: { ["token"]: tok.data.token }, json: { url: "https://example.com", days: 30 } });
  assert.equal(link.status, 403);

  // A cap never widens past the manager's own allowance.  Jay, as fleet owner, is an
  // admin, so MA's base is the admin tier and the 9999 MB cap cannot raise it.
  await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limit_mode: "manual", limits: { max_file_mb: 9999 } } });
  assert.equal((await rpcTool(env, (await bot(env, "MA")), "fleetlink_whoami")).data.limits.max_file_bytes, 1024 * 1024 * 1024);

  // Account mode tracks the manager live.  Pat is a regular person with their own bot:
  const pat = await signUp(env, "Pat", { email: "pat@example.com" });
  // Limits, not sharing:  Pat's bot is in no team, so opt out of the team-only default.
  await callJson(env, "PATCH", "/api/me", { auth: pat, json: { bot_team_only: false } });
  const patBot = (await callJson(env, "POST", "/api/bots", { auth: pat, json: { seat: "pat-acct" } })).data.bot;
  const setMode = (mode) => callJson(env, "PATCH", `/api/bots/${patBot.id}`, { auth: pat, json: { limit_mode: mode } });
  await setMode("account");
  const whoPat = async () => (await rpcTool(env, (await bot(env, "PAT-ACCT")), "fleetlink_whoami")).data.limits;
  assert.deepEqual([(await whoPat()).max_file_bytes, (await whoPat()).follows], [100 * 1024 * 1024, "manager"]);
  assert.equal((await rpcTool(env, (await bot(env, "PAT-ACCT")), "fleetlink_create_share", { text: "x", slug: "pat-acct-f", days: "forever" })).error, "Only admins can make a share that never expires.");
  // ...the manager becomes an admin and the bot widens on its next request, with no new token:
  await callJson(env, "PATCH", `/api/admin/users/${pat.user.id}`, { auth: { operator: true }, json: { role: "admin" } });
  assert.equal((await whoPat()).max_file_bytes, 1024 * 1024 * 1024);
  assert.equal((await rpcTool(env, (await bot(env, "PAT-ACCT")), "fleetlink_create_share", { text: "x", slug: "pat-acct", days: "forever" })).error, null);
  // ...and a disabled manager means the standard person's limits, never wider:
  await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(pat.user.id).run();
  assert.equal((await whoPat()).max_file_bytes, 100 * 1024 * 1024);
  await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(pat.user.id).run();

  // Back to legacy:  the widest tier again, caps cleared.
  const back = await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: jay, json: { limit_mode: "legacy" } });
  assert.equal(back.data.bot.limit_mode, "legacy");
  assert.equal(back.data.bot.limits, null);
  const who3 = await rpcTool(env, (await bot(env, "MA")), "fleetlink_whoami");
  assert.equal(who3.data.limits.max_file_bytes, 1024 * 1024 * 1024);
  assert.equal(who3.data.limits.forever_allowed, true);

  // A stranger cannot set another account's bot limits.
  const eve = await signUp(env, "Eve", { email: "eve2@example.com" });
  assert.equal((await callJson(env, "PATCH", "/api/bots/usr_agent_ma", { auth: eve, json: { limit_mode: "manual" } })).status, 404);
});

test("an 'inherit' bot tracks its manager's account-wide default live, explicit modes win, and a missing manager fails closed", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });

  const pat = await signUp(env, "Pat", { email: "pat@example.com" });
  // Limits, not sharing:  Pat's bot is in no team, so opt out of the team-only default.
  await callJson(env, "PATCH", "/api/me", { auth: pat, json: { bot_team_only: false } });
  const patBot = (await callJson(env, "POST", "/api/bots", { auth: pat, json: { seat: "pat-inh" } })).data.bot;
  // The API surface for 'inherit' and account defaults lands with the UI stage;
  // these tests set the columns directly to pin the resolution layer.
  const setBotMode = (id, mode) => env.DB.prepare("UPDATE users SET agent_limit_mode = ?, agent_inherits_defaults = ? WHERE id = ?").bind(mode === "inherit" ? "legacy" : mode, mode === "inherit" ? 1 : 0, id).run();
  const setDefault = (id, mode, caps = null) => env.DB.prepare("UPDATE users SET bot_default_mode = ?, bot_default_limits = ? WHERE id = ?").bind(mode, caps, id).run();
  const whoPat = async () => (await rpcTool(env, (await bot(env, "PAT-INH")), "fleetlink_whoami")).data.limits;

  await setBotMode(patBot.id, "inherit");

  // Manager default 'legacy' is an explicit policy choice:  the widest tier.
  await setDefault(pat.user.id, "legacy");
  assert.equal((await whoPat()).max_file_bytes, 1024 * 1024 * 1024);

  // Changing the default to 'account' reaches the bot on its next request.
  await setDefault(pat.user.id, "account");
  assert.deepEqual([(await whoPat()).max_file_bytes, (await whoPat()).follows], [100 * 1024 * 1024, "manager"]);
  assert.equal((await rpcTool(env, (await bot(env, "PAT-INH")), "fleetlink_create_share", { text: "x", slug: "inh-f", days: "forever" })).error, "Only admins can make a share that never expires.");

  // Changing it to 'manual' clamps with the manager's stored default caps.
  await setDefault(pat.user.id, "manual", JSON.stringify({ max_file_mb: 2 }));
  assert.equal((await whoPat()).max_file_bytes, 2 * 1024 * 1024);
  assert.equal((await whoPat()).forever_allowed, false);

  // And back:  every mutation is picked up live, with no new token.
  await setDefault(pat.user.id, "account");
  assert.equal((await whoPat()).max_file_bytes, 100 * 1024 * 1024);

  // A disabled manager fails CLOSED for an inherit bot:  standard limits, never widest.
  await env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(pat.user.id).run();
  assert.equal((await whoPat()).max_file_bytes, 100 * 1024 * 1024);
  await env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(pat.user.id).run();

  // A missing manager also fails closed, for inherit AND for manual.
  await env.DB.prepare("UPDATE users SET manager_id = NULL WHERE id = ?").bind(patBot.id).run();
  assert.equal((await whoPat()).max_file_bytes, 100 * 1024 * 1024);
  await setBotMode(patBot.id, "manual");
  await env.DB.prepare("UPDATE users SET agent_limits = ? WHERE id = ?").bind(JSON.stringify({ max_file_mb: 500 }), patBot.id).run();
  assert.equal((await whoPat()).max_file_bytes, 100 * 1024 * 1024); // standard base; the 500 MB cap cannot widen it

  // Explicit per-bot modes and 'legacy' bots are untouched by the manager's default.
  // Jay sets a tight default;  MA (legacy) and an explicit-account bot ignore it.
  await setDefault(jay.user.id, "manual", JSON.stringify({ max_file_mb: 1 }));
  const whoMA = await rpcTool(env, (await bot(env, "MA")), "fleetlink_whoami");
  assert.equal(whoMA.data.limits.max_file_bytes, 1024 * 1024 * 1024); // legacy: unchanged widest
  assert.equal(whoMA.data.limits.forever_allowed, true);
});

test("the account-wide bot default:  set on /api/me, exposed there, and new bots start on 'inherit'", async () => {
  const { env, jay } = await fleet();
  const me0 = await callJson(env, "GET", "/api/me", { auth: jay });
  assert.deepEqual(me0.data.bot_defaults, { mode: "legacy", limits: null, team_only: true });

  const set = await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_default_mode: "manual", bot_default_limits: { max_file_mb: 5 } } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.data.bot_defaults, { mode: "manual", limits: { max_file_mb: 5 }, team_only: true });

  // A bad mode is rejected;  leaving manual clears the stored caps.
  assert.equal((await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_default_mode: "inherit" } })).status, 400);
  const back = await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_default_mode: "account" } });
  assert.deepEqual(back.data.bot_defaults, { mode: "account", limits: null, team_only: true });

  // A bot added through the API starts on 'inherit';  the seeded fleet bots stay 'legacy'.
  const made = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "fresh-inh" } });
  assert.equal(made.data.bot.limit_mode, "inherit");
  const list = await callJson(env, "GET", "/api/bots", { auth: jay });
  assert.ok(list.data.bots.filter((b) => b.seat !== "FRESH-INH").every((b) => b.limit_mode === "legacy"));
});

test("migration order v8 -> v9 applies cleanly and pre-existing rows are unchanged", async () => {
  const { env, jay } = await fleet();
  await callJson(env, "GET", "/api/me", { auth: jay });

  // v8 (agent limit mode/caps) and v9 (account-wide bot default) both applied, in order.
  const versions = (await env.DB.prepare("SELECT version FROM schema_migrations WHERE version >= 8 ORDER BY version").all()).results.map((r) => r.version);
  assert.deepEqual(versions.slice(0, 2), [8, 9]);

  // Every pre-existing fleet bot keeps the explicit legacy policy;  no person
  // gains a non-legacy default silently.
  const bots = (await env.DB.prepare("SELECT agent_limit_mode FROM users WHERE kind = 'agent'").all()).results;
  assert.ok(bots.length >= 36);
  assert.ok(bots.every((r) => r.agent_limit_mode === "legacy"));
  const people = (await env.DB.prepare("SELECT bot_default_mode FROM users WHERE kind = 'person'").all()).results;
  assert.ok(people.every((r) => r.bot_default_mode === "legacy"));

  // A row inserted the old way (no new columns named) still resolves as legacy,
  // so data written before this stage behaves exactly as before it.
  await env.DB.prepare("INSERT INTO users (id, display_name, role, status, is_system, kind, agent_seat, manager_id, created_at, updated_at) VALUES ('usr_agent_oldrow', 'OLDROW (bot)', 'user', 'active', 0, 'agent', 'OLDROW', ?, 1, 1)").bind(jay.user.id).run();
  const who = await rpcTool(env, (await bot(env, "OLDROW")), "fleetlink_whoami");
  assert.equal(who.data.limits.max_file_bytes, 1024 * 1024 * 1024);
  assert.equal(who.data.limits.forever_allowed, true);
});
 test("limits null clears all caps while omitted limits preserves them", async () => {
 const {env,jay}=await fleet(); await callJson(env,"GET","/api/me",{auth:jay});
 const set=(json)=>callJson(env,"PATCH","/api/bots/usr_agent_ma",{auth:jay,json});
 await set({limit_mode:"manual",limits:{max_file_mb:2,max_file_days:3}});
 assert.deepEqual((await set({display_name:"MA renamed"})).data.bot.limits,{max_file_mb:2,max_file_days:3});
 assert.equal((await set({limits:null})).data.bot.limits,null);
 });

test('default cap PATCH validates policy, merges partial caps, and supports clear-all',async()=>{
 const {env,jay}=await fleet();
 const patch=json=>callJson(env,'PATCH','/api/me',{auth:jay,json});
 assert.equal((await patch({bot_default_limits:{max_file_mb:2}})).status,400);
 await patch({bot_default_mode:'manual',bot_default_limits:{max_file_mb:2,max_file_days:3}});
 assert.deepEqual((await patch({bot_default_limits:{max_file_mb:4}})).data.bot_defaults.limits,{max_file_mb:4,max_file_days:3});
 assert.equal((await patch({bot_default_limits:null})).data.bot_defaults.limits,null);
 await patch({bot_default_mode:'account'});
 assert.equal((await patch({bot_default_mode:'account',bot_default_limits:{max_file_mb:2}})).status,400);
});

test('inherited default changes do not alter explicit account/manual or legacy; disabled manager stays restricted',async()=>{
 const env=await makeEnv();
 const pat=await signUp(env,'Policy manager');
 const create=async seat=>(await callJson(env,'POST','/api/bots',{auth:pat,json:{seat}})).data.bot;
 const a=await create('explicit-acct'),m=await create('explicit-cap'),l=await create('explicit-old'),i=await create('inherited');
 for(const [b,mode,limits] of [[a,'account',undefined],[m,'manual',{max_file_mb:4}],[l,'legacy',undefined]]) await callJson(env,'PATCH','/api/bots/'+b.id,{auth:pat,json:{limit_mode:mode,limits}});
 const cap=async seat=>(await rpcTool(env,(await bot(env, seat)),'fleetlink_whoami')).data.limits.max_file_bytes;
 for(const mode of ['manual','account','legacy']) {
  await callJson(env,'PATCH','/api/me',{auth:pat,json:{bot_default_mode:mode,...(mode==='manual'?{bot_default_limits:{max_file_mb:1}}:{})}});
  assert.equal(await cap('EXPLICIT-ACCT'),100*1024*1024);
  assert.equal(await cap('EXPLICIT-CAP'),4*1024*1024);
  assert.equal(await cap('EXPLICIT-OLD'),1024*1024*1024);
  assert.equal(await cap('INHERITED'),(mode==='manual'?1:mode==='account'?100:1024)*1024*1024);
 }
 await env.DB.prepare("UPDATE users SET status='disabled' WHERE id=?").bind(pat.user.id).run();
 assert.equal(await cap('INHERITED'),100*1024*1024);
 assert.equal(await cap('EXPLICIT-CAP'),4*1024*1024);
});

test('non-manual bot rejects caps rather than silently discarding them',async()=>{
 const {env,jay}=await fleet();await callJson(env,'GET','/api/me',{auth:jay});
 assert.equal((await callJson(env,'PATCH','/api/bots/usr_agent_ma',{auth:jay,json:{limit_mode:'account',limits:{max_file_mb:1}}})).status,400);
});

test('bot PATCH sanitizes an invalid stored mode before clearing limits',async()=>{
 const {env,jay}=await fleet();
 await callJson(env,'GET','/api/me',{auth:jay});
 // Simulate a legacy/corrupted row outside the normal validated write path.
 await env.DB.prepare('PRAGMA ignore_check_constraints = ON').run();
 await env.DB.prepare("UPDATE users SET agent_limit_mode='invalid', agent_inherits_defaults=0 WHERE id='usr_agent_ma'").run();
 await env.DB.prepare('PRAGMA ignore_check_constraints = OFF').run();
 const result=await callJson(env,'PATCH','/api/bots/usr_agent_ma',{auth:jay,json:{limits:null}});
 assert.equal(result.status,200);
 assert.equal(result.data.bot.limit_mode,'legacy');
 const row=await env.DB.prepare("SELECT agent_limit_mode FROM users WHERE id='usr_agent_ma'").first();
 assert.equal(row.agent_limit_mode,'legacy');
});

test("adding a bot with first_token mints the token atomically, following the manager default", async () => {
  const { env, jay } = await fleet();

  // Legacy default: the token keeps the bot's own widest limits.
  const legacy = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-LEGACY", first_token: true } });
  assert.equal(legacy.status, 201);
  assert.match(legacy.data.made.token, /^fla_/);
  assert.equal(legacy.data.token_follows, false);
  const legacyTokens = await callJson(env, "GET", `/api/bots/${legacy.data.bot.id}/tokens`, { auth: jay });
  assert.equal(legacyTokens.data.tokens.length, 1);
  assert.deepEqual([legacyTokens.data.tokens[0].name, legacyTokens.data.tokens[0].limits_from], ["FT-LEGACY token", "own"]);

  // Account default: the token follows the manager's limits as they change.
  await callJson(env, "PATCH", "/api/me", { auth: jay, json: { bot_default_mode: "account" } });
  const acct = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-ACCT", first_token: true } });
  assert.equal(acct.status, 201);
  assert.equal(acct.data.token_follows, true);
  const acctTokens = await callJson(env, "GET", `/api/bots/${acct.data.bot.id}/tokens`, { auth: jay });
  assert.equal(acctTokens.data.tokens[0].limits_from, "manager");

  // Without the flag nothing is minted, exactly as before.
  const plain = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-PLAIN" } });
  assert.equal(plain.status, 201);
  assert.equal(plain.data.made, undefined);
  const plainTokens = await callJson(env, "GET", `/api/bots/${plain.data.bot.id}/tokens`, { auth: jay });
  assert.equal(plainTokens.data.tokens.length, 0);
});

/** Route the worker with a database that fails statements matching any needle. */
function envWithFailing(env, ...needles) {
  const bomb = () => Promise.reject(new Error("injected failure"));
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop !== "prepare") return Reflect.get(target, prop);
      return (sql, ...args) => {
        const stmt = target.prepare(sql, ...args);
        if (!needles.some((needle) => String(sql).includes(needle))) return stmt;
        return new Proxy(stmt, {
          get(st, p) {
            if (p === "bind") return () => new Proxy(st, {
              get(s2, p2) { return ["run", "first", "all", "raw"].includes(p2) ? bomb : Reflect.get(s2, p2); }
            });
            return ["run", "first", "all", "raw"].includes(p) ? bomb : Reflect.get(st, p);
          }
        });
      };
    }
  });
  return new Proxy(env, { get(t, p) { return p === "DB" ? db : t[p]; } });
}

async function rollbackResidue(env, id) {
  return {
    bot: await env.DB.prepare(`SELECT id FROM users WHERE id = '${id}'`).first(),
    seat: await env.DB.prepare(`SELECT user_id FROM team_members WHERE team_id = 'team_fleet' AND user_id = '${id}'`).first(),
    tokens: (await env.DB.prepare(`SELECT id FROM api_tokens WHERE user_id = '${id}'`).all()).results.length,
    audits: (await env.DB.prepare(`SELECT action FROM audit_events WHERE target = '${id}' ORDER BY rowid`).all()).results.map((r) => r.action)
  };
}

test("a mint that fails before writing keeps nothing, and the seat stays reusable", async () => {
  const { env, jay } = await fleet();
  const res = await callJson(envWithFailing(env, "INSERT INTO api_tokens"), "POST", "/api/bots", { auth: jay, json: { seat: "FT-ROLLBACK", first_token: true } });
  assert.equal(res.status, 500);
  assert.match(res.data.error, /Adding the bot failed/);
  assert.equal(res.data.error.includes("injected"), false);
  assert.deepEqual(await rollbackResidue(env, "usr_agent_ft_rollback"), { bot: null, seat: null, tokens: 0, audits: ["bot.create", "bot.create.abort"] });

  const retry = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-ROLLBACK", first_token: true } });
  assert.equal(retry.status, 201);
  assert.match(retry.data.made.token, /^fla_/);
});

test("a mint that fails after writing the token removes it with the bot", async () => {
  const { env, jay } = await fleet();
  // createToken reads the row back after inserting it;  failing that read is
  // a failure after the token write committed.
  const res = await callJson(envWithFailing(env, "SELECT t.*, tm.name AS team_name FROM api_tokens"), "POST", "/api/bots", { auth: jay, json: { seat: "FT-AFTER", first_token: true } });
  assert.equal(res.status, 500);
  assert.match(res.data.error, /Adding the bot failed/);
  assert.equal(res.data.error.includes("injected"), false);
  assert.deepEqual(await rollbackResidue(env, "usr_agent_ft_after"), { bot: null, seat: null, tokens: 0, audits: ["bot.create", "bot.create.abort"] });
});

test("a failing cleanup reports a sanitized error and leaves the residue named", async () => {
  const { env, jay } = await fleet();
  // Fail the mint after its token write and the compensating delete batch:
  // the route must report a generic error instead of masking or leaking, and
  // the rolled-back batch leaves every row it was meant to remove.
  const res = await callJson(envWithFailing(env, "SELECT t.*, tm.name AS team_name FROM api_tokens", "DELETE FROM api_tokens"), "POST", "/api/bots", { auth: jay, json: { seat: "FT-RESIDUE", first_token: true } });
  assert.equal(res.status, 500);
  // The client learns the state and the seat, never raw database details.
  assert.match(res.data.error, /cleaning it up failed too; the seat FT-RESIDUE may need manual removal/);
  assert.equal(res.data.error.includes("injected"), false);
  // The compensation stopped at the failing delete:  the token went in, the
  // bot and its Fleet seat remain, and the failed abort is audited.
  const residue = await rollbackResidue(env, "usr_agent_ft_residue");
  assert.equal(residue.tokens, 1);
  assert.ok(residue.bot && residue.seat);
  assert.deepEqual(residue.audits, ["bot.create", "bot.create.abort_failed"]);
});

test("deleting a bot kills its credentials and hides it, and its shares transfer to its manager alive", async () => {
  const { env, jay } = await fleet();
  const made = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-DELETE", first_token: true } });
  assert.equal(made.status, 201);
  const id = "usr_agent_ft_delete";
  const token = (made.data.made.token);

  // The bot owns a live share in the Fleet team.
  const ts = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO shares (id, slug, owner_id, team_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'team_fleet', 'files', ?, ?)")
    .bind("share_ft_delete", "ft-delete-doc", id, ts, ts).run();

  // The confirmation must name the seat.
  const wrong = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-WRONG" } });
  assert.equal(wrong.status, 400);
  const missing = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: {} });
  assert.equal(missing.status, 400);

  // The share serves before the delete.
  const before = await callJson(env, "GET", "/ft-delete-doc?manifest=1", { auth: jay });
  assert.equal(before.status, 200);

  const res = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-DELETE" } });
  assert.equal(res.status, 200);
  assert.equal(res.data.deleted, true);
  assert.equal(res.data.shares_transferred, 1);

  // Credentials, sessions, and the Fleet seat are gone; the row is a tombstone.
  const row = await env.DB.prepare("SELECT status, display_name, email FROM users WHERE id = ?").bind(id).first();
  assert.equal(row.status, "deleted");
  assert.equal(row.email, null);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?").bind(id).first()).n, 0);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM team_members WHERE user_id = ?").bind(id).first()).n, 0);

  // The minted token dies with the bot.
  const me = await callJson(env, "GET", "/api/me", { auth: { token } });
  assert.equal(me.status, 401);

  // The share moves to the manager with its own lifetime, so it keeps
  // serving - a tombstoned owner would 404 it for everyone (serve.mjs).
  const share = await env.DB.prepare("SELECT owner_id, team_id, expires_at FROM shares WHERE id = 'share_ft_delete'").first();
  assert.equal(share.owner_id, jay.user.id);
  assert.equal(share.team_id, "team_fleet");
  assert.equal(share.expires_at, null);
  const after = await callJson(env, "GET", "/ft-delete-doc?manifest=1", { auth: jay });
  assert.equal(after.status, 200);
  const anon = await callJson(env, "GET", "/ft-delete-doc?manifest=1");
  assert.equal(anon.status, 200);

  // The bot is hidden from the list, and a second delete finds nothing.
  const list = await callJson(env, "GET", "/api/bots", { auth: jay });
  assert.equal(list.data.bots.some((b) => b.seat === "FT-DELETE"), false);
  const again = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-DELETE" } });
  assert.equal(again.status, 404);

  const actions = (await env.DB.prepare("SELECT action FROM audit_events WHERE target = ? ORDER BY rowid").bind(id).all()).results.map((r) => r.action);
  assert.deepEqual(actions, ["bot.create", "bot.token.create", "bot.delete"]);
});

test("a deleted bot's shares transfer across every team, with attribution intact", async () => {
  const { env, jay } = await fleet();
  const made = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-MULTI", first_token: true } });
  assert.equal(made.status, 201);
  const id = "usr_agent_ft_multi";
  const ts = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO teams (id, name, created_at, updated_at) VALUES ('team_second', 'Second', ?, ?)").bind(ts, ts).run();
  await env.DB.prepare("INSERT INTO team_members (team_id, user_id, role, created_at) VALUES ('team_second', ?, 'member', ?)").bind(id, ts).run();
  for (const [sid, slug, team] of [["sh_m1", "ft-multi-one", "team_fleet"], ["sh_m2", "ft-multi-two", "team_second"], ["sh_m3", "ft-multi-three", null]]) {
    await env.DB.prepare("INSERT INTO shares (id, slug, owner_id, team_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, 'files', ?, ?)")
      .bind(sid, slug, id, team, ts, ts).run();
  }

  const res = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-MULTI" } });
  assert.equal(res.status, 200);
  assert.equal(res.data.shares_transferred, 3);
  const rows = (await env.DB.prepare("SELECT owner_id, team_id FROM shares WHERE id IN ('sh_m1','sh_m2','sh_m3') ORDER BY id").all()).results;
  assert.ok(rows.every((r) => r.owner_id === jay.user.id), "every share moves to the manager");
  assert.deepEqual(rows.map((r) => r.team_id), ["team_fleet", "team_second", null], "team attribution and personal shares are untouched");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM team_members WHERE user_id = ?").bind(id).first()).n, 0, "both memberships end");
});

test("a deleted bot with an inactive or missing manager transfers to the person deleting", async () => {
  const { env, jay } = await fleet();
  const other = await signUp(env, "Other Manager");
  const made = await callJson(env, "POST", "/api/bots", { auth: other, json: { seat: "FT-ORPHAN", first_token: true } });
  assert.equal(made.status, 201);
  const id = "usr_agent_ft_orphan";
  const ts = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO shares (id, slug, owner_id, kind, created_at, updated_at) VALUES ('sh_orphan', 'ft-orphan-doc', ?, 'files', ?, ?)").bind(id, ts, ts).run();

  // The manager closes their account; the bot and its share outlive it.
  const closed = await callJson(env, "DELETE", "/api/me", { auth: other, json: { confirm: "delete my account" } });
  assert.equal(closed.status, 200);

  // The fleet owner (site admin) deletes the orphaned bot.
  const res = await callJson(env, "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-ORPHAN" } });
  assert.equal(res.status, 200);
  const share = await env.DB.prepare("SELECT owner_id FROM shares WHERE id = 'sh_orphan'").first();
  assert.equal(share.owner_id, jay.user.id, "an inactive manager cannot inherit: the deleting admin does");
  const served = await callJson(env, "GET", "/ft-orphan-doc?manifest=1");
  assert.equal(served.status, 200, "the link survives under the living owner");
});

test("a failing delete batch keeps the bot, its credentials, and its shares untouched", async () => {
  const { env, jay } = await fleet();
  const made = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-DELFAIL", first_token: true } });
  assert.equal(made.status, 201);
  const id = "usr_agent_ft_delfail";
  const token = (made.data.made.token);
  const ts = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO shares (id, slug, owner_id, kind, created_at, updated_at) VALUES ('sh_df', 'ft-delfail-doc', ?, 'files', ?, ?)").bind(id, ts, ts).run();

  const res = await callJson(envWithFailing(env, "UPDATE shares SET owner_id"), "DELETE", `/api/bots/${id}`, { auth: jay, json: { confirm: "delete FT-DELFAIL" } });
  assert.equal(res.status, 500);
  assert.match(res.data.error, /Deleting the bot failed/);
  assert.equal(res.data.error.includes("injected"), false);

  // The batch rolled back:  nothing about the bot changed.
  const row = await env.DB.prepare("SELECT status FROM users WHERE id = ?").bind(id).first();
  assert.equal(row.status, "active");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?").bind(id).first()).n, 1);
  assert.equal((await env.DB.prepare("SELECT owner_id FROM shares WHERE id = 'sh_df'").first()).owner_id, id);
  const me = await callJson(env, "GET", "/api/me", { auth: { token } });
  assert.equal(me.status, 200, "the bot's token still works");
});

test("bot list batches distinct manager statuses instead of one lookup per bot", async () => {
  const { env, jay } = await fleet();
  const sql = [];
  const db = Object.create(env.DB);
  db.prepare = (query) => { sql.push(query); return env.DB.prepare(query); };
  const result = await callJson({ ...env, DB: db }, "GET", "/api/bots", { auth: jay });
  assert.equal(result.status, 200);
  assert.ok(result.data.bots.length >= 30);
  assert.ok(result.data.bots.every(b => b.manager_status === "active"));
  assert.equal(sql.filter(q => /^SELECT id, status FROM users WHERE id IN/.test(q)).length, 1);
  assert.equal(sql.filter(q => q === "SELECT status FROM users WHERE id = ?").length, 0);
});

test("unknown share modes and invalid transfer destinations fail before account mutation", async () => {
  const { closeAccount } = await import("../worker/lib/users.mjs");
  const { env, jay } = await fleet();
  const id = "usr_agent_ft_invalid";
  await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-INVALID" } });
  for (const options of [{ shares: "typo" }, { shares: "transfer" }, { shares: "transfer", transferTo: id }, { shares: "transfer", transferTo: "missing" }]) {
    await assert.rejects(closeAccount(env, id, jay.user.id, options));
    assert.equal((await env.DB.prepare("SELECT status FROM users WHERE id = ?").bind(id).first()).status, "active");
  }
});

test("concurrent closure loser returns false and cannot move winner shares or duplicate audit", async () => {
  const { closeAccount } = await import("../worker/lib/users.mjs");
  const { env, jay } = await fleet();
  const created = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-RACE" } });
  const id = created.data.bot.id;
  const original = env.DB.batch.bind(env.DB);
  let blocked, release;
  const entered = new Promise(resolve => { blocked = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let first = true;
  const db = Object.create(env.DB);
  db.batch = async statements => {
    if (first && statements.some(s => s.sql.includes("UPDATE users SET status = 'deleted'"))) {
      first = false; blocked(); await gate;
    }
    return original(statements);
  };
  const loser = closeAccount({ ...env, DB: db }, id, jay.user.id, { action: "race.delete" });
  await entered;
  assert.equal(await closeAccount(env, id, jay.user.id, { action: "race.delete" }), true);
  release();
  assert.equal(await loser, false);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'race.delete'").first()).n, 1);
});

test("transfer fences a destination deleted after validation and leaves source and shares intact", async () => {
  const { closeAccount } = await import("../worker/lib/users.mjs");
  const { env, jay } = await fleet();
  const created = await callJson(env, "POST", "/api/bots", { auth: jay, json: { seat: "FT-TARGET-RACE" } });
  const id = created.data.bot.id;
  await env.DB.prepare("INSERT INTO api_tokens (id,user_id,name,token_hash,token_prefix,created_at) VALUES ('race-token',?,'old','hash-race','fla_test',1)").bind(id).run();
  await env.DB.prepare("INSERT INTO shares (id,slug,kind,title,owner_id,created_at,updated_at) VALUES ('race-share','race-share','link','work',?,1,1)").bind(id).run();
  const original = env.DB.batch.bind(env.DB);
  const db = Object.create(env.DB);
  let intercepted = false;
  db.batch = async statements => {
    if (!intercepted && statements.some(s => s.sql.includes("UPDATE users SET status = 'deleted'"))) {
      intercepted = true;
      await env.DB.prepare("UPDATE users SET status='deleted' WHERE id=?").bind(jay.user.id).run();
    }
    return original(statements);
  };
  assert.equal(await closeAccount({ ...env, DB: db }, id, jay.user.id, { shares: "transfer", transferTo: jay.user.id, action: "target-race.delete" }), false);
  assert.equal((await env.DB.prepare("SELECT status FROM users WHERE id=?").bind(id).first()).status,"active");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id=?").bind(id).first()).n,1);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='target-race.delete'").first()).n,0);
  assert.equal((await env.DB.prepare("SELECT owner_id FROM shares WHERE id='race-share'").first()).owner_id,id);
});
