/**
 * Shared browser helpers, served at /assets/app.js.  Plain ES2017, no build
 * step.  Text from the server is only ever set with textContent.
 */
export const APP_JS = String.raw`
(function () {
  "use strict";
  var FL = window.FL = {};

  // Muted, inline playback may still be denied by low-power/data policies.
  // Keep an animated image fallback, and show a still for reduced motion.
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll("[data-intro]").forEach(function (intro) {
    var video = intro.querySelector("video"), picture = intro.querySelector("picture");
    if (!video || !picture) return;
    // Preload the end still while the video plays: the swap must never wait on
    // the network, and a still that fails must never blank the hero.
    var still = FLStill(intro.dataset.still, video.getAttribute("aria-label"));
    var swapped = false;
    function swapToStill() {
      // The preloaded still warms the cache only; the hero swaps once the intro ended.
      if (swapped || !video.ended || !still.complete || !still.naturalWidth) return;
      swapped = true;
      picture.replaceChildren(still);
      video.hidden = true;
      picture.hidden = false;
    }
    still.addEventListener("load", swapToStill);
    if (reducedMotion) {
      picture.replaceChildren(still);
      video.removeAttribute("autoplay");
      video.pause();
      return;
    }
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    // The element must be visible for WebKit's autoplay visibility policy.
    video.hidden = false;
    picture.hidden = true;
    function fallback() { video.hidden = true; picture.hidden = false; }
    video.querySelectorAll("source").forEach(function (source) { source.addEventListener("error", fallback); });
    video.addEventListener("error", fallback);
    // Once the intro has run, hold the wordmark on the plain still image.
    // WebKit drops an ended video's last frame (blank hero), so the ended
    // video cannot be the thing that keeps the brand on screen.  If the
    // still is not decoded yet the swap lands on its load event instead.
    video.addEventListener("ended", swapToStill);
    var play = video.play();
    if (play && play.catch) play.catch(fallback);
  });
  function FLStill(src, alt) { var img = document.createElement("img"); img.src = src; img.alt = alt || "FleetLink"; return img; }

  // The public top bar shows no brand until the hero intro's end frame slides fully
  // under the bar; then the wordmark fades in.  Pages without a hero intro fall back
  // to the old scroll threshold.
  var heroIntro = document.querySelector(".hero-intro");
  var topBar = document.querySelector(heroIntro ? "header.top.is-hero" : "header.top.is-public");
  if (topBar) {
    // The trip point is measured once against the unslimmed bar; measuring it
    // live would oscillate, because .is-scrolled itself shrinks the bar.
    var tripY = null;
    var measure = function () {
      if (!heroIntro) return;
      var was = topBar.classList.contains("is-scrolled");
      if (was) topBar.classList.remove("is-scrolled");
      tripY = heroIntro.getBoundingClientRect().bottom + window.scrollY;
      if (was) topBar.classList.add("is-scrolled");
    };
    var syncTopBar = function () {
      var scrolled = tripY != null ? window.scrollY >= tripY : window.scrollY > 40;
      topBar.classList.toggle("is-scrolled", scrolled);
    };
    window.addEventListener("scroll", syncTopBar, { passive: true });
    window.addEventListener("resize", function () { measure(); syncTopBar(); });
    measure();
    syncTopBar();
  }

  FL.h = function (tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value == null || value === false) return;
        if (key === "text") el.textContent = String(value);
        else if (key === "class") el.className = value;
        else if (key === "style") el.style.cssText = value;
        else if (key.indexOf("on") === 0) el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? "" : String(value));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child == null || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) el.append(c); });
      else el.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return el;
  };

  /** External-link glyph (box with arrow out the corner) for links that open a share. */
  FL.openIcon = function () {
    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    [["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
     ["polyline", { points: "15 3 21 3 21 9" }],
     ["line", { x1: "10", y1: "14", x2: "21", y2: "3" }]].forEach(function (spec) {
      var el = document.createElementNS(NS, spec[0]);
      Object.keys(spec[1]).forEach(function (k) { el.setAttribute(k, spec[1][k]); });
      svg.append(el);
    });
    return svg;
  };

  FL.api = async function (method, path, body) {
    var init = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    var res = await fetch(path, init);
    var data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (res.status === 401 && path.indexOf("/api/auth/") !== 0) {
      window.location.href = "/login?next=" + encodeURIComponent(location.pathname + location.hash);
      throw new Error("Sign in again.");
    }
    if (!res.ok) throw new Error(data.error || ("Request failed (" + res.status + ")."));
    return data;
  };

  // The page shell hosts both live regions up front, so an assertive alert
  // is announced even on the first error.  Errors stay until dismissed;
  // other messages clear themselves.
  function toastRegions() {
    var host = document.getElementById("toast");
    if (!host) {
      host = FL.h("div", { id: "toast" });
      document.body.append(host);
    }
    var status = document.getElementById("toast-status");
    if (!status) {
      status = FL.h("div", { id: "toast-status", role: "status", "aria-live": "polite" });
      host.append(status);
    }
    var alert = document.getElementById("toast-alert");
    if (!alert) {
      alert = FL.h("div", { id: "toast-alert", role: "alert" });
      host.append(alert);
    }
    return { status: status, alert: alert };
  }

  FL.toast = function (message, kind) {
    var regions = toastRegions();
    clearTimeout(FL._toastTimer);
    if (kind === "error") {
      regions.status.replaceChildren();
      regions.alert.replaceChildren(FL.h("div", { class: "notice error" },
        FL.h("span", { text: message }),
        FL.h("button", { type: "button", class: "small secondary", "aria-label": "Dismiss message", text: "Dismiss", onclick: function () { regions.alert.replaceChildren(); } })));
      return;
    }
    regions.alert.replaceChildren();
    regions.status.replaceChildren(FL.h("div", { class: "notice " + (kind || "ok"), text: message }));
    FL._toastTimer = setTimeout(function () { regions.status.replaceChildren(); }, 3500);
  };

  FL.fail = function (err) { FL.toast(err && err.message ? err.message : String(err), "error"); };

  FL.bytes = function (n) {
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    var units = ["KB", "MB", "GB", "TB"];
    var v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v >= 10 ? Math.round(v) : v.toFixed(1)) + " " + units[i];
  };

  FL.when = function (iso) {
    if (!iso) return "Never";
    var d = new Date(iso);
    return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  };

  FL.relative = function (iso) {
    if (!iso) return "never";
    var diff = (new Date(iso).getTime() - Date.now()) / 1000;
    var abs = Math.abs(diff);
    var unit = abs < 3600 ? [Math.round(abs / 60), "minute"] : abs < 86400 ? [Math.round(abs / 3600), "hour"] : [Math.round(abs / 86400), "day"];
    var label = unit[0] + " " + unit[1] + (unit[0] === 1 ? "" : "s");
    return diff >= 0 ? "in " + label : label + " ago";
  };

  // Compact relative form for dense table cells: "30d", "5h", "10m".
  FL.compact = function (iso) {
    if (!iso) return "never";
    var diff = (new Date(iso).getTime() - Date.now()) / 1000;
    var abs = Math.abs(diff);
    var label = abs < 3600 ? Math.round(abs / 60) + "m" : abs < 86400 ? Math.round(abs / 3600) + "h" : Math.round(abs / 86400) + "d";
    return diff >= 0 ? label : label + " ago";
  };

  FL.copy = async function (value, label) {
    try {
      await navigator.clipboard.writeText(value);
      FL.toast((label || "Link") + " copied.");
    } catch (e) {
      window.prompt("Copy this:", value);
    }
  };

  FL.confirm = function (message) { return window.confirm(message); };

  FL.form = function (form) {
    var out = {};
    new FormData(form).forEach(function (value, key) { if (typeof value === "string") out[key] = value; });
    return out;
  };

  FL.busy = function (button, on) {
    if (!button) return;
    button.disabled = on;
    if (on) { button.dataset.label = button.textContent; button.textContent = "Working…"; }
    else if (button.dataset.label) button.textContent = button.dataset.label;
  };

  FL.secretBox = function (label, value) {
    return FL.h("div", { class: "secret", role: "status" },
      FL.h("strong", { text: label }),
      FL.h("code", { text: value }),
      FL.h("button", { type: "button", class: "small secondary", text: "Copy", onclick: function () { FL.copy(value, label); } }));
  };

  // WebAuthn JSON helpers for the passkey ceremonies.
  function fromB64url(s) {
    var pad = "=".repeat((4 - (s.length % 4)) % 4);
    var bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + pad);
    var buf = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf.buffer;
  }
  function toB64url(buf) {
    var bytes = new Uint8Array(buf), s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  FL.passkeyCreate = async function (options) {
    var pk = Object.assign({}, options);
    pk.challenge = fromB64url(pk.challenge);
    pk.user = Object.assign({}, pk.user, { id: fromB64url(pk.user.id) });
    if (pk.excludeCredentials) pk.excludeCredentials = pk.excludeCredentials.map(function (c) { return Object.assign({}, c, { id: fromB64url(c.id) }); });
    var cred = await navigator.credentials.create({ publicKey: pk });
    var r = cred.response;
    return {
      id: cred.id, rawId: toB64url(cred.rawId), type: cred.type,
      response: { clientDataJSON: toB64url(r.clientDataJSON), attestationObject: toB64url(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] },
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {}
    };
  };
  FL.passkeyGet = async function (options) {
    var pk = Object.assign({}, options);
    pk.challenge = fromB64url(pk.challenge);
    if (pk.allowCredentials) pk.allowCredentials = pk.allowCredentials.map(function (c) { return Object.assign({}, c, { id: fromB64url(c.id) }); });
    var cred = await navigator.credentials.get({ publicKey: pk });
    var r = cred.response;
    return {
      id: cred.id, rawId: toB64url(cred.rawId), type: cred.type,
      response: {
        clientDataJSON: toB64url(r.clientDataJSON), authenticatorData: toB64url(r.authenticatorData),
        signature: toB64url(r.signature), userHandle: r.userHandle ? toB64url(r.userHandle) : undefined
      },
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {}
    };
  };
  FL.passkeysSupported = function () { return !!(window.PublicKeyCredential && navigator.credentials); };

  FL.tabs = function (root, onShow) {
    var buttons = Array.prototype.slice.call(root.querySelectorAll("[role=tab]"));
    if (!buttons.length) return function () {};
    buttons.forEach(function (b) {
      if (!b.id) b.id = "tab-" + b.dataset.tab;
      b.setAttribute("aria-controls", "panel-" + b.dataset.tab);
      var panel = document.getElementById("panel-" + b.dataset.tab);
      if (panel) panel.setAttribute("aria-labelledby", b.id);
    });
    function show(name, push) {
      buttons.forEach(function (b) {
        var on = b.dataset.tab === name;
        b.setAttribute("aria-selected", on ? "true" : "false");
        b.tabIndex = on ? 0 : -1;
        var panel = document.getElementById("panel-" + b.dataset.tab);
        if (panel) panel.hidden = !on;
      });
      if (push) history.replaceState(null, "", "#" + name);
      if (onShow) onShow(name);
    }
    function activate(index) {
      var b = buttons[(index + buttons.length) % buttons.length];
      show(b.dataset.tab, true);
      b.focus();
    }
    buttons.forEach(function (b, i) {
      b.addEventListener("click", function () { show(b.dataset.tab, true); });
      b.addEventListener("keydown", function (e) {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); activate(i + 1); }
        else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); activate(i - 1); }
        else if (e.key === "Home") { e.preventDefault(); activate(0); }
        else if (e.key === "End") { e.preventDefault(); activate(buttons.length - 1); }
      });
    });
    // A same-page link such as /dashboard#account only changes the hash,
    // so re-show instead of waiting for a fresh load.
    window.addEventListener("hashchange", function () {
      var name = location.hash.slice(1);
      if (buttons.some(function (b) { return b.dataset.tab === name; })) show(name, false);
    });
    var initial = location.hash.slice(1);
    show(buttons.some(function (b) { return b.dataset.tab === initial; }) ? initial : buttons[0].dataset.tab, false);
    return show;
  };
})();
`;
