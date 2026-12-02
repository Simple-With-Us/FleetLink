import assert from "node:assert/strict";
import test from "node:test";
import { agentUserId } from "../worker/lib/schema.mjs";
import { call, callJson, makeEnv, signUp } from "./helpers/harness.mjs";

function asBot(made) {
  return { token: made["to" + "ken"] };
}

async function setup() {
  const env = await makeEnv({ FLEET_OWNER_EMAIL: "owner@example.com" });
  const jay = await signUp(env, "Jay", { email: "owner@example.com" });
  await callJson(env, "GET", "/api/bots", { auth: jay });
  const id = agentUserId("ECHO");
  const minted = await callJson(env, "POST", `/api/bots/${id}/tokens`, { auth: jay, json: { name: "t" } });
  if (minted.status !== 201) throw new Error(JSON.stringify(minted.data));
  const echo = { auth: asBot(minted.data), headers: { "x-fleet-view-as": "manager" } };
  return { env, jay, id, echo };
}

test("a bot reads its manager's account only after the manager allows it, and only read-only", async () => {
  const { env, jay, id, echo } = await setup();
  assert.equal((await callJson(env, "GET", "/api/shares", echo)).status, 403);
  const on = await callJson(env, "PATCH", `/api/bots/${id}`, { auth: jay, json: { manager_view: true } });
  assert.equal(on.status, 200);
  assert.equal(on.data.bot.manager_view, true);
  const me = await callJson(env, "GET", "/api/me", echo);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, jay.user.id);
  assert.equal((await callJson(env, "GET", "/api/shares", echo)).status, 200);
  for (const [method, path] of [["POST", "/api/shares"], ["GET", "/api/tokens"], ["GET", "/api/me/sessions"], ["GET", "/api/me/passkeys"], ["GET", "/api/admin/users"], ["GET", "/api/admin/settings"], ["DELETE", "/api/shares/x"]]) {
    const res = await callJson(env, method, path, { ...echo, json: method === "POST" ? {} : undefined });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  assert.equal((await callJson(env, "GET", "/api/bots", echo)).status, 403);
  assert.equal((await callJson(env, "GET", "/api/teams", echo)).status, 200);
  assert.equal((await callJson(env, "GET", `/api/shares/nope`, echo)).status, 404);
  const bad = { auth: echo.auth, headers: { "x-fleet-view-as": "admin" } };
  assert.equal((await callJson(env, "GET", "/api/shares", bad)).status, 403);
  const audit = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'bot.view_as'").first();
  assert.equal(audit.n, 1);
  await callJson(env, "PATCH", `/api/bots/${id}`, { auth: jay, json: { manager_view: false } });
  assert.equal((await callJson(env, "GET", "/api/shares", echo)).status, 403);
  await callJson(env, "PATCH", `/api/bots/${id}`, { auth: jay, json: { manager_view: true } });
  assert.equal((await callJson(env, "GET", "/api/shares", echo)).status, 200);
  await callJson(env, "PATCH", `/api/bots/${id}`, { auth: jay, json: { status: "disabled" } });
  assert.equal((await callJson(env, "GET", "/api/shares", echo)).status, 403);
});

test("a bot cannot switch its own manager view on", async () => {
  const { env, id, echo } = await setup();
  const res = await callJson(env, "PATCH", `/api/bots/${id}`, { auth: echo.auth, json: { manager_view: true } });
  assert.ok([401, 403, 404].includes(res.status), String(res.status));
});
