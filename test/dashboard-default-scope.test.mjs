/**
 * Regression tests for FL-83: the dashboard's default view lists the team's
 * shares, not only the signed-in viewer's own.  When the viewer belongs to a
 * team, the shares scope starts on "Shares From My Teams"; a scope the viewer
 * picks themselves is never overridden, and teamless viewers keep "mine".
 *
 * These are source-level assertions, matching dashboard-bots-ui.test.mjs: the
 * dashboard script runs only in a browser, so the tests pin the structure of
 * the script that produces the behavior.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const DASH = readFileSync(new URL("../worker/lib/pages/client-dashboard.mjs", import.meta.url), "utf8");

/** Extract a function body by balancing braces, so assertions can be scoped to one function. */
function fnBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is defined`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  assert.fail(`${name} has balanced braces`);
}

test("the team scope option exists only when the viewer belongs to a team", () => {
  const loadTeams = fnBody(DASH, "loadTeams");
  assert.match(loadTeams, /if \(state\.teams\.length\) scope\.append\(h\("option", \{ value: "teams", text: "Shares From My Teams" \}\)\)/, "the team scope is offered to team members");
});

test("the default scope is the team scope for team members who have not picked one", () => {
  const loadTeams = fnBody(DASH, "loadTeams");
  assert.match(loadTeams, /else if \(state\.teams\.length\) scope\.value = "teams";/, "loadTeams selects the team scope by default");
  assert.match(DASH, /scopePicked: false/, "the picked-scope flag starts unset");
});

test("a scope the viewer picked themselves is kept across team reloads", () => {
  const loadTeams = fnBody(DASH, "loadTeams");
  assert.match(loadTeams, /if \(state\.scopePicked && keep\) scope\.value = keep;/, "an explicit pick wins over the default");
  assert.match(DASH, /addEventListener\("change", function \(\) \{ state\.scopePicked = true;/, "changing the scope marks it as picked");
});

test("teamless viewers fall back to their own shares", () => {
  const loadTeams = fnBody(DASH, "loadTeams");
  assert.match(loadTeams, /if \(!scope\.value\) scope\.value = "mine";/, "an empty selection falls back to mine");
  const loadShares = fnBody(DASH, "loadShares");
  assert.match(loadShares, /document\.getElementById\("share-scope"\)\.value \|\| "mine"/, "loadShares keeps the mine fallback");
});
