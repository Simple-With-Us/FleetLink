/**
 * Browser end-to-end check of the website: real passkey ceremonies through a
 * Chromium virtual authenticator, the dashboard, and the admin console, against
 * the worker on an in-memory D1 and R2.  Fails on any page error, console
 * error, or Content-Security-Policy violation.  Screenshots land in
 * e2e/screenshots/ for review.
 *
 *   npm run e2e        (needs `npx playwright install chromium` once)
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { z } from "zod";
import { callJson, makeEnv, OWNER_SESSION } from "../test/helpers/harness.mjs";
import { serve } from "../test/helpers/server.mjs";

/** The slice of GET /api/admin/users this test relies on, so a contract change fails here. */
const AdminUsers = z.object({
  users: z.array(z.object({ id: z.string(), display_name: z.string(), role: z.enum(["user", "admin"]), status: z.enum(["active", "disabled"]) }).passthrough())
}).passthrough();

const here = dirname(fileURLToPath(import.meta.url));
const shots = join(here, "screenshots");
const media = join(here, "../assets/web/media");
mkdirSync(shots, { recursive: true });

async function personContext(browser, base, problems) {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  return { context, page };
}

async function signUp(page, name) {
  await page.goto("/login");
  await page.fill("#su-name", name);
  await page.click("#signup-form button[type=submit]");
  await page.waitForURL("**/dashboard");
  await page.waitForSelector(`#hello:has-text("Hello, ${name}")`);
}

test("people sign up, share, manage tokens and teams, and admins manage people, all in a real browser", async () => {
  const env = await makeEnv();
  // The logo animations deploy.sh uploads to R2.
  for (const name of readdirSync(media)) {
    if (!/\.(mp4|jpg|png|webp|gif)$/i.test(name)) continue;
    await env.FLEET_SHARES.put(`site/media/${name}`, readFileSync(join(media, name)));
  }
  const server = await serve(env);
  const base = server.url.replace("127.0.0.1", "localhost");
  env.WEBAUTHN_RP_ID = "localhost";
  env.WEBAUTHN_ORIGINS = base;
  const problems = [];
  const browser = await chromium.launch();
  try {
    const ada = await personContext(browser, base, problems);
    const page = ada.page;
    // Logo animations play once; show their final frame so screenshots are stable.
    // Seeking finishes on "seeked", so wait for it (or for the metadata first) before a screenshot.
    const settle = () => page.evaluate(() => Promise.all([...document.querySelectorAll("video")].map((v) => new Promise((done) => {
      const timer = setTimeout(() => done(), 3000);
      const resolve = () => { clearTimeout(timer); done(); };
      v.pause();
      const seekToEnd = () => {
        if (!Number.isFinite(v.duration)) return resolve();
        v.addEventListener("seeked", () => resolve(), { once: true });
        v.currentTime = v.duration;
      };
      if (v.readyState >= 1) seekToEnd();
      else {
        v.addEventListener("loadedmetadata", seekToEnd, { once: true });
        v.addEventListener("error", () => resolve(), { once: true });
      }
    }))));

    // Signed out, the landing page leads to sign-in and sign-up.
    await page.goto("/");
    // The public top bar intentionally carries no brand until the hero intro is
    // scrolled past; then the wordmark fades in.  The plain logo lives in the footer.
    assert.equal(await page.locator("header .brand img:not(.brand-wordmark)").count(), 0);
    assert.equal(await page.locator("footer .brand img").getAttribute("src").then((s) => s.startsWith("/assets/fleetlink-wordmark.png")), true);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.locator("header .brand img.brand-wordmark").waitFor({ state: "visible" });
    // Top nav intentionally carries no Create Account (sign-in flow and the
    // hero/footer buttons cover signup).  Nav = Features, Agents, Help,
    // boxed Sign In.
    assert.equal(await page.locator('header a[href="/login#signup"]').count(), 0);
    assert.equal(await page.locator('header a[href="/login"]').count(), 1);
    await settle();
    await page.screenshot({ path: join(shots, "00-landing.png"), fullPage: true });
    // The scrolled hero bar slims down to buttons only (nav links hide), so
    // return to the top before using the top nav.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('header a[href="/agents"]').waitFor({ state: "visible" });
    await page.click('header a[href="/agents"]');
    await page.waitForURL("**/agents");
    await page.waitForSelector("#mcp pre");
    await page.screenshot({ path: join(shots, "00-agents.png"), fullPage: true });
    await page.click('header a[href="/login"]');
    await page.waitForURL("**/login");
    await settle();
    await page.screenshot({ path: join(shots, "00-login.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await settle();
    await page.screenshot({ path: join(shots, "00-landing-phone.png"), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no sideways scroll on a phone");
    await page.setViewportSize({ width: 1280, height: 900 });
    await signUp(page, "Ada");
    await page.screenshot({ path: join(shots, "01-dashboard-empty.png"), fullPage: true });

    // Share files.
    await page.click("[data-tab=new]");
    await page.setInputFiles("#files-input", [
      { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Notes\n") },
      { name: "data.txt", mimeType: "text/plain", buffer: Buffer.from("data") }
    ]);
    await page.fill("#files-slug", "ada-notes");
    await page.fill("#files-title", "Sprint notes");
    await page.click("#new-files button[type=submit]");
    await page.waitForSelector("#new-files-result a.mono");
    assert.match(await page.textContent("#new-files-result a.mono"), /\/ada-notes$/);

    // Make a short link.
    await page.fill("#link-url", "https://example.com/docs");
    await page.fill("#link-slug", "ada-link");
    await page.selectOption("#link-days", "7");
    await page.click("#new-link button[type=submit]");
    await page.waitForSelector("#new-link-result a.mono");
    await page.screenshot({ path: join(shots, "02-new-share.png"), fullPage: true });

    // Both appear in the list, with per-slug traffic columns and compact expiry.
    await page.click("[data-tab=shares]");
    await page.waitForSelector("#share-rows tr >> text=ada-link");
    assert.equal(await page.locator("#share-rows tr").count(), 2);
    assert.deepEqual(await page.locator("table:has(> #share-rows) th .sort-button").allTextContents().then(
      (labels) => labels.map((label) => label.replace(/[↕▲▼]/g, "").trim())
    ), ["Name", "Contents", "Owner", "Views", "Downloads", "Expires"]);
    assert.match(await page.locator("#share-rows tr", { hasText: "ada-link" }).locator("td").nth(6).textContent(), /^\d+d$/);
    await page.screenshot({ path: join(shots, "03-shares.png"), fullPage: true });

    // Search by title across the current scope, then reset with an empty search.
    await page.fill("#share-q", "Sprint notes");
    await page.press("#share-q", "Enter");
    await page.waitForSelector("#share-summary:has-text('Showing 1 share (')");
    assert.deepEqual(await page.locator("#share-rows .slug-a").allTextContents(), ["ada-notes"]);
    assert.match(await page.locator("#share-rows time").filter({ hasText: "Posted" }).getAttribute("datetime"), /^\d{4}-\d{2}-\d{2}T/);
    await page.fill("#share-q", "example.com/docs");
    await page.locator("#share-scope").dispatchEvent("change");
    await page.waitForSelector("#share-summary:has-text('Showing 1 share (')");
    await page.locator("#share-rows .slug-a").filter({ hasText: "ada-link" }).waitFor();
    await page.fill("#share-q", "missing fixture");
    await page.press("#share-q", "Enter");
    await page.waitForSelector("#share-empty:has-text('No shares match your search')");
    await page.fill("#share-q", "");
    await page.press("#share-q", "Enter");
    await page.waitForSelector("#share-summary:has-text('Showing 2 shares')");

    // A keyboard user can reverse the ISO expiry order.
    const expirySort = page.getByRole("button", { name: "Expires", exact: true });
    await expirySort.focus();
    await expirySort.press("Enter");
    assert.equal(await page.locator("th[data-sort=expires]").getAttribute("aria-sort"), "ascending");
    const ascending = await page.locator("#share-rows .slug-a").allTextContents();
    await expirySort.press("Space");
    assert.equal(await page.locator("th[data-sort=expires]").getAttribute("aria-sort"), "descending");
    assert.deepEqual(await page.locator("#share-rows .slug-a").allTextContents(), ascending.reverse());
    await expirySort.locator(".sort-indicator").click();
    assert.equal(await page.locator("th[data-sort=expires]").getAttribute("aria-sort"), "ascending");

    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const mobileShare = page.locator("#share-rows tr", { hasText: "ada-link" });
    assert.equal(await mobileShare.locator(".mobile-expiry").isVisible(), true);
    assert.match(await mobileShare.locator(".mobile-expiry").textContent(), /^Expires in \d+d$/);
    assert.equal(await mobileShare.locator(".mobile-expiry").getAttribute("aria-hidden"), "true");
    assert.equal(await expirySort.isVisible(), true);
    const actionMenu = page.locator("summary[aria-label='Actions for ada-link']");
    await actionMenu.focus();
    await actionMenu.press("Enter");
    const copyAction = mobileShare.getByRole("button", { name: "Copy", exact: true });
    await copyAction.waitFor();
    await copyAction.focus();
    await page.evaluate(() => new Promise((resolve) => {
      window.addEventListener("scroll", resolve, { once: true });
      window.scrollBy(0, window.scrollY > 0 ? -1 : 1);
    }));
    await copyAction.press("Escape");
    assert.equal(await actionMenu.evaluate((menu) => menu === document.activeElement && !menu.parentElement.open), true);
    await actionMenu.blur();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(shots, "03-shares-phone.png"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });

    // Bulk selection: the bar counts the picked rows and drives one shared action.
    await page.locator("#share-select-all").check();
    assert.equal(await page.locator("#share-rows .share-select:checked").count(), 2);
    await page.waitForSelector("#share-bulk:not([hidden]) >> text=2 selected");
    // With no teams the account has nothing to share to, so the bulk bar offers no sharing select.
    assert.equal(await page.locator("#share-bulk select").count(), 0);
    const dialogs = [];
    page.on("dialog", (d) => { dialogs.push(d.type() + ": " + d.message()); d.accept("5"); });
    await page.click("#share-bulk >> text=Modify Expiration");
    await page.waitForSelector("#toast >> text=Modified expiration on 2 shares.");
    // The bulk modify prompt asks for the day count with the wording the user asked for.
    assert.ok(dialogs.includes("prompt: Modify expiration by how many days?  Enter a number (e.g. 3, 7, 30, 90, 180):"), dialogs.join(" | "));
    await page.locator("#share-rows tr", { hasText: "ada-link" }).locator(".share-select").check();
    await page.click("#share-bulk >> text=Delete");
    await page.waitForSelector("#toast >> text=Deleted 1 share early.");
    assert.equal(await page.locator("#share-rows tr").count(), 1);

    // A filter prunes the selections it hides: the bar only counts visible shares.
    await page.locator("#share-rows tr", { hasText: "ada-notes" }).locator(".share-select").check();
    await page.waitForSelector("#share-bulk:not([hidden]) >> text=1 selected");
    await page.click("#share-chips .chip[data-filter=link]");
    await page.waitForSelector("#share-bulk", { state: "hidden" });
    await page.click("#share-chips .chip[data-filter=all]");
    await page.waitForSelector("#share-rows tr >> text=ada-notes");
    assert.equal(await page.locator("#share-rows .share-select:checked").count(), 0);

    // API token.
    await page.click("[data-tab=tokens]");
    await page.fill("#tk-name", "build agent");
    await page.click("#token-form button[type=submit]");
    await page.waitForSelector("#token-secret code");
    assert.match(await page.textContent("#token-secret code"), /^fla_[0-9a-f]{64}$/);
    await page.waitForSelector("#token-rows tr >> text=build agent");
    await page.screenshot({ path: join(shots, "04-tokens.png"), fullPage: true });

    // Team.
    await page.click("[data-tab=teams]");
    await page.fill("#team-name", "Docs");
    await page.click("#team-form button[type=submit]");
    await page.waitForSelector("#team-list h3:has-text('Docs')");
    await page.screenshot({ path: join(shots, "05-teams.png"), fullPage: true });

    // With a team, the bulk bar gains the sharing select: personal, or the team as editor/viewer.
    await page.click("[data-tab=shares]");
    await page.locator("#share-rows tr", { hasText: "ada-notes" }).locator(".share-select").check();
    await page.waitForSelector("#share-bulk:not([hidden]) >> text=1 selected");
    assert.deepEqual(await page.locator("#share-bulk select option").allTextContents(), ["Change Sharing…", "Personal (remove team access)", "Docs · can edit", "Docs · view only"]);
    await page.click("#share-bulk >> text=Clear");
    await page.waitForSelector("#share-bulk", { state: "hidden" });

    // Account.
    await page.click("[data-tab=account]");
    await page.waitForSelector("#session-rows tr >> text=This device");
    await page.fill("#pf-email", "ada@example.com");
    await page.click("#profile-form button[type=submit]");
    await page.waitForSelector("#toast >> text=Saved.");
    await page.screenshot({ path: join(shots, "06-account.png"), fullPage: true });

    // A second person sees none of Ada's shares and cannot open her share's details.
    const bob = await personContext(browser, base, problems);
    await signUp(bob.page, "Bob");
    await bob.page.waitForSelector("#share-empty:not([hidden])");
    assert.equal(await bob.page.locator("#share-rows tr").count(), 0);
    const peek = await bob.page.evaluate(async () => (await fetch("/api/shares/ada-notes", { headers: { Accept: "application/json" } })).status);
    assert.equal(peek, 404);
    const forged = await bob.page.evaluate(async () => (await fetch("/api/shares/ada-notes", { method: "DELETE" })).status);
    assert.equal(forged, 404);

    // Sign out and back in with the passkey.
    await page.click("text=Sign Out");
    await page.waitForURL("**/login?signed_out=1");
    await page.click("#signin-form button[type=submit]");
    await page.waitForURL("**/dashboard");

    // Make Ada an admin with the harness admin person's session (the shared
    // operator secret is retired), then use the admin console.
    await callJson(env, "GET", "/api/me", { auth: { operator: true } });
    const adminAuth = { authorization: `Bearer ${OWNER_SESSION}` };
    const users = AdminUsers.parse(await (await fetch(`${base}/api/admin/users`, { headers: adminAuth })).json());
    const adaId = users.users.find((u) => u.display_name === "Ada").id;
    await fetch(`${base}/api/admin/users/${adaId}`, { method: "PATCH", headers: { ...adminAuth, "content-type": "application/json" }, body: JSON.stringify({ role: "admin" }) });
    await page.goto("/login");
    await page.click("#signin-form button[type=submit]");
    await page.waitForURL("**/dashboard");
    await page.goto("/admin");
    await page.waitForSelector("#stats .stat");
    await page.waitForSelector("#user-rows tr >> text=Bob");
    await page.screenshot({ path: join(shots, "07-admin-people.png"), fullPage: true });
    await page.click("[data-tab=invites]");
    await page.click("#invite-form button[type=submit]");
    await page.waitForSelector("#invite-secret code");
    assert.match(await page.textContent("#invite-secret code"), /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);
    await page.click("[data-tab=shares]");
    await page.waitForSelector("#share-rows tr >> text=ada-notes");
    await page.click("[data-tab=settings]");
    await page.waitForSelector("#setting-signup_mode");
    await page.selectOption("#setting-signup_mode", "invite");
    await page.click("#settings-form button[type=submit]");
    await page.waitForSelector("#toast >> text=Settings saved.");
    await page.click("[data-tab=audit]");
    await page.waitForSelector("#audit-rows tr >> text=admin.settings");
    await page.screenshot({ path: join(shots, "08-admin-audit.png"), fullPage: true });

    // Public pages and a share page render cleanly too.
    for (const [path, name] of [["/", "09-home"], ["/#guide", "10-guide"], ["/ada-notes/", "11-listing"], ["/privacy", "12-privacy"]]) {
      await page.goto(path);
      await settle();
      await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
    }
    await page.goto("/ada-notes/notes.md");
    await page.waitForSelector("#content h1");

    // Bob is now locked out by a disabled account.
    await fetch(`${base}/api/admin/users/${(users.users.find((u) => u.display_name === "Bob")).id}`, { method: "PATCH", headers: { ...adminAuth, "content-type": "application/json" }, body: JSON.stringify({ status: "disabled" }) });
    await bob.page.goto("/dashboard");
    await bob.page.waitForURL("**/login?next=/dashboard");

    const real = problems.filter((p) => !/favicon|preview\.png|Failed to load resource: the server responded with a status of 404/.test(p));
    assert.deepEqual(real, []);
  } finally {
    await browser.close();
    await server.close();
  }
});
