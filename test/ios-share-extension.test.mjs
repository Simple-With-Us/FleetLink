import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertProfileBundle} from '../scripts/ios-install-profiles.mjs';
const read = p => readFileSync(new URL('../'+p, import.meta.url),'utf8');
test('Share extension is embedded, restricted to extension-safe code, and activates for all supported content', () => {
 const p=read('ios/project.yml');
 const plist=read('ios/ShareExtension/Info.plist');
 const predicate=plist.match(/<key>NSExtensionActivationRule<\/key>\s*<string>([\s\S]*?)<\/string>/)?.[1].replaceAll('&gt;', '>');
 assert.match(p,/target: FleetLinkShare\s+embed: true/);
 assert.match(p,/APPLICATION_EXTENSION_API_ONLY: YES/);
 assert.ok(predicate, 'the checked-in extension must use a real predicate');
 assert.ok(predicate.split('\n').every(line => p.includes(line.trim())), 'XcodeGen must publish the same activation predicate');
 for (const type of ['item', 'url', 'text']) assert.ok(predicate.includes(`UTI-CONFORMS-TO "public.${type}"`));
 assert.doesNotMatch(predicate,/TRUEPREDICATE/);
});
test('credentials stay in scoped keychain with migration and logout clearing, never preferences', () => {
 const shared=read('ios/Shared/ShareSession.swift'), session=read('ios/Shared/SessionManager.swift');
 assert.match(shared,/kSecAttrAccessGroup/); assert.match(shared,/kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly/);
 assert.doesNotMatch(shared,/UserDefaults/); assert.match(session,/ShareSession.save\(value, origin: origin\)/);
 assert.match(session,/ShareSession.save\(nil\)/);
});
test('preview precedes explicit confirmed post; bounded memory and errors cannot retry automatically', () => {
 const s=read('ios/ShareExtension/ShareViewController.swift');
 const intake=read('ios/ShareExtension/ShareIntake.swift');
 const staging=read('ios/ShareExtension/ShareStaging.swift');
 assert.match(intake,/\(1\.\.\.10\)\.contains\(count\)/);
 assert.match(intake,/20 \* 1024 \* 1024/);
 assert.match(staging,/read\(upToCount: min\(64 \* 1024, limit - bytes \+ 1\)\)/);
 assert.match(staging,/guard bytes <= limit else/);
 assert.match(s,/upload\(for: request, fromFile: file\)/);
 assert.match(s,/UIPasteboard.general.string = resultLink/);
 assert.match(s,/guard postButton.isEnabled else/);
 assert.match(s,/fields.append\(\("personal", "true"\)\)/); assert.match(s,/fields.append\(\("team_access", "view"\)\)/);
 assert.match(s,/completed = true/);
 assert.doesNotMatch(s,/UIApplication.shared|openURL|UserDefaults/);
});
test('extension signing checks shared keychain, not unrelated web credential capability', () => {
 const profile=(group)=>`<key>application-identifier</key><string>TEAM.online.fleetlink.ios.Share</string><key>get-task-allow</key><false/><key>keychain-access-groups</key><array><string>${group}</string></array>`;
 assert.doesNotThrow(()=>assertProfileBundle(profile('TEAM.*'),'online.fleetlink.ios.Share'));
 assert.doesNotThrow(()=>assertProfileBundle(profile('TEAM.online.fleetlink.ios'),'online.fleetlink.ios.Share'));
 assert.throws(()=>assertProfileBundle(profile('OTHER.*'),'online.fleetlink.ios.Share'),/shared keychain/);
 assert.throws(()=>assertProfileBundle(profile('TEAM.*'),'online.fleetlink.ios'),/application-identifier/);
});

test('share credential binds validated host and text is bounded before copying', () => {
 const s=read('ios/ShareExtension/ShareViewController.swift');
 assert.match(s,/credential.origin.appending/); assert.match(s,/ShareSession.read\(\) == credential/);
 const staging=read('ios/ShareExtension/ShareStaging.swift');
 assert.match(staging,/let bytes = string.utf8.count\s+guard bytes <= remaining/);
 const session=read('ios/Shared/SessionManager.swift');
 assert.doesNotMatch(session.match(/public var passkeyBearer[\s\S]*?public func adoptBearerToken/)[0],/ShareSession.save/);
 assert.match(read('ios/Shared/ShareSession.swift'),/allowedOrigin/);
});

test('all three shipped bundles have install-required name and extension generator preserves it', () => {
 for (const path of ['ios/App/Info.plist', 'ios/Clip/Info.plist', 'ios/ShareExtension/Info.plist']) {
  assert.match(read(path), /<key>CFBundleName<\/key>\s*<string>\$\(PRODUCT_NAME\)<\/string>/);
 }
 assert.match(read('ios/project.yml'), /CFBundleName: \$\(PRODUCT_NAME\)/);
 const verify=read('scripts/ios-verify-share-export.py');
 assert.match(verify, /CFBundleName/); assert.match(verify, /CFBundleExecutable/);
 assert.match(verify, /AppClips\/FleetLinkClip.app/);
 assert.doesNotMatch(verify,/\bassert /);
});

test('synthetic extension qualification is compile-time DEBUG gated and cannot use network or real credentials', () => {
 const app=read('ios/App/FleetLinkApp.swift'); const s=read('ios/ShareExtension/ShareViewController.swift');
 assert.match(app, /#if DEBUG && FLEETLINK_SHARE_FIXTURE/);
 assert.match(app, /--seed-share-fixture/);
 assert.match(s, /#if DEBUG && FLEETLINK_SHARE_FIXTURE/);
 assert.match(s, /Qualification build accepts only its synthetic credential/);
 assert.match(s, /#else\s+var request = URLRequest/);
});
