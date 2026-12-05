import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const model = readFileSync(new URL('../ios/Shared/PortalModel.swift', import.meta.url), 'utf8');
const view = readFileSync(new URL('../ios/App/PortalView.swift', import.meta.url), 'utf8');
test('iOS exposes only permission-bounded scopes, not admin all', () => {
  assert.match(model, /case mine, teams, bots/);
  assert.match(view, /Picker\("Show Links From", selection: \$portalManager.scope\)/);
  assert.match(view, /\.onChange\(of: portalManager.scope\)/);
  assert.doesNotMatch(model, /scope=all/);
});
test('selected scope follows cursor pages before publishing a complete list', () => {
  assert.match(model, /name: "scope", value: requestedScope.rawValue/);
  assert.match(model, /name: "before", value: cursor/);
  assert.match(model, /while cursor != nil/);
  assert.match(model, /seenCursors.insert\(cursor\).inserted/);
  assert.match(model, /seenSlugs.insert\(share.slug\).inserted/);
  assert.match(model, /sharesRequestID == requestID/);
  assert.match(model, /shares = loaded/);
});
test('existing sorting has an accessible visible control and keeps Newest default', () => {
  assert.match(view, /sortMode: ShareSort = .newest/);
  for (const option of ['Newest', 'Expiring First', 'Name', 'Largest']) assert.ok(view.includes(`= "${option}"`));
  assert.match(view, /Text\("Sort"\)/);
  assert.match(view, /HStack\(spacing: 4\)/);
  assert.match(view, /accessibilityLabel\("Sort links"\)/);
});
test('team rows fail closed on missing permissions and gate destructive menus', () => {
  assert.match(model, /can_manage: share.can_manage \?\? false/);
  assert.match(model, /can_edit: share.can_edit \?\? false/);
  assert.match(view, /private var canEdit: Bool \{ share.can_manage == true \|\| share.can_edit == true \}/);
  const menu = view.slice(view.indexOf('private var rowActions: some View'), view.indexOf('private struct ShareManageSheet'));
  assert.match(menu, /if canEdit \{\s*Menu \{/);
  assert.match(menu, /if share.can_manage == true \{\s*Button\("Rename"/);
  assert.match(menu, /if share.can_manage == true \{\s*Button\("Share & Access…"[^\n]+\n\s*Divider\(\)\s*Button\("Delete Link"[^\n]*role: .destructive/);
  assert.match(view, /if share.can_manage == true \{\s*Button\(role: .destructive, action: onDelete\)/);
});

test('refresh retains only same-context cache, bounds pages and preserves domain errors', () => {
 assert.match(model, /loadedSharesContext != context \|\| token.isEmpty/);
 assert.match(model, /SHA256.hash/);
 assert.match(model, /pageCount <= 100/);
 assert.match(model, /catch let error as PortalError/);
 assert.match(model, /errorMessage = error.errorDescription/);
});

test('scope titles read after "Show Links From" and the summary is one compact line', () => {
  assert.match(model, /case \.mine: return "Just me"/);
  assert.match(model, /case \.teams: return "My teams"/);
  assert.match(model, /case \.bots: return "My bots"/);
  assert.match(view, /analyticsSummaryLine/);
  assert.doesNotMatch(view, /Text\("At a glance"\)/);
  assert.doesNotMatch(view, /LazyVGrid[^]*StatCard\(\s*title: "Links"/);
});

test('Share & Access sheet is item-driven so it never opens blank', () => {
  assert.match(view, /\.sheet\(item: \$shareToManage\)/);
  assert.doesNotMatch(view, /showManageSheet/);
  assert.match(view, /onDismiss: \{ shareToManage = nil \}/);
});

test('expiry and delete stay together at the row actions', () => {
  const row = view.slice(view.indexOf('private struct ShareRowView'), view.indexOf('private struct ShareManageSheet'));
  const body = row.slice(row.indexOf('var body:'), row.indexOf('private var linkMetadata:'));
  const expiry = row.slice(row.indexOf('private var expirationAndDelete:'), row.indexOf('private var rowActions:'));
  assert.match(body, /rowActions\s+expirationAndDelete/);
  assert.match(expiry, /Label\(expires <= Date\(\) \? "Expired/);
  assert.match(expiry, /Button\(role: .destructive, action: onDelete\)/);
});

test('badges share the size or URL line where it fits and slug has its own line', () => {
  const row = view.slice(view.indexOf('private struct ShareRowView'), view.indexOf('private struct ShareManageSheet'));
  assert.match(row, /Text\(share.slug\)[\s\S]*?ViewThatFits\(in: .horizontal\) \{\s*HStack\(spacing: 6\) \{ linkMetadata \}[\s\S]*?VStack\(alignment: .leading, spacing: 4\) \{ linkMetadata \}/);
  const metadata = row.slice(row.indexOf('private var linkMetadata:'), row.indexOf('private func metadataBadge'));
  assert.match(metadata, /metadataBadge\(share.isRedirect/);
  assert.match(metadata, /Text\(target\)/);
  assert.match(metadata, /Text\(share.formattedBytes\)/);
});
