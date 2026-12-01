import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { call, callJson, createToken, makeEnv, OWNER_SESSION, OWNER_TOKEN, signUp } from "./helpers/harness.mjs";
import { serve } from "./helpers/server.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const cli = join(repo, "cli/fleet-share");

function run(args, { cwd, env = {}, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn("python3", [cli, ...args], {
      cwd,
      env: { PATH: process.env.PATH, HOME: env.HOME || tmpdir(), LANG: "C.UTF-8", ...env },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input || "");
  });
}

async function fixture() {
  const env = await makeEnv();
  const server = await serve(env);
  // Seed the harness admin person (usr_test_owner) so the CLI can act as them
  // with their own session or token, the post-retirement break-glass shape.
  await callJson(env, "GET", "/api/me", { auth: { operator: true } });
  const ada = await signUp(env, "Ada", { email: "ada@example.com" });
  const bob = await signUp(env, "Bob");
  const home = mkdtempSync(join(tmpdir(), "fl-cli-"));
  const work = join(home, "work");
  mkdirSync(join(work, "docs/sub"), { recursive: true });
  writeFileSync(join(work, "notes.md"), "# Notes\n");
  writeFileSync(join(work, "docs/a.md"), "# a\n");
  writeFileSync(join(work, "docs/sub/b.txt"), "b\n");
  const adaToken = await createToken(env, ada, { name: "cli" });
  const bobToken = await createToken(env, bob, { name: "cli" });
  const base = { HOME: home, FLEETLINK_DOMAIN: server.url };
  return { env, server, ada, bob, home, work, adaToken, bobToken, base, ownerSession: OWNER_SESSION, ownerToken: OWNER_TOKEN, done: async () => { await server.close(); rmSync(home, { recursive: true, force: true }); } };
}

test("the CLI uploads files and folders as one owned share and prints every link", async () => {
  const f = await fixture();
  try {
    const up = await run(["notes.md", "docs", "--days", "2", "--title", "Bundle"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /Shared 3 files as https:\/\/fleetlink\.online\/[a-z0-9]{16}/);
    const slug = /fleetlink\.online\/([a-z0-9]{16})/.exec(up.stdout)[1];
    assert.match(up.stdout, new RegExp(`- https://fleetlink\\.online/${slug}/docs/sub/b\\.txt`));
    assert.match(up.stdout, new RegExp(`- https://fleetlink\\.online/${slug}/notes\\.md`));
    const detail = await callJson(f.env, "GET", `/api/shares/${slug}`, { auth: f.ada });
    assert.equal(detail.data.share.title, "Bundle");
    assert.equal(detail.data.share.owner.id, f.ada.user.id);
    assert.deepEqual(detail.data.share.files.map((x) => x.path), ["docs/a.md", "docs/sub/b.txt", "notes.md"]);
    assert.equal(detail.data.share.files[2].content_type, "text/markdown; charset=utf-8");

    const json = await run(["list", "--json"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(JSON.parse(json.stdout).shares[0].slug, slug);
    const bobList = await run(["list"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.bobToken } });
    assert.match(bobList.stdout, /No live shares/);
    const bobDelete = await run(["delete", slug, "-y"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.bobToken } });
    assert.equal(bobDelete.status, 1);
    assert.match(bobDelete.stderr, /Share not found\. \(HTTP 404\)/);

    const named = await run(["--slug", "my-notes", "notes.md"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(named.status, 0, named.stderr);
    // Uploading to the same name again adds to the share you own.
    const again = await run(["--slug", "my-notes", "docs/a.md"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(again.status, 0, again.stderr);
    const info = await run(["info", "my-notes"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(info.stdout, /my-notes\/a\.md/);
    assert.match(info.stdout, /my-notes\/notes\.md/);
    const taken = await run(["--slug", "my-notes", "notes.md"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.bobToken } });
    assert.equal(taken.status, 1);
    assert.match(taken.stderr, /already taken/);

    const link = await run(["link", "https://example.com/docs", "--slug", "ex-docs"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(link.stdout, /https:\/\/fleetlink\.online\/ex-docs -> https:\/\/example\.com\/docs/);
    const renew = await run(["renew", "ex-docs"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(renew.stdout, /ex-docs now expires/);
    const del = await run(["rm", "ex-docs", "-y"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(del.stdout, /Deleted ex-docs/);
    const whoami = await run(["whoami"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(whoami.stdout, /^Ada \(user\) <ada@example\.com>/);
    assert.match(whoami.stdout, /Signed in with: token/);
    for (const out of [up, json, named, info, link, whoami]) assert.equal(out.stdout.includes(f.adaToken), false);
  } finally {
    await f.done();
  }
});

test("the CLI chunks a file over the edge cap into multipart parts", async () => {
  const f = await fixture();
  try {
    const size = 65 * 1024 * 1024 + 12345;
    writeFileSync(join(f.work, "big.bin"), Buffer.alloc(size, 7));
    const up = await run(["big.bin"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /Shared 1 file as https:\/\/fleetlink\.online\/[a-z0-9]{16}/);
    const slug = /fleetlink\.online\/([a-z0-9]{16})/.exec(up.stdout)[1];
    const detail = await callJson(f.env, "GET", `/api/shares/${slug}`, { auth: f.ada });
    assert.equal(detail.data.share.file_count, 1);
    assert.equal(detail.data.share.total_bytes, size);
    assert.equal(detail.data.share.files[0].path, "big.bin");
    const got = await call(f.env, "GET", `/${slug}/big.bin?raw=1`);
    assert.equal(got.status, 200);
    assert.equal(Number(got.headers.get("content-length")), size);
  } finally {
    await f.done();
  }
});

test("login saves the token with mode 0600, and auth sources follow their order", async () => {
  const f = await fixture();
  try {
    const none = await run(["list"], { cwd: f.work, env: f.base });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /Not signed in/);
    const bad = await run(["login"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: "nope" } });
    assert.match(bad.stderr, /does not look like/);
    const login = await run(["login"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.equal(login.status, 0, login.stderr);
    assert.match(login.stdout, /Signed in as Ada/);
    const saved = join(f.home, ".config/fleetlink/credentials");
    assert.equal(statSync(saved).mode & 0o777, 0o600);
    assert.equal(login.stdout.includes(f.adaToken), false);
    const viaSaved = await run(["whoami"], { cwd: f.work, env: f.base });
    assert.match(viaSaved.stdout, /^Ada/);
    // FLEETLINK_TOKEN wins over the saved login.
    const viaEnv = await run(["whoami"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.bobToken } });
    assert.match(viaEnv.stdout, /^Bob/);
    // An auth file in the working directory wins over the saved login too.
    writeFileSync(join(f.work, "fleet-link-auth.env"), `FLEETLINK_TOKEN="${f.bobToken}"\n`);
    assert.match((await run(["whoami"], { cwd: f.work, env: f.base })).stdout, /^Bob/);
    rmSync(join(f.work, "fleet-link-auth.env"));
    // AGENT_SECRET is the canonical auth-file name for the caller's own token.
    writeFileSync(join(f.work, "fleet-link-auth.env"), `AGENT_SECRET="${f.adaToken}"\n`);
    assert.match((await run(["whoami"], { cwd: f.work, env: f.base })).stdout, /^Ada/);
    rmSync(join(f.work, "fleet-link-auth.env"));
    // AGENT_SECRET in the environment works the same way.
    const viaAgentSecret = await run(["whoami"], { cwd: f.work, env: { ...f.base, ["AGENT" + "_SECRET"]: f.adaToken } });
    assert.match(viaAgentSecret.stdout, /^Ada/);
    // Padding inside a quoted auth-file value is stripped before use.
    writeFileSync(join(f.work, "fleet-link-auth.env"), `AGENT_SECRET="  ${f.adaToken}  "\n`);
    assert.match((await run(["whoami"], { cwd: f.work, env: f.base })).stdout, /^Ada/);
    rmSync(join(f.work, "fleet-link-auth.env"));
    // A saved credentials file may also carry the token as AGENT_SECRET.
    writeFileSync(saved, `AGENT_SECRET=${f.adaToken}\n`);
    assert.match((await run(["whoami"], { cwd: f.work, env: f.base })).stdout, /^Ada/);
    // Admin work runs on the admin person's own token:  there is no operator
    // secret and no --operator flag anymore.
    const op = await run(["whoami"], { cwd: f.work, env: { ...f.base, ["AGENT" + "_SECRET"]: f.ownerToken } });
    assert.match(op.stdout, /^Test Owner \(admin\)/);
    const out = await run(["logout"], { cwd: f.work, env: f.base });
    assert.match(out.stdout, /Removed/);
    // Login also accepts AGENT_SECRET from the environment.
    const agentLogin = await run(["login"], { cwd: f.work, env: { ...f.base, ["AGENT" + "_SECRET"]: f.bobToken } });
    assert.equal(agentLogin.status, 0, agentLogin.stderr);
    assert.match(agentLogin.stdout, /Signed in as Bob/);
    assert.match((await run(["whoami"], { cwd: f.work, env: f.base })).stdout, /^Bob/);
    const out2 = await run(["logout"], { cwd: f.work, env: f.base });
    assert.match(out2.stdout, /Removed/);
    // The shared-secret --agent mode is removed outright, not just refused.
    const agent = await run(["--agent", "notes.md"], { cwd: f.work, env: { ...f.base, FLEET_AGENT_SECRET: "x" } });
    assert.notEqual(agent.status, 0);
    assert.match(agent.stderr, /unrecognized arguments: --agent/);
  } finally {
    await f.done();
  }
});

test("tokens, teams, and admin commands", async () => {
  const f = await fixture();
  try {
    // Token management needs a person, so the CLI is refused with a token.
    const refused = await run(["tokens", "list"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(refused.stderr, /API tokens cannot manage the account/);
    // Person-scoped commands run on the admin person's own session.
    const op = { ...f.base, FLEETLINK_TOKEN: f.ownerSession };
    const created = await run(["tokens", "create", "publisher", "--max-days", "2"], { cwd: f.work, env: op });
    assert.equal(created.status, 0, created.stderr);
    const opToken = created.stdout.trim().split("\n").pop();
    assert.match(opToken, /^fla_[0-9a-f]{64}$/);
    const opList = await run(["tokens", "list"], { cwd: f.work, env: op });
    assert.match(opList.stdout, /publisher/);

    const team = await run(["teams", "create", "Field", "Ops", "--json"], { cwd: f.work, env: op });
    const teamId = JSON.parse(team.stdout).id;
    const add = await run(["teams", "add", teamId, "ada@example.com"], { cwd: f.work, env: op });
    assert.match(add.stdout, /Added ada@example\.com to Field Ops/);
    const adaTeams = await run(["teams", "list"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(adaTeams.stdout, /Field Ops {2}\(you: member/);

    const users = await run(["admin", "users"], { cwd: f.work, env: op });
    assert.match(users.stdout, /Ada/);
    const setRole = await run(["admin", "user", "set", f.bob.user.id, "--storage-gb", "1", "--token-quota", "4"], { cwd: f.work, env: op });
    assert.match(setRole.stdout, /Updated Bob/);
    const invite = await run(["admin", "invite", "--role", "admin", "--note", "for Grace"], { cwd: f.work, env: op });
    assert.match(invite.stdout, /Invite code \(not shown again\): [A-Z0-9-]{19}/);
    assert.match(invite.stdout, /Sign-up link: http:\/\/127\.0\.0\.1:\d+\/login\?invite=/);
    const settings = await run(["admin", "settings", "signup_mode=invite"], { cwd: f.work, env: op });
    assert.match(settings.stdout, /signup_mode = invite {2}\(saved\)/);
    const notAdmin = await run(["admin", "users"], { cwd: f.work, env: { ...f.base, FLEETLINK_TOKEN: f.adaToken } });
    assert.match(notAdmin.stderr, /Admins only\. \(HTTP 403\)/);
  } finally {
    await f.done();
  }
});

test("share, unshare, and upload-url move a share between personal and team and hand out curl URLs", async () => {
  const f = await fixture();
  try {
    const env = { ...f.base, FLEETLINK_TOKEN: f.adaToken };
    const team = (await callJson(f.env, "POST", "/api/teams", { auth: f.ada, json: { name: "Crew" } })).data.team;
    const up = await run(["notes.md", "--slug", "cli-wip"], { cwd: f.work, env });
    assert.equal(up.status, 0, up.stderr);
    assert.match((await run(["list"], { env })).stdout, /cli-wip .*\[personal\]/);

    const shared = await run(["share", "cli-wip", "--view"], { env });
    assert.equal(shared.status, 0, shared.stderr);
    assert.match(shared.stdout, /cli-wip is shared with team Crew \(view only\)\.  You still own it\./);
    const info = await run(["info", "cli-wip"], { env });
    assert.match(info.stdout, /Shared with: team Crew \(view only\)/);
    assert.match(info.stdout, /You can: manage/);
    assert.match((await run(["share", "cli-wip", "--team", team.id], { env })).stdout, /\(can edit\)/);

    const minted = await run(["upload-url", "cli-wip", "build/out.txt", "--max-mb", "1", "--json"], { env });
    assert.equal(minted.status, 0, minted.stderr);
    const upload = JSON.parse(minted.stdout);
    assert.match(upload.upload_url, /\/api\/uploads\/flu_[0-9a-f]{64}$/);
    const put = await fetch(upload.upload_url, { method: "PUT", body: "built\n" });
    assert.equal(put.status, 201);
    const detail = await callJson(f.env, "GET", "/api/shares/cli-wip", { auth: f.ada });
    assert.deepEqual(detail.data.share.files.map((x) => x.path), ["build/out.txt", "notes.md"]);

    const back = await run(["unshare", "cli-wip"], { env });
    assert.match(back.stdout, /cli-wip is personal again\./);
    // Bob is not in a team, so share needs a team and says how to make one.
    const none = await run(["share", "cli-wip"], { env: { ...f.base, FLEETLINK_TOKEN: f.bobToken } });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /not in a team/);
  } finally {
    await f.done();
  }
});

test("cat, add, rm-file, update, tools and tool give the CLI everything the MCP server has", async () => {
  const f = await fixture();
  try {
    const env = { ...f.base, FLEETLINK_TOKEN: f.adaToken };
    assert.equal((await run(["notes.md", "--slug", "cli-full"], { cwd: f.work, env })).status, 0);
    const cat = await run(["cat", "cli-full", "notes.md"], { env });
    assert.equal(cat.stdout, "# Notes\n");
    writeFileSync(join(f.work, "pic.bin"), Buffer.from([0, 1, 2, 255]));
    const added = await run(["add", "cli-full", "pic.bin", "--path", "img/pic.bin"], { cwd: f.work, env });
    assert.equal(added.status, 0, added.stderr);
    const saved = join(f.home, "out.bin");
    assert.equal((await run(["cat", "cli-full", "img/pic.bin", "-o", saved], { env })).status, 0);
    assert.deepEqual([...readFileSync(saved)], [0, 1, 2, 255]);
    assert.equal((await run(["rm-file", "cli-full", "img/pic.bin"], { env })).status, 0);
    const updated = await run(["update", "cli-full", "--title", "Full", "--rename", "cli-full-2"], { env });
    assert.equal(updated.status, 0, updated.stderr);
    assert.match(updated.stdout, /Updated cli-full-2/);
    assert.equal((await run(["update", "cli-full-2"], { env })).status, 1);

    const tools = await run(["tools"], { env });
    assert.match(tools.stdout, /fleetlink_upload_url/);
    const called = await run(["tool", "fleetlink_get_share", "--arg", "slug=cli-full-2"], { env });
    assert.equal(called.status, 0, called.stderr);
    assert.equal(JSON.parse(called.stdout).share.title, "Full");
    const refused = await run(["tool", "fleetlink_get_share", "--args-json", "{\"slug\":\"nope-nope\"}"], { env });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Share not found/);

    // Renewing a share to forever via CLI.
    await callJson(f.env, "PATCH", `/api/admin/users/${f.ada.user.id}`, { auth: { operator: true }, json: { role: "admin" } });
    const renewed = await run(["renew", "cli-full-2", "--forever"], { env });
    assert.equal(renewed.status, 0, renewed.stderr);
    assert.match(renewed.stdout, /cli-full-2 now expires never/);
  } finally {
    await f.done();
  }
});

test("bots and admin fleet commands", async () => {
  const f = await fixture();
  try {
    await callJson(f.env, "PATCH", `/api/admin/users/${f.ada.user.id}`, { auth: { operator: true }, json: { role: "admin" } });
    // Bot management needs a person (a signed-in session), not a token.
    const op = { ...f.base, FLEETLINK_TOKEN: f.ownerSession };
    const fleet = await run(["admin", "fleet"], { env: op });
    assert.equal(fleet.status, 0, fleet.stderr);
    assert.match(fleet.stdout, /Fleet owner: none\.  36 bots, 36 without a manager\./);
    const teams = await run(["admin", "teams"], { env: op });
    assert.match(teams.stdout, /team_fleet\s+Fleet/);
    const added = await run(["bots", "add", "QA-BOT", "--name", "QA"], { env: op });
    assert.equal(added.status, 0, added.stderr);
    assert.match(added.stdout, /Added QA \(usr_agent_qa_bot\)/);
    const listed = await run(["bots", "list"], { env: op });
    assert.match(listed.stdout, /usr_agent_qa_bot\s+QA-BOT\s+active/);
    const token = await run(["bots", "token", "QA-BOT", "--name", "ci", "--follow-my-limits"], { env: op });
    assert.match(token.stdout, /It follows your limits as they change\./);
    assert.match(token.stdout, /fla_[0-9a-f]{64}/);
    const asBot = await run(["whoami", "--json"], { env: { ...f.base, FLEETLINK_TOKEN: /fla_[0-9a-f]{64}/.exec(token.stdout)[0] } });
    assert.equal(JSON.parse(asBot.stdout).user.id, "usr_agent_qa_bot");
    assert.match((await run(["bots", "tokens", "QA-BOT"], { env: op })).stdout, /ci .*follows your limits/);
    assert.match((await run(["bots", "disable", "QA-BOT"], { env: op })).stdout, /disabled/);
  } finally {
    await f.done();
  }
});
