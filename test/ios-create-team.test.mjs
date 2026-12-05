import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const model = readFileSync(new URL('../ios/Shared/PortalModel.swift', import.meta.url), 'utf8');
const view = readFileSync(new URL('../ios/App/CreateSlugView.swift', import.meta.url), 'utf8');

test('New link screen lets the user pick Personal or a team and its access', () => {
  assert.match(view, /Picker\("[^"]+", selection: \$destination\) \{\s*Text\("Default"\)\.tag\("default"\)\s*Text\("Personal"\)\.tag\("personal"\)\s*Text\("Team"\)\.tag\("team"\)/);
  assert.match(view, /Picker\("Team Permissions", selection: \$teamAccess\)/);
  assert.match(view, /fetchTeams\(host: serverHost/);
});

test('team choice is sent for short links, notes and file uploads', () => {
  assert.match(model, /payload\["team_id"\] = teamId/);
  assert.match(model, /addField\("team_id", teamId\)/);
  const sends = view.match(/teamId: teamToUse,/g) || [];
  assert.equal(sends.length, 3);
});

test('Personal sends no team fields', () => {
  assert.match(view, /let teamToUse: String\? = \(isTeam && !selectedTeamId\.isEmpty\) \? selectedTeamId : nil/);
});

test('Personal is asserted explicitly and a Team choice needs a team', () => {
  assert.match(model, /else if personal \{ payload\["personal"\] = "true" \}/);
  assert.match(model, /else if personal \{ addField\("personal", "true"\) \}/);
  assert.equal((view.match(/personal: destination == "personal",/g) || []).length, 3);
  assert.match(view, /guard !isTeam \|\| !selectedTeamId\.isEmpty else \{ return false \}/);
});
