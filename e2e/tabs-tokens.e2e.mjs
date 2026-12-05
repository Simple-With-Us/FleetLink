/**
 * Browser checks for dashboard tab keyboarding and for cancelling bot
 * token creation, against the worker on an in-memory D1 and R2.  The
 * fixture server and virtual-authenticator sign-up follow web.e2e.mjs.
 *
 *   npm run e2e        (needs `npx playwright install chromium` once)
 */
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { makeEnv } from "../test/helpers/harness.mjs";
import { serve } from "../test/helpers/server.mjs";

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
    if (msg.type() === "error" && !/Failed to load resource/.test(msg.text())) problems.push(`console: ${msg.text()}`);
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

function tabState(page) {
  return page.evaluate(() => {
    const tabs = [...document.querySelectorAll("[role=tab]")];
    const selected = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    return {
      selected: selected ? selected.dataset.tab : null,
      focused: document.activeElement ? document.activeElement.dataset.tab || null : null,
      tabStops: tabs.map((t) => t.tabIndex),
      controls: selected ? selected.getAttribute("aria-controls") : null,
      panelLabel: selected ? document.getElementById("panel-" + selected.dataset.tab)?.getAttribute("aria-labelledby") : null,
      tabId: selected ? selected.id : null,
      hash: location.hash
    };
  });
}

test("dashboard tabs follow the keyboard and the hash, and cancelling token creation mints nothing", async () => {
  const env = await makeEnv();
  const server = await serve(env);
  const base = server.url.replace("127.0.0.1", "localhost");
  env.WEBAUTHN_RP_ID = "localhost";
  env.WEBAUTHN_ORIGINS = base;
  const problems = [];
  const browser = await chromium.launch();
  try {
    const { page } = await personContext(browser, base, problems);
    await signUp(page, "Tabitha");

    // Roving tabindex and panel linkage are in place once the script runs.
    let state = await tabState(page);
    assert.equal(state.selected, "shares");
    assert.deepEqual(state.tabStops, [0, -1, -1, -1, -1, -1]);
    assert.equal(state.controls, "panel-shares");
    assert.equal(state.panelLabel, state.tabId);

    // Arrow keys move selection and focus together, wrapping at the ends.
    await page.focus("[data-tab=shares]");
    await page.keyboard.press("ArrowRight");
    state = await tabState(page);
    assert.equal(state.selected, "new");
    assert.equal(state.focused, "new");
    assert.equal(state.hash, "#new");
    assert.equal(await page.locator("#panel-new").isVisible(), true);
    assert.equal(await page.locator("#panel-shares").isVisible(), false);

    await page.keyboard.press("End");
    state = await tabState(page);
    assert.equal(state.selected, "account");
    assert.equal(state.focused, "account");

    await page.keyboard.press("ArrowRight");
    state = await tabState(page);
    assert.equal(state.selected, "shares", "ArrowRight wraps from the last tab to the first");

    await page.keyboard.press("ArrowLeft");
    state = await tabState(page);
    assert.equal(state.selected, "account", "ArrowLeft wraps from the first tab to the last");

    await page.keyboard.press("Home");
    state = await tabState(page);
    assert.equal(state.selected, "shares");
    assert.equal(state.focused, "shares");

    // A bare hash change re-shows the named panel without a reload, which
    // is what the header account link relies on from the dashboard itself.
    await page.evaluate(() => { location.hash = "#tokens"; });
    await page.waitForSelector("#panel-tokens:not([hidden])");
    state = await tabState(page);
    assert.equal(state.selected, "tokens");

    await page.click("a.who");
    await page.waitForSelector("#panel-account:not([hidden])");
    state = await tabState(page);
    assert.equal(state.selected, "account");
    assert.equal(state.hash, "#account");
    await page.goto("/dashboard");
    await page.waitForSelector("#panel-shares:not([hidden])");
    await page.click("a.who");
    await page.waitForSelector("#panel-account:not([hidden])");
    await page.goBack();
    await page.waitForSelector("#panel-shares:not([hidden])");
    assert.equal((await tabState(page)).hash, "");

    // Cancelling bot token creation at either prompt mints nothing.  A
    // completed run afterwards proves the button still works, so the
    // cancel assertions cannot pass on a dead control.
    await page.click("[data-tab=bots]");
    await page.fill("#bot-seat", "TAB-BOT");
    await page.click("#bot-form button[type=submit]");
    const row = page.locator("#bot-rows tr", { hasText: "TAB-BOT" });
    await row.waitFor();
    const tokenCount = async () => (await row.locator("td").nth(2).innerText()).trim().split(/\s+/)[0];
    assert.equal(await tokenCount(), "1", "adding the bot made its first token");
    const secretBefore = await page.textContent("#bot-secret code");

    let mintPosts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && /\/api\/bots\/[^/]+\/tokens$/.test(new URL(req.url()).pathname)) mintPosts++;
    });
    let dialogPlan = [];
    page.on("dialog", async (dialog) => {
      const step = dialogPlan.shift();
      if (step === undefined || step === "dismiss") await dialog.dismiss();
      else await dialog.accept(step);
    });
    // Open the row menu and press its button without scrolling: the page
    // closes open row menus on any scroll, and a Playwright click scrolls
    // first, which would test the menu race instead of the cancel logic.
    const newToken = async () => {
      await row.locator("details.rowmenu > summary").evaluate((el) => el.click());
      await row.locator("button", { hasText: "New Token" }).evaluate((el) => el.click());
      await page.waitForTimeout(400);
    };

    dialogPlan = ["dismiss"];
    await newToken();
    assert.equal(mintPosts, 0, "cancelling the name prompt sent no mint request");
    assert.equal(await tokenCount(), "1");
    assert.equal(await page.textContent("#bot-secret code"), secretBefore);

    dialogPlan = ["Cancelled token", "dismiss"];
    await newToken();
    assert.equal(mintPosts, 0, "cancelling the limits prompt sent no mint request");
    assert.equal(await tokenCount(), "1");
    assert.equal(await page.textContent("#bot-secret code"), secretBefore);

    dialogPlan = ["Real token", "bot"];
    await newToken();
    await page.waitForFunction((before) => {
      const code = document.querySelector("#bot-secret code");
      return code && code.textContent !== before;
    }, secretBefore);
    assert.equal(mintPosts, 1, "completing both prompts mints exactly once");
    assert.equal(await tokenCount(), "2");

    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    await server.close();
  }
});
