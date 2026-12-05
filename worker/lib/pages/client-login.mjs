/** Sign-in and sign-up with a passkey, served at /assets/login.js. */
export const LOGIN_JS = String.raw`
(function () {
  "use strict";
  var FL = window.FL;
  var root = document.getElementById("auth");
  if (!root) return;
  var msg = document.getElementById("auth-msg");
  var next = new URLSearchParams(location.search).get("next");
  // Only same-site paths: "/x", never "//host" or "/\host", which browsers treat as another site.
  var target = next && /^\/(?![\/\\])[^\s]*$/.test(next) ? next : "/dashboard";

  function say(text, kind) {
    msg.hidden = false;
    msg.className = "notice " + (kind || "error");
    msg.textContent = text;
  }

  var signIn = document.getElementById("signin-form");
  var signUp = document.getElementById("signup-form");

  if (!FL.passkeysSupported()) {
    say("This browser cannot use passkeys.  Try a current Safari, Chrome, Edge, or Firefox.", "warn");
    [signIn, signUp].forEach(function (form) {
      var button = form.querySelector("button[type=submit]");
      if (button) {
        button.disabled = true;
        button.setAttribute("aria-describedby", "auth-msg");
      }
    });
  }

  signIn.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!FL.passkeysSupported()) return;
    var button = signIn.querySelector("button");
    FL.busy(button, true);
    try {
      var email = signIn.email.value.trim();
      var started = await FL.api("POST", "/api/auth/passkey/authenticate/options", email ? { email: email } : {});
      var credential = await FL.passkeyGet(started.options);
      await FL.api("POST", "/api/auth/passkey/authenticate/verify", { challengeId: started.challengeId, credential: credential });
      location.href = target;
    } catch (err) {
      say(err.name === "NotAllowedError" ? "Sign-in was cancelled or timed out." : err.message);
    } finally {
      FL.busy(button, false);
    }
  });

  signUp.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (!FL.passkeysSupported()) return;
    var button = signUp.querySelector("button");
    FL.busy(button, true);
    try {
      var body = { displayName: signUp.display_name.value.trim(), email: signUp.email.value.trim() || null };
      if (signUp.invite && signUp.invite.value.trim()) body.invite = signUp.invite.value.trim();
      var started = await FL.api("POST", "/api/auth/passkey/register/options", body);
      var credential = await FL.passkeyCreate(started.options);
      await FL.api("POST", "/api/auth/passkey/register/verify", { challengeId: started.challengeId, credential: credential });
      location.href = target;
    } catch (err) {
      say(err.name === "NotAllowedError" ? "Passkey creation was cancelled or timed out." : err.name === "InvalidStateError" ? "This device already has a FleetLink passkey.  Sign in instead." : err.message);
    } finally {
      FL.busy(button, false);
    }
  });

  var invite = new URLSearchParams(location.search).get("invite");
  if (invite && signUp.invite) signUp.invite.value = invite;
  if (invite || location.hash === "#signup") {
    document.getElementById("signup").scrollIntoView();
    var first = document.getElementById("su-name");
    if (first) first.focus();
  }
})();
`;
