/** The signed-in dashboard, served at /assets/dashboard.js. */
export const DASHBOARD_JS = String.raw`
(function () {
  "use strict";
  var FL = window.FL, h = FL.h;
  var state = { me: null, teams: [], scopePicked: false, next: null, allShares: [], sortKey: null, sortDir: "asc", filterChip: "all", loadedQuery: "", selected: new Set(), traffic: new Map() };
  var root = document.getElementById("dashboard");
  if (!root) return;
  var isAdmin = root.dataset.admin === "1";

  function teamOptions(select, includeNone, noneLabel) {
    var keep = select.value;
    select.replaceChildren();
    if (includeNone) select.append(h("option", { value: "", text: noneLabel || "Just me (personal)" }));
    state.teams.forEach(function (t) { select.append(h("option", { value: t.id, text: t.name })); });
    if (keep) select.value = keep;
  }

  function dayChoices(kind) {
    var list = kind === "link" ? [["1", "1 day"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["180", "180 days"]] : [["1", "1 day"], ["3", "3 days"], ["7", "7 days"]];
    if (isAdmin) list = list.concat(kind === "link" ? [["365", "1 year"], ["forever", "Never expires"]] : [["30", "30 days"], ["365", "1 year"], ["forever", "Never expires"]]);
    return list;
  }

  function daysOptions(select, kind) {
    select.replaceChildren();
    dayChoices(kind).forEach(function (o) { select.append(h("option", { value: o[0], text: o[1] })); });
    select.value = kind === "link" ? "30" : "3";
  }

  function extendOptions(select, kind) {
    select.replaceChildren(h("option", { value: "", text: "Don't extend" }));
    dayChoices(kind).forEach(function (o) { select.append(h("option", { value: o[0], text: o[1] })); });
  }

  async function loadMe() {
    state.me = await FL.api("GET", "/api/me");
    var usage = state.me.usage, quota = state.me.quotas.storage_bytes;
    var box = document.getElementById("usage");
    var counted = typeof usage.quota_bytes === "number" ? usage.quota_bytes : usage.bytes;
    var pct = quota ? Math.min(100, Math.round((counted / quota) * 100)) : 0;
    var usageKids = [h("p", { class: "small muted" }, usage.shares + " live share" + (usage.shares === 1 ? "" : "s") + ", " + FL.bytes(counted) + (quota ? " of " + FL.bytes(quota) + " used." : " used.  No storage limit."))];
    if (quota) usageKids.push(h("div", { class: "meter", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) }, h("span", { style: "width:" + pct + "%" })));
    box.replaceChildren.apply(box, usageKids);
    document.getElementById("hello").textContent = "Hello, " + state.me.user.display_name;
  }

  async function loadTeams() {
    state.teams = (await FL.api("GET", "/api/teams")).teams;
    var scope = document.getElementById("share-scope");
    var keep = scope.value;
    scope.replaceChildren(h("option", { value: "mine", text: "My Shares" }));
    if (state.teams.length) scope.append(h("option", { value: "teams", text: "Shares From My Teams" }));
    if (state.me && state.me.bots && state.me.bots.count) scope.append(h("option", { value: "bots", text: "My Bots' Shares" }));
    state.teams.forEach(function (t) { scope.append(h("option", { value: "team:" + t.id, text: "Team: " + t.name })); });
    if (isAdmin) scope.append(h("option", { value: "all", text: "Everyone (Admin)" }));
    // Default view (FL-83): a viewer who belongs to a team lands on the team
    // scope, not only their own shares.  A scope the viewer picked themselves
    // is kept, and "mine" stays the fallback for teamless viewers.
    if (state.scopePicked && keep) scope.value = keep;
    else if (state.teams.length) scope.value = "teams";
    if (!scope.value) scope.value = "mine";
    document.querySelectorAll("select[data-teams]").forEach(function (s) { teamOptions(s, true); });
    document.querySelectorAll("select[data-teams-required]").forEach(function (s) { teamOptions(s, true, "No team"); });
    if (state.me && state.me.user && state.me.user.default_team_id) {
      var ft = document.getElementById("files-team"), lt = document.getElementById("link-team");
      if (ft && !ft.value) ft.value = state.me.user.default_team_id;
      if (lt && !lt.value) lt.value = state.me.user.default_team_id;
    }
  }

  // Shares
  function rowMenu(actions, name) {
    return h("details", { class: "rowmenu" },
      h("summary", { "aria-label": name ? "Actions for " + name : "Row Actions", title: "Row Actions", text: "…" }),
      actions);
  }

  function shareRow(share) {
    var expires = share.expires_at ? h("span", { title: FL.when(share.expires_at) }, FL.compact(share.expires_at)) : h("span", { class: "pill green", text: "Never" });
    var kind = share.kind === "link" ? h("span", { class: "pill", text: "Link" }) : h("span", { class: "pill gray", text: share.file_count + " file" + (share.file_count === 1 ? "" : "s") + " · " + FL.bytes(share.total_bytes) });
    var tags = [kind];
    if (share.has_password) tags.push(h("span", { class: "pill amber", text: "Password" }));
    if (share.team) tags.push(h("span", { class: "pill", title: share.team.access === "edit" ? "Team members can view and edit" : "Team members can view", text: (share.team.name || "Team") + (share.team.access === "edit" ? " · edit" : " · view") }));
    else {
      tags.push(h("span", { class: "pill gray", text: "Personal" }));
      if (state.me && (state.me.bots?.fleet_owner || (state.me.bots?.count > 0 && share.owner && share.owner.id === state.me.user.id))) {
        tags.push(h("span", { class: "pill blue", title: "Editable by your fleet agents", text: "Agent-Editable" }));
      }
    }
    var actions = h("div", { class: "actions" },
      h("button", { type: "button", class: "small secondary", text: "Copy", onclick: function () { FL.copy(share.url); FL.toast("Copied " + share.slug + " link to clipboard."); } }),
      h("a", { class: "button small secondary", href: share.url, target: "_blank", rel: "noopener", text: "Open" }));
    if (share.can_manage) actions.append(h("button", { type: "button", class: "small secondary", text: "Rename", title: "Rename this link", onclick: function () { quickRename(share); } }));
    if (share.can_edit || share.can_manage) actions.append(h("button", { type: "button", class: "small secondary", text: "Modify", title: "Modify expiration", onclick: function () { quickExtend(share); } }));
    var sharing = sharingControl(share);
    if (sharing) actions.append(sharing);
    if (share.can_edit || share.can_manage) actions.append(h("button", { type: "button", class: "small secondary", text: "Edit", onclick: function () { openEditor(share, row); } }));
    actions.append(h("button", { type: "button", class: "small secondary", text: "Stats", onclick: function () { openStats(share, row); } }));
    if (share.can_manage) actions.append(h("button", { type: "button", class: "small danger", text: "Delete", title: "Delete share early", onclick: function () { remove(share); } }));
    var selectable = Boolean(share.can_edit || share.can_manage);
    var box = h("input", { type: "checkbox", class: "share-select", "aria-label": "Select " + share.slug, "data-slug": share.slug, disabled: !selectable, checked: state.selected.has(share.slug), onchange: function () {
      if (box.checked) state.selected.add(share.slug); else state.selected.delete(share.slug);
      renderBulkBar();
      syncSelectAll();
    } });
    var hit = h("label", { class: "select-hit" }, box);
    var traffic = state.traffic.get(share.slug);
    var mobileExpiry = share.expires_at
      ? h("time", { datetime: share.expires_at, title: FL.when(share.expires_at), text: "Expires in " + FL.compact(share.expires_at) })
      : "Never Expires";
    var posted = share.created_at
      ? h("time", { class: "small muted", datetime: share.created_at, text: "Posted " + FL.when(share.created_at) })
      : null;
    var row = h("tr", null,
      h("td", { class: "select-col" }, hit),
      h("td", null,
        h("a", { href: share.url, target: "_blank", rel: "noopener", class: "mono slug-a", text: share.slug }, FL.openIcon()),
        share.title ? h("div", { class: "small muted", text: share.title }) : null,
        share.kind === "link" ? h("div", { class: "small muted", text: "→ " + share.target_url }) : null,
        posted ? h("div", null, posted) : null,
        h("div", { class: "small muted mobile-expiry", "aria-hidden": "true" }, mobileExpiry)),
      h("td", null, tags),
      h("td", { class: "hide-sm" }, share.owner && share.owner.display_name ? share.owner.display_name : ""),
      h("td", { class: "small num hide-sm", title: "Views in the last 30 days", text: traffic ? String(traffic.views) : "" }),
      h("td", { class: "small num hide-sm", title: "Downloads in the last 30 days", text: traffic ? String(traffic.downloads) : "" }),
      h("td", null, expires),
      h("td", { class: "row-actions" }, rowMenu(actions, share.slug)));
    return row;
  }

  // Only one inline editor or stats panel is open at a time.
  function closeTransient(except) {
    document.querySelectorAll("tr.editor-row, tr.stats-row").forEach(function (row) {
      if (row !== except) row.remove();
    });
  }

  function localInput(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  var fieldSeq = 0;
  function field(label, input, hint) {
    if (input && input.tagName && !input.id) {
      var base = (input.getAttribute("name") || "field").replace(/[^A-Za-z0-9_-]+/g, "-");
      input.id = "fld-" + base + "-" + (++fieldSeq);
    }
    var hintEl = null;
    if (hint && input && input.id) {
      hintEl = h("div", { class: "small muted", id: input.id + "-hint", text: hint });
      var described = input.getAttribute("aria-describedby");
      input.setAttribute("aria-describedby", described ? described + " " + hintEl.id : hintEl.id);
    } else if (hint) {
      hintEl = h("div", { class: "small muted", text: hint });
    }
    return h("div", null, h("label", input && input.id ? { for: input.id, text: label } : { text: label }), input, hintEl);
  }

  function openEditor(share, row) {
    closeTransient();
    var manage = Boolean(share.can_manage), edit = Boolean(share.can_edit || manage);
    var extend = h("select", { name: "extend", disabled: !edit || !share.expires_at });
    extendOptions(extend, share.kind);
    var never = null, exact = null;
    var kids = [
      h("div", { class: "row" },
        field("Name", h("input", { type: "text", name: "slug", value: share.slug, maxlength: "64", autocomplete: "off", disabled: !manage }), "The name at the end of the link."),
        field("Title", h("input", { type: "text", name: "title", value: share.title || "", maxlength: "200", disabled: !edit })),
        field("Password", h("input", { type: "password", name: "password", autocomplete: "new-password", placeholder: share.has_password ? "Leave blank to keep it" : "Optional", disabled: !manage })),
        field("Extend by", extend, share.expires_at ? "The share will expire this many days from now." : "This share does not expire.")
      ),
      h("div", { class: "row" },
        field("Description", h("input", { type: "text", name: "description", value: share.description || "", maxlength: "500", disabled: !edit })),
        share.kind === "link" ? field("Destination", h("input", { type: "url", name: "url", value: share.target_url || "", maxlength: "2048", disabled: !edit })) : null,
        manage ? h("div", null, h("label", null, h("input", { type: "checkbox", name: "clear_password" }), " Remove the password")) : null
      )
    ];
    if (isAdmin && manage) {
      exact = h("input", { type: "datetime-local", name: "expires_at", value: localInput(share.expires_at) });
      never = h("input", { type: "checkbox", name: "never", checked: !share.expires_at, onchange: function () { exact.disabled = never.checked; } });
      exact.disabled = never.checked;
      kids.push(h("div", { class: "row" },
        field("Expires exactly (admin)", exact, "Overrides Extend by.  Uncheck Never expires to use it."),
        h("div", null, h("label", null, never, " Never expires"))
      ));
    }
    kids.push(h("p", { class: "small muted", text: "Renewals Used: " + share.renewals + "." }));
    var save = h("button", { type: "submit", text: "Save Changes" });
    var form = h("form", { onsubmit: function (e) { saveEditor(e, share, row, extend, never, exact, save); } },
      kids,
      h("div", { class: "actions mt" },
        save,
        h("button", { type: "button", class: "secondary", text: "Cancel", onclick: function () { editorRow.remove(); } })));
    var card = h("div", { class: "card" }, h("h3", { text: "Edit " + share.slug }), form);
    if (share.kind !== "link" && edit) {
      var filesBox = h("div", null, h("p", { class: "small muted", text: "Loading files…" }));
      card.append(h("h3", { class: "mt", text: "Files" }), filesBox);
      filesEditor(share, filesBox);
    }
    var editorRow = h("tr", { class: "editor-row" }, h("td", { colspan: "8" }, card));
    row.after(editorRow);
  }

  // Add files to, or remove files from, an existing share
  // (PUT/DELETE /api/shares/:slug/files/*path).
  function filesEditor(share, box) {
    FL.api("GET", "/api/shares/" + encodeURIComponent(share.slug)).then(function (data) {
      render(data.share);
    }).catch(function (err) {
      box.replaceChildren(h("p", { class: "notice error", text: err.message }));
    });

    function render(detail) {
      var files = detail.files || [];
      var kids = [];
      if (files.length) {
        kids.push(h("div", { class: "table-wrap" }, h("table", null, h("tbody", null, files.map(function (f) {
          return h("tr", null,
            h("td", null, h("a", { href: f.url, target: "_blank", rel: "noopener", class: "mono", text: f.path })),
            h("td", { class: "small muted", text: FL.bytes(f.size) }),
            h("td", { class: "row-actions" }, h("button", { type: "button", class: "small danger", text: "Remove", title: "Remove this file from the share", onclick: function () { removeFile(f); } })));
        })))));
      } else {
        kids.push(h("p", { class: "small muted", text: "No files yet." }));
      }
      var picker = h("input", { type: "file", name: "addfiles", multiple: true });
      var add = h("button", { type: "submit", class: "secondary", text: "Add Files" });
      var status = h("p", { class: "small muted" });
      kids.push(h("form", { class: "actions mt", onsubmit: function (e) { addFiles(e, picker, add, status); } }, picker, add), status);
      box.replaceChildren.apply(box, kids);
    }

    async function addFiles(e, picker, button, status) {
      e.preventDefault();
      var files = Array.prototype.slice.call(picker.files);
      if (!files.length) { FL.toast("Choose at least one file.", "error"); return; }
      FL.busy(button, true);
      try {
        for (var i = 0; i < files.length; i++) {
          var file = files[i];
          status.textContent = "Uploading " + (i + 1) + " of " + files.length + ": " + file.name;
          await uploadOne(share.slug, file, function (sent, total) {
            status.textContent = "Uploading " + (i + 1) + " of " + files.length + ": " + file.name + " (" + Math.round((sent / total) * 100) + "%)";
          });
        }
        FL.toast("Added " + files.length + " file" + (files.length === 1 ? "" : "s") + " to " + share.slug + ".");
        refresh();
      } catch (err) {
        FL.fail(err);
      } finally {
        status.textContent = "";
        FL.busy(button, false);
      }
    }

    async function removeFile(f) {
      if (!FL.confirm("Remove " + f.path + " from " + share.slug + "?\u00a0 Its link stops working.")) return;
      try {
        var path = f.path.split("/").map(encodeURIComponent).join("/");
        await FL.api("DELETE", "/api/shares/" + encodeURIComponent(share.slug) + "/files/" + path);
        FL.toast("Removed " + f.path + ".");
        refresh();
      } catch (err) { FL.fail(err); }
    }

    function refresh() {
      FL.api("GET", "/api/shares/" + encodeURIComponent(share.slug)).then(function (data) {
        render(data.share);
        loadShares(false).catch(FL.fail);
      }).catch(FL.fail);
    }
  }

  async function saveEditor(e, share, row, extendSelect, never, exact, button) {
    e.preventDefault();
    var form = e.currentTarget, f = FL.form(form);
    var body = {};
    if (share.can_manage) {
      var slug = String(f.slug || "").trim();
      if (!slug) { FL.toast("A share needs a name.", "error"); return; }
      if (slug !== share.slug) body.slug = slug;
      if (form.clear_password && form.clear_password.checked) body.password = null;
      else if (f.password) body.password = f.password;
    }
    if (share.can_edit || share.can_manage) {
      if ("title" in f && (f.title || "") !== (share.title || "")) body.title = f.title || "";
      if ("description" in f && (f.description || "") !== (share.description || "")) body.description = f.description || "";
      if (share.kind === "link" && "url" in f && f.url !== (share.target_url || "")) body.url = f.url;
    }
    if (never && never.checked) {
      if (share.expires_at) body.expires_at = null;
    } else if (exact && f.expires_at && f.expires_at !== localInput(share.expires_at)) {
      var when = new Date(f.expires_at);
      if (isNaN(when.getTime())) { FL.toast("Give a valid expiry date and time.", "error"); return; }
      body.expires_at = when.toISOString();
    }
    var extendBy = extendSelect && !extendSelect.disabled ? extendSelect.value : "";
    if (body.expires_at !== undefined) extendBy = "";
    // Renew sets the expiry to at least now + days; asking for a shorter life
    // than the share already has would spend a renewal and change nothing.
    if (extendBy && extendBy !== "forever" && share.expires_at) {
      var wanted = Date.now() + Number(extendBy) * 86_400_000;
      if (wanted <= Date.parse(share.expires_at) + 1000) {
        FL.toast("Pick an extension longer than the current expiry.", "error");
        return;
      }
    }
    if (!Object.keys(body).length && !extendBy) { FL.toast("Nothing changed."); return; }
    FL.busy(button, true);
    try {
      var updated = Object.keys(body).length
        ? (await FL.api("PATCH", "/api/shares/" + encodeURIComponent(share.slug), body)).share
        : share;
      if (extendBy) {
        var renewed = await FL.api("POST", "/api/shares/" + encodeURIComponent(updated.slug) + "/renew", { days: extendBy });
        FL.toast("Renewed " + updated.slug + " until " + FL.when(renewed.share.expires_at) + ".");
      } else {
        FL.toast("Saved " + updated.slug + ".");
      }
      var editor = row.nextElementSibling;
      if (editor && editor.classList.contains("editor-row")) editor.remove();
      loadShares(false).catch(FL.fail);
      loadMe().catch(FL.fail);
      if (loaded.shares) loadAnalytics().catch(FL.fail);
    } catch (err) {
      FL.fail(err);
    } finally {
      FL.busy(button, false);
    }
  }

  function metric(label, value) {
    return h("div", { class: "card" }, h("p", { class: "small muted", text: label }), h("p", { class: "metric", text: String(value) }));
  }

  function openStats(share, row) {
    var next = row.nextElementSibling;
    if (next && next.classList.contains("stats-row") && next.dataset.slug === share.slug) { next.remove(); return; }
    closeTransient();
    var cell = h("td", { colspan: "8" }, h("p", { class: "small muted", text: "Loading traffic…" }));
    var statsRow = h("tr", { class: "stats-row", "data-slug": share.slug }, cell);
    row.after(statsRow);
    FL.api("GET", "/api/shares/" + encodeURIComponent(share.slug) + "/analytics?days=30").then(function (data) {
      var kids = [
        h("div", { class: "actions split" },
          h("strong", { text: "Traffic for " + share.slug + " (last 30 days)" }),
          h("button", { type: "button", class: "small secondary", text: "Close", onclick: function () { statsRow.remove(); } })),
        h("p", { class: "small", text: data.totals.views + " views · " + data.totals.downloads + " downloads · " + FL.bytes(data.totals.bytes) + " served." })
      ];
      if (data.rows.length) {
        kids.push(h("div", { class: "table-wrap" }, h("table", null,
          h("thead", null, h("tr", null, h("th", { text: "Day" }), h("th", { text: "Views" }), h("th", { text: "Downloads" }), h("th", { text: "Bytes" }))),
          h("tbody", null, data.rows.slice().reverse().map(function (r) {
            return h("tr", null, h("td", { class: "small day", text: r.day }), h("td", { class: "small", text: String(r.views) }), h("td", { class: "small", text: String(r.downloads) }), h("td", { class: "small", text: FL.bytes(r.bytes) }));
          })))));
      } else {
        kids.push(h("p", { class: "small muted", text: "No traffic in the last 30 days." }));
      }
      cell.replaceChildren.apply(cell, kids);
    }).catch(function (err) {
      cell.replaceChildren(h("p", { class: "notice error", text: err.message }));
    });
  }

  function syncSelectAll() {
    var all = document.getElementById("share-select-all");
    if (!all) return;
    var boxes = Array.prototype.slice.call(document.querySelectorAll("#share-rows .share-select:not(:disabled)"));
    var picked = boxes.filter(function (b) { return b.checked; }).length;
    all.checked = boxes.length > 0 && picked === boxes.length;
    all.indeterminate = picked > 0 && picked < boxes.length;
  }

  function selectedShares() {
    return state.allShares.filter(function (s) { return state.selected.has(s.slug); });
  }

  function renderBulkBar() {
    var bar = document.getElementById("share-bulk");
    if (!bar) return;
    var shares = selectedShares();
    if (!shares.length) { bar.hidden = true; bar.replaceChildren(); return; }
    var modify = h("button", { type: "button", class: "small secondary", text: "Modify Expiration", onclick: bulkModify });
    var sharing = null;
    if (state.teams.length) {
      sharing = h("select", { class: "small", "aria-label": "Change sharing for the selected shares", onchange: function () { if (sharing.value !== "") bulkShare(sharing.value); sharing.value = ""; } },
        h("option", { value: "", text: "Change Sharing…", selected: true }));
      sharing.append(h("option", { value: "personal", text: "Personal (remove team access)" }));
      state.teams.forEach(function (t) {
        sharing.append(h("option", { value: t.id + "|edit", text: t.name + " · can edit" }));
        sharing.append(h("option", { value: t.id + "|view", text: t.name + " · view only" }));
      });
    }
    var del = h("button", { type: "button", class: "small danger", text: "Delete", onclick: bulkDelete });
    var clear = h("button", { type: "button", class: "small secondary", text: "Clear", onclick: function () { state.selected.clear(); renderShares(); } });
    var kids = [h("span", { class: "small", text: shares.length + " selected" }), modify];
    if (sharing) kids.push(sharing);
    kids.push(del, clear);
    bar.replaceChildren(...kids);
    bar.hidden = false;
  }

  async function bulkModify() {
    var shares = selectedShares().filter(function (s) { return s.can_edit || s.can_manage; });
    var skipped = state.selected.size - shares.length;
    if (!shares.length) { FL.toast("None of the selected shares can be modified.", "error"); return; }
    var choice = window.prompt("Modify expiration by how many days?\u00a0 Enter a number (e.g. 3, 7, 30, 90, 180" + (isAdmin ? ", or forever" : "") + "):", "7");
    if (choice == null) return;
    choice = choice.trim();
    if (!choice) return;
    var ok = 0, failed = 0;
    for (var i = 0; i < shares.length; i++) {
      try { await FL.api("POST", "/api/shares/" + encodeURIComponent(shares[i].slug) + "/renew", { days: choice }); ok++; }
      catch (err) { failed++; }
    }
    state.selected.clear();
    FL.toast("Modified expiration on " + ok + " share" + (ok === 1 ? "" : "s") + "." + (failed ? "  " + failed + " failed." : "") + (skipped ? "  " + skipped + " skipped (not yours to edit)." : ""), failed ? "error" : undefined);
    loadShares(false).catch(FL.fail);
  }

  async function bulkShare(value) {
    var parts = value === "personal" ? [""] : value.split("|");
    var body = parts[0] ? { team_id: parts[0], team_access: parts[1] } : { team_id: null };
    var shares = selectedShares();
    var ok = 0, failed = 0, firstError = null;
    for (var i = 0; i < shares.length; i++) {
      try { await FL.api("PATCH", "/api/shares/" + encodeURIComponent(shares[i].slug), body); ok++; }
      catch (err) { failed++; firstError = firstError || err; }
    }
    state.selected.clear();
    FL.toast((parts[0] ? "Shared " : "Made personal: ") + ok + " share" + (ok === 1 ? "" : "s") + "." + (failed ? "  " + failed + " failed" + (firstError ? " (" + firstError.message + ")" : "") + "." : ""), failed ? "error" : undefined);
    loadShares(false).catch(FL.fail);
  }

  async function bulkDelete() {
    var shares = selectedShares().filter(function (s) { return s.can_manage; });
    var skipped = state.selected.size - shares.length;
    if (!shares.length) { FL.toast("None of the selected shares can be deleted.", "error"); return; }
    if (!FL.confirm("Delete " + shares.length + " share" + (shares.length === 1 ? "" : "s") + " early and remove all files?\u00a0 The links stop working immediately." + (skipped ? "\u00a0 " + skipped + " selected share" + (skipped === 1 ? "" : "s") + " will be skipped." : ""))) return;
    var ok = 0, failed = 0;
    for (var i = 0; i < shares.length; i++) {
      try { await FL.api("DELETE", "/api/shares/" + encodeURIComponent(shares[i].slug)); ok++; }
      catch (err) { failed++; }
    }
    state.selected.clear();
    FL.toast("Deleted " + ok + " share" + (ok === 1 ? "" : "s") + " early." + (failed ? "  " + failed + " failed." : "") + (skipped ? "  " + skipped + " skipped (not yours to delete)." : ""), failed ? "error" : undefined);
    loadShares(false).catch(FL.fail);
    loadMe().catch(FL.fail);
  }

  function renderShares() {
    var list = state.allShares.slice();
    if (state.filterChip === "files") list = list.filter(function (s) { return s.kind !== "link"; });
    else if (state.filterChip === "link") list = list.filter(function (s) { return s.kind === "link"; });
    else if (state.filterChip === "personal") list = list.filter(function (s) { return !s.team; });
    else if (state.filterChip === "team") list = list.filter(function (s) { return Boolean(s.team); });
    else if (state.filterChip === "forever") list = list.filter(function (s) { return s.expires_at === null; });
    else if (state.filterChip === "password") list = list.filter(function (s) { return Boolean(s.has_password); });

    // Bulk actions only ever act on what is on screen: drop selections the
    // active chip or search filter has hidden, before the bar counts them.
    var visible = new Set(list.map(function (s) { return s.slug; }));
    Array.from(state.selected).forEach(function (slug) { if (!visible.has(slug)) state.selected.delete(slug); });

    if (state.sortKey) {
      list.sort(function (a, b) {
        var res = 0;
        if (state.sortKey === "name") {
          var nameA = (a.title || a.slug).toLowerCase();
          var nameB = (b.title || b.slug).toLowerCase();
          res = nameA.localeCompare(nameB);
        } else if (state.sortKey === "contents") {
          var sizeA = a.kind === "link" ? -1 : Number(a.total_bytes || 0);
          var sizeB = b.kind === "link" ? -1 : Number(b.total_bytes || 0);
          res = sizeA - sizeB;
        } else if (state.sortKey === "owner") {
          var ownA = ((a.owner && a.owner.display_name) || "").toLowerCase();
          var ownB = ((b.owner && b.owner.display_name) || "").toLowerCase();
          res = ownA.localeCompare(ownB);
        } else if (state.sortKey === "views" || state.sortKey === "downloads") {
          var statA = state.traffic.get(a.slug), statB = state.traffic.get(b.slug);
          res = ((statA && statA[state.sortKey]) || 0) - ((statB && statB[state.sortKey]) || 0);
        } else if (state.sortKey === "expires") {
          if (a.expires_at == null || b.expires_at == null) {
            res = Number(a.expires_at == null) - Number(b.expires_at == null);
          } else {
            res = Date.parse(a.expires_at) - Date.parse(b.expires_at);
          }
        }
        return state.sortDir === "desc" ? -res : res;
      });
    }

    document.querySelectorAll("#panel-shares th[data-sort]").forEach(function (th) {
      var k = th.dataset.sort;
      var indicator = th.querySelector(".sort-indicator");
      indicator.textContent = "↕";
      th.classList.remove("sort-asc", "sort-desc");
      th.removeAttribute("aria-sort");
      if (k === state.sortKey) {
        indicator.textContent = state.sortDir === "desc" ? "▼" : "▲";
        th.setAttribute("aria-sort", state.sortDir === "desc" ? "descending" : "ascending");
        th.classList.add(state.sortDir === "desc" ? "sort-desc" : "sort-asc");
      }
    });

    var summaryEl = document.getElementById("share-summary");
    if (summaryEl && !shareLoading && !shareFailed) {
      var totalBytes = list.reduce(function (sum, s) { return sum + (Number(s.total_bytes) || 0); }, 0);
      var loadedCount = state.allShares.length;
      var count = list.length + (loadedCount === list.length ? "" : " of " + loadedCount);
      var label = loadedCount === 1 ? "share" : "shares";
      summaryEl.textContent = "Showing " + count + " " + label + " (" + FL.bytes(totalBytes) + ")" +
        (state.next ? " · More available" : "");
    }

    var body = document.getElementById("share-rows");
    body.replaceChildren();
    list.forEach(function (s) { body.append(shareRow(s)); });
    var empty = document.getElementById("share-empty");
    empty.hidden = shareLoading || shareFailed || list.length > 0;
    empty.textContent = state.filterChip !== "all"
      ? state.next ? "None of the loaded shares match this filter.\u00a0 Load more to check the next page." : "No shares match this filter."
      : state.loadedQuery ? "No shares match your search."
      : state.shareScope === "mine" ? "You have no active shares.\u00a0 Use New Share to make a link."
      : "No active shares in this scope.";
    syncSelectAll();
    renderBulkBar();
  }

  // Who sees a share.  The owner moves it between the personal side and a
  // team; a team owner or admin changes only the team's access level.  The
  // owner never changes.
  function sharingControl(share) {
    var me = state.me && state.me.user;
    var isOwner = me && (share.owner && share.owner.id === me.id || me.role === "admin");
    var current = share.team ? share.team.id + "|" + share.team.access : "";
    var options = [];
    if (isOwner) {
      options.push(h("option", { value: "", text: "Personal", selected: !share.team }));
      var teams = state.teams.slice();
      if (share.team && !teams.some(function (t) { return t.id === share.team.id; })) teams.push({ id: share.team.id, name: share.team.name || "Team" });
      teams.forEach(function (t) {
        ["edit", "view"].forEach(function (level) {
          var value = t.id + "|" + level;
          options.push(h("option", { value: value, text: t.name + (level === "edit" ? " · can edit" : " · view only"), selected: value === current }));
        });
      });
      if (options.length === 1) return null;
    } else if (share.can_manage && share.team) {
      ["edit", "view"].forEach(function (level) {
        var value = share.team.id + "|" + level;
        options.push(h("option", { value: value, text: (share.team.name || "Team") + (level === "edit" ? " · can edit" : " · view only"), selected: value === current }));
      });
    } else {
      return null;
    }
    return h("select", { class: "small sharing", "aria-label": "Team access for " + share.slug, onchange: async function (e) {
      var parts = e.target.value.split("|");
      var body = parts[0] ? { team_id: parts[0], team_access: parts[1] } : { team_id: null };
      if (!isOwner) body = { team_access: parts[1] };
      try {
        await FL.api("PATCH", "/api/shares/" + encodeURIComponent(share.slug), body);
        FL.toast(parts[0] ? "Shared with the team (" + (parts[1] === "edit" ? "can edit" : "view only") + ").\u00a0 You still own it." : "Removed team access to " + share.slug + ".");
        loadShares(false);
      } catch (err) { FL.fail(err); loadShares(false); }
    } }, options);
  }

  var shareSeq = 0, shareLoading = false, shareFailed = false, retryAppend = false;
  async function loadShares(append) {
    var scope = document.getElementById("share-scope").value || "mine";
    var query = document.getElementById("share-q").value.trim();
    var changed = state.shareScope !== scope || state.loadedQuery !== query;
    if (changed) append = false;
    if (append && (shareLoading || !state.next)) return;
    var seq = ++shareSeq;
    var params = new URLSearchParams();
    if (scope.indexOf("team:") === 0) { params.set("scope", "team"); params.set("team_id", scope.slice(5)); }
    else params.set("scope", scope);
    if (query) params.set("q", query);
    if (append) params.set("before", state.next);

    var more = document.getElementById("share-more");
    var summary = document.getElementById("share-summary");
    var error = document.getElementById("share-error");
    shareLoading = true;
    shareFailed = false;
    error.hidden = true;
    more.disabled = true;
    summary.textContent = append ? "Loading More Shares…" : "Loading Shares…";
    document.getElementById("share-empty").hidden = true;
    if (changed) {
      state.allShares = [];
      state.selected.clear();
      state.next = null;
      more.hidden = true;
      renderShares();
    }

    try {
      var data = await FL.api("GET", "/api/shares?" + params.toString());
      if (seq !== shareSeq) return;
      state.allShares = append ? state.allShares.concat(data.shares) : data.shares;
      state.next = data.next;
      state.shareScope = scope;
      state.loadedQuery = query;
      more.hidden = !data.next;
      if (!append) loadTraffic(scope).catch(function () {});
    } catch (err) {
      if (seq !== shareSeq) return;
      shareFailed = true;
      retryAppend = append;
      summary.textContent = "";
      document.getElementById("share-error-message").textContent = append
        ? "Couldn’t load more shares."
        : "Couldn’t load shares.";
      error.hidden = false;
    } finally {
      if (seq === shareSeq) {
        shareLoading = false;
        more.disabled = shareFailed;
        renderShares();
      }
    }
  }

  // One short-lived analytics response feeds both the head metrics and the
  // per-slug traffic map, so a dashboard open or a bulk action does not run
  // the full share_stats aggregation twice.  Each caller also carries a
  // request sequence, so an older response can never overwrite a newer one.
  var analyticsCache = { key: null, at: 0, data: null };
  async function fetchAnalytics(days, scope) {
    var key = days + "|" + scope;
    if (analyticsCache.key === key && Date.now() - analyticsCache.at < 5000) return analyticsCache.data;
    var data = await FL.api("GET", "/api/analytics?days=" + encodeURIComponent(days) + "&scope=" + encodeURIComponent(scope));
    analyticsCache = { key: key, at: Date.now(), data: data };
    return data;
  }

  // Per-slug views/downloads for the table, from the same 30-day analytics the
  // Traffic section shows.  Cells stay blank for shares outside the window.
  var trafficSeq = 0;
  async function loadTraffic(shareScope) {
    var seq = ++trafficSeq;
    var analyticsScope = shareScope === "all" ? "all" : shareScope === "bots" ? "bots" : shareScope === "mine" ? "mine" : "teams";
    var data = await fetchAnalytics("30", analyticsScope);
    if (seq !== trafficSeq) return;
    state.traffic = new Map((data.shares || []).map(function (s) { return [s.slug, s]; }));
    renderShares();
  }

  async function quickRename(share) {
    var next = window.prompt("Rename " + share.slug + " to a new name:", share.slug);
    if (next == null) return;
    next = next.trim().toLowerCase();
    if (!next || next === share.slug) return;
    try {
      var res = await FL.api("PATCH", "/api/shares/" + encodeURIComponent(share.slug), { slug: next });
      FL.toast("Renamed to " + res.slug + ".");
      loadShares(false).catch(FL.fail);
    } catch (err) { FL.fail(err); }
  }

  async function quickExtend(share) {
    var choice = window.prompt("Modify " + share.slug + " expiration by how many days?\u00a0 Enter a number (e.g. 3, 7, 30, 90, 180" + (isAdmin ? ", or forever" : "") + "):", "7");
    if (choice == null) return;
    choice = choice.trim();
    if (!choice) return;
    try {
      var res = await FL.api("POST", "/api/shares/" + encodeURIComponent(share.slug) + "/renew", { days: choice });
      FL.toast("Modified " + share.slug + " expiration until " + FL.when(res.share.expires_at) + ".");
      loadShares(false).catch(FL.fail);
    } catch (err) { FL.fail(err); }
  }

  async function remove(share) {
    if (!FL.confirm("Delete " + share.slug + " early and remove all files?\u00a0 The link stops working immediately.")) return;
    try {
      await FL.api("DELETE", "/api/shares/" + encodeURIComponent(share.slug));
      FL.toast("Deleted " + share.slug + " early.");
      loadShares(false);
      loadMe();
    } catch (err) { FL.fail(err); }
  }

  // Analytics
  function analyticsValue(id) {
    var el = document.getElementById(id);
    return el ? el.value : "";
  }

  var analyticsSeq = 0;
  async function loadAnalytics() {
    var seq = ++analyticsSeq;
    var summary = document.getElementById("analytics-summary");
    if (!summary) return;
    var days = analyticsValue("analytics-days") || "30";
    // One "Show" control: the shares list picks the scope, and the traffic pills follow it
    // when it is one traffic can be counted for.
    var picked = analyticsValue("share-scope");
    var scope = picked === "teams" || picked === "all" ? picked : "mine";
    var data = await fetchAnalytics(days, scope);
    if (seq !== analyticsSeq) return;
    summary.replaceChildren(
      metric("Views", data.totals.views),
      metric("Downloads", data.totals.downloads),
      metric("Traffic", FL.bytes(data.totals.bytes)),
      metric("Shares w/ Traffic", data.totals.shares)
    );
    var top = document.getElementById("analytics-top");
    top.replaceChildren();
    data.top.forEach(function (s) {
      var known = state.allShares.filter(function (x) { return x.slug === s.slug; })[0];
      top.append(h("tr", null,
        h("td", null,
          h("a", { href: known ? known.url : "/" + s.slug, target: "_blank", rel: "noopener", class: "mono", text: s.slug }),
          s.title ? h("div", { class: "small muted", text: s.title }) : null),
        h("td", { class: "small", text: String(s.views) }),
        h("td", { class: "small", text: String(s.downloads) }),
        h("td", { class: "small", text: FL.bytes(s.bytes) })));
    });
    document.getElementById("analytics-top-empty").hidden = data.top.length > 0;
    top.closest(".table-wrap").hidden = data.top.length === 0;
    var series = document.getElementById("analytics-series");
    series.replaceChildren();
    data.series.slice().reverse().forEach(function (r) {
      series.append(h("tr", null,
        h("td", { class: "small mono day", text: r.day }),
        h("td", { class: "small", text: String(r.views) }),
        h("td", { class: "small", text: String(r.downloads) }),
        h("td", { class: "small", text: FL.bytes(r.bytes) })));
    });
    document.getElementById("analytics-series-empty").hidden = data.series.length > 0;
    series.closest(".table-wrap").hidden = data.series.length === 0;
    if (isAdmin) await loadCloudflare();
  }

  async function loadCloudflare() {
    var body = document.getElementById("cf-body");
    if (!body) return;
    var days = analyticsValue("cf-days") || "7";
    body.replaceChildren(h("p", { class: "small muted", text: "Loading Cloudflare traffic…" }));
    try {
      var data = await FL.api("GET", "/api/admin/analytics/cloudflare?days=" + encodeURIComponent(days));
      if (!data.configured) {
        body.replaceChildren(h("p", { class: "small muted", text: "Not configured.  Add CF_ANALYTICS_TOKEN and CF_ZONE_ID as Worker secrets to show Cloudflare's zone totals here." }));
        return;
      }
      var t = data.totals || {};
      var cached = t.requests ? Math.round((t.cached_requests / t.requests) * 100) : 0;
      var kids = [
        h("div", { class: "grid" },
          metric("Requests", t.requests || 0),
          metric("Page Views", t.page_views || 0),
          metric("Traffic", FL.bytes(t.bytes || 0)),
          metric("Threats Blocked", t.threats || 0)),
        h("p", { class: "small muted", text: cached + "% of requests came from cache.  Free-plan zones keep a short history, so older ranges can be unavailable." })
      ];
      if (data.rows && data.rows.length) {
        kids.push(h("div", { class: "table-wrap" }, h("table", null,
          h("thead", null, h("tr", null, h("th", { text: "Day" }), h("th", { text: "Requests" }), h("th", { text: "Visitors" }), h("th", { text: "Traffic" }), h("th", { text: "Cache" }))),
          h("tbody", null, data.rows.slice().reverse().map(function (r) {
            return h("tr", null,
              h("td", { class: "small mono day", text: r.date || "" }),
              h("td", { class: "small", text: String(r.requests) }),
              h("td", { class: "small", text: String(r.uniques) }),
              h("td", { class: "small", text: FL.bytes(r.bytes) }),
              h("td", { class: "small", text: (r.requests ? Math.round((r.cached_requests / r.requests) * 100) : 0) + "%" }));
          })))));
      } else {
        kids.push(h("p", { class: "small muted", text: "No Cloudflare traffic in this window." }));
      }
      body.replaceChildren.apply(body, kids);
    } catch (err) {
      body.replaceChildren(h("p", { class: "notice error", text: err.message }));
    }
  }

  // The Cloudflare edge refuses request bodies over ~100 MB before the worker
  // runs, so files this size and up travel as 32 MB R2 multipart parts.
  var MULTIPART_MIN_BYTES = 64 * 1024 * 1024;

  async function uploadOne(slug, file, onProgress) {
    var path = (file.webkitRelativePath || file.name).split("/").map(encodeURIComponent).join("/");
    var type = file.type || "application/octet-stream";
    if (file.size < MULTIPART_MIN_BYTES) {
      var res = await fetch("/api/shares/" + encodeURIComponent(slug) + "/files/" + path, {
        method: "PUT", credentials: "same-origin", body: file,
        headers: { "Content-Type": type, Accept: "application/json" }
      });
      if (!res.ok) {
        var err = await res.json().catch(function () { return {}; });
        throw new Error((err.error || "Upload failed.") + "  (" + file.name + ")");
      }
      return;
    }
    var started = await FL.api("POST", "/api/shares/" + encodeURIComponent(slug) + "/multipart/start/" + path, { size: file.size, content_type: type });
    var uploadId = started.upload.upload_id;
    var partSize = started.upload.part_size || 32 * 1024 * 1024;
    var parts = [];
    try {
      var partNumber = 1;
      for (var offset = 0; offset < file.size; offset += partSize, partNumber++) {
        var chunk = file.slice(offset, Math.min(offset + partSize, file.size));
        var p = await fetch("/api/shares/" + encodeURIComponent(slug) + "/multipart/part/" + path + "?upload=" + encodeURIComponent(uploadId) + "&part=" + partNumber, {
          method: "PUT", credentials: "same-origin", body: chunk,
          headers: { "Content-Type": "application/octet-stream", Accept: "application/json" }
        });
        if (!p.ok) {
          var perr = await p.json().catch(function () { return {}; });
          throw new Error((perr.error || "Upload failed.") + "  (" + file.name + ", part " + partNumber + ")");
        }
        var pdata = await p.json();
        parts.push({ part_number: partNumber, etag: pdata.part.etag });
        if (onProgress) onProgress(Math.min(offset + chunk.size, file.size), file.size);
      }
    } catch (failed) {
      await FL.api("POST", "/api/shares/" + encodeURIComponent(slug) + "/multipart/abort/" + path, { upload_id: uploadId }).catch(function () {});
      throw failed;
    }
    await FL.api("POST", "/api/shares/" + encodeURIComponent(slug) + "/multipart/complete/" + path, { upload_id: uploadId, parts: parts });
  }

  // New share
  function result(box, share, extra) {
    box.replaceChildren(h("div", { class: "notice ok" },
      h("strong", { text: "Ready.  " }), h("a", { href: share.url, target: "_blank", rel: "noopener", class: "mono", text: share.url }), " ",
      h("button", { type: "button", class: "small secondary", text: "Copy", onclick: function () { FL.copy(share.url); } }),
      extra ? h("div", { class: "small", text: extra }) : null));
  }

  function shareFields(form) {
    var f = FL.form(form);
    var body = { days: f.days };
    if (f.slug && f.slug.trim()) body.slug = f.slug.trim();
    if (f.password) body.password = f.password;
    if (f.title && f.title.trim()) body.title = f.title.trim();
    if (f.team_id) { body.team_id = f.team_id; body.team_access = f.team_access || "edit"; }
    return body;
  }

  async function uploadFiles(e) {
    e.preventDefault();
    var form = e.currentTarget, button = form.querySelector("button[type=submit]");
    var box = document.getElementById("new-files-result");
    var files = Array.prototype.slice.call(form.files.files);
    if (!files.length) { FL.toast("Choose at least one file.", "error"); return; }
    FL.busy(button, true);
    var share = null;
    try {
      share = (await FL.api("POST", "/api/shares", shareFields(form))).share;
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        box.replaceChildren(h("p", { class: "small muted", text: "Uploading " + (i + 1) + " of " + files.length + ": " + file.name }));
        await uploadOne(share.slug, file, function (sent, total) {
          box.replaceChildren(h("p", { class: "small muted", text: "Uploading " + (i + 1) + " of " + files.length + ": " + file.name + " (" + Math.round((sent / total) * 100) + "%)" }));
        });
      }
      var detail = (await FL.api("GET", "/api/shares/" + encodeURIComponent(share.slug))).share;
      result(box, detail, detail.expires_at ? "Expires " + FL.when(detail.expires_at) + "." : "Never expires.");
      form.reset();
      daysOptions(form.days, "files");
      loadShares(false);
      loadMe();
    } catch (err) {
      if (share) await FL.api("DELETE", "/api/shares/" + encodeURIComponent(share.slug)).catch(function () {});
      box.replaceChildren();
      FL.fail(err);
    } finally {
      FL.busy(button, false);
    }
  }

  async function createLink(e) {
    e.preventDefault();
    var form = e.currentTarget, button = form.querySelector("button[type=submit]");
    var body = shareFields(form);
    body.url = form.url.value.trim();
    FL.busy(button, true);
    try {
      var share = (await FL.api("POST", "/api/links", body)).share;
      result(document.getElementById("new-link-result"), share, "Opens " + share.target_url);
      form.reset();
      daysOptions(form.days, "link");
      loadShares(false);
      loadMe();
    } catch (err) { FL.fail(err); } finally { FL.busy(button, false); }
  }

  // Tokens
  async function loadTokens() {
    var data = await FL.api("GET", "/api/tokens");
    var body = document.getElementById("token-rows");
    body.replaceChildren();
    data.tokens.forEach(function (t) {
      var limits = [];
      if (t.team_name) limits.push("Team " + t.team_name);
      if (t.max_file_bytes) limits.push(FL.bytes(t.max_file_bytes) + " files");
      if (t.max_ttl_seconds) limits.push(Math.round(t.max_ttl_seconds / 86400) + " days");
      if (!t.allow_links) limits.push("No links");
      body.append(h("tr", null,
        h("td", null, h("strong", { text: t.name }), h("div", { class: "small muted mono", text: t.prefix + "…" })),
        h("td", { class: "small", text: limits.join(", ") || "Your full limits" }),
        h("td", { class: "small hide-sm", text: t.last_used_at ? FL.relative(t.last_used_at) : "Never used" }),
        h("td", { class: "small", text: t.expires_at ? FL.when(t.expires_at) : "No expiry" }),
        h("td", null, h("button", { type: "button", class: "small danger", text: "Revoke", onclick: async function () {
          if (!FL.confirm("Revoke " + t.name + "?  Anything using it stops working.")) return;
          try { await FL.api("DELETE", "/api/tokens/" + encodeURIComponent(t.id)); FL.toast("Token revoked."); loadTokens(); } catch (err) { FL.fail(err); }
        } }))));
    });
    document.getElementById("token-empty").hidden = data.tokens.length > 0;
    document.getElementById("token-quota").textContent = data.tokens.length + " of " + data.quota + " tokens in use.";
  }

  async function createToken(e) {
    e.preventDefault();
    var form = e.currentTarget, f = FL.form(form), button = form.querySelector("button[type=submit]");
    var body = { name: f.name, allow_links: form.allow_links.checked };
    if (f.team_id) body.team_id = f.team_id;
    if (f.max_days) body.max_days = Number(f.max_days);
    if (f.max_file_mb) body.max_file_mb = Number(f.max_file_mb);
    if (f.expires_in_days) body.expires_in_days = Number(f.expires_in_days);
    FL.busy(button, true);
    try {
      var data = await FL.api("POST", "/api/tokens", body);
      document.getElementById("token-secret").replaceChildren(
        FL.secretBox("New token", data.token),
        h("p", { class: "small muted", text: "Copy it now.  FleetLink keeps only a hash, so it cannot be shown again." }));
      form.reset();
      form.allow_links.checked = true;
      loadTokens();
    } catch (err) { FL.fail(err); } finally { FL.busy(button, false); }
  }

  // Teams
  function teamCard(team) {
    var mine = team.my_role, manage = mine === "owner" || mine === "admin";
    var rows = team.members.map(function (m) {
      var self = state.me && m.user_id === state.me.user.id;
      var role = h("span", { class: "pill gray", text: m.role });
      if (mine === "owner" && !self) {
        role = h("select", { "aria-label": "Role for " + m.display_name, onchange: async function (e) {
          try { await FL.api("PATCH", "/api/teams/" + team.id + "/members/" + m.user_id, { role: e.target.value }); FL.toast("Role updated."); loadTeamsPanel(); } catch (err) { FL.fail(err); loadTeamsPanel(); }
        } }, ["owner", "admin", "member"].map(function (r) { return h("option", { value: r, text: r, selected: r === m.role }); }));
      }
      var canRemove = !self && (mine === "owner" || (mine === "admin" && m.role === "member"));
      return h("tr", null,
        h("td", null, m.display_name, self ? h("span", { class: "pill", text: "You" }) : null),
        h("td", { class: "small hide-sm", text: m.email || "" }),
        h("td", null, role),
        h("td", null, canRemove ? h("button", { type: "button", class: "small danger", text: "Remove", onclick: async function () {
          if (!FL.confirm("Remove " + m.display_name + " from " + team.name + "?")) return;
          try { await FL.api("DELETE", "/api/teams/" + team.id + "/members/" + m.user_id); loadTeamsPanel(); } catch (err) { FL.fail(err); }
        } }) : null));
    });
    var card = h("div", { class: "card" },
      h("div", { class: "actions split" },
        h("h3", { text: team.name }),
        h("span", null, h("span", { class: "pill", text: "You: " + mine }), h("span", { class: "pill gray", text: team.share_count + " live shares" }))),
      h("div", { class: "table-wrap" }, h("table", null, h("thead", null, h("tr", null, h("th", { text: "Name" }), h("th", { class: "hide-sm", text: "Email" }), h("th", { text: "Role" }), h("th", { text: "" }))), h("tbody", null, rows))));
    if (manage) {
      var add = h("form", { class: "row", onsubmit: async function (e) {
        e.preventDefault();
        var f = FL.form(e.currentTarget);
        try { await FL.api("POST", "/api/teams/" + team.id + "/members", { email: f.email, role: f.role }); FL.toast("Added."); loadTeamsPanel(); } catch (err) { FL.fail(err); }
      } },
        h("div", null, h("label", { for: "team-" + team.id + "-add-email", text: "Add By Email" }), h("input", { id: "team-" + team.id + "-add-email", type: "email", name: "email", required: true, placeholder: "person@example.com" })),
        h("div", null, h("label", { for: "team-" + team.id + "-add-role", text: "Role" }), h("select", { id: "team-" + team.id + "-add-role", name: "role" }, h("option", { value: "member", text: "Member" }), mine === "owner" ? h("option", { value: "admin", text: "Admin" }) : null)),
        h("div", { class: "end" }, h("button", { type: "submit", text: "Add Person" })));
      card.append(add);
    }
    var tools = h("div", { class: "actions mt" });
    if (manage) tools.append(h("button", { type: "button", class: "small secondary", text: "Rename", onclick: async function () {
      var name = window.prompt("New team name", team.name);
      if (!name) return;
      try { await FL.api("PATCH", "/api/teams/" + team.id, { name: name }); loadTeamsPanel(); } catch (err) { FL.fail(err); }
    } }));
    tools.append(h("button", { type: "button", class: "small secondary", text: "Leave", onclick: async function () {
      if (!FL.confirm("Leave " + team.name + "?  Your shares stay in the team.")) return;
      try { await FL.api("DELETE", "/api/teams/" + team.id + "/members/" + state.me.user.id); loadTeamsPanel(); } catch (err) { FL.fail(err); }
    } }));
    if (mine === "owner") tools.append(h("button", { type: "button", class: "small danger", text: "Delete Team", onclick: async function () {
      if (!FL.confirm("Delete " + team.name + "?  Its shares stay with their owners.")) return;
      try { await FL.api("DELETE", "/api/teams/" + team.id); loadTeamsPanel(); } catch (err) { FL.fail(err); }
    } }));
    card.append(tools);
    return card;
  }

  async function loadTeamsPanel() {
    await loadTeams();
    var host = document.getElementById("team-list");
    host.replaceChildren();
    if (!state.teams.length) host.append(h("p", { class: "empty", text: "You are not in a team yet.  Create one to share links with other people." }));
    state.teams.forEach(function (t) { host.append(teamCard(t)); });
  }

  async function createTeam(e) {
    e.preventDefault();
    var form = e.currentTarget;
    try { await FL.api("POST", "/api/teams", { name: form.name.value }); form.reset(); FL.toast("Team created."); loadTeamsPanel(); } catch (err) { FL.fail(err); }
  }

  // Account
  async function loadAccount() {
    var me = state.me || (await FL.api("GET", "/api/me"));
    var profile = document.getElementById("profile-form");
    profile.display_name.value = me.user.display_name;
    profile.email.value = me.user.email || "";
    if (profile.default_team_id) {
      teamOptions(profile.default_team_id, true, "Personal (just me)");
      profile.default_team_id.value = me.user.default_team_id || "";
    }
    var keys = (await FL.api("GET", "/api/me/passkeys")).passkeys;
    var kb = document.getElementById("passkey-rows");
    kb.replaceChildren();
    keys.forEach(function (k) {
      kb.append(h("tr", null,
        h("td", null, h("strong", { text: k.name }), k.backed_up ? h("span", { class: "pill green", text: "Synced" }) : null),
        h("td", { class: "small", text: FL.when(k.created_at) }),
        h("td", { class: "small hide-sm", text: k.last_used_at ? FL.relative(k.last_used_at) : "Not yet" }),
        h("td", { class: "row-actions" }, rowMenu(h("div", { class: "actions" },
          h("button", { type: "button", class: "small secondary", text: "Rename", onclick: async function () {
            var name = window.prompt("Passkey name", k.name);
            if (!name) return;
            try { await FL.api("PATCH", "/api/me/passkeys/" + encodeURIComponent(k.id), { name: name }); loadAccount(); } catch (err) { FL.fail(err); }
          } }),
          keys.length > 1 ? h("button", { type: "button", class: "small danger", text: "Remove", onclick: async function () {
            if (!FL.confirm("Remove the passkey " + k.name + "?")) return;
            try { await FL.api("DELETE", "/api/me/passkeys/" + encodeURIComponent(k.id)); loadAccount(); } catch (err) { FL.fail(err); }
          } }) : null)))));
    });
    var sessions = (await FL.api("GET", "/api/me/sessions")).sessions;
    var sb = document.getElementById("session-rows");
    sb.replaceChildren();
    sessions.forEach(function (s) {
      sb.append(h("tr", null,
        h("td", null, s.label || (s.client === "ios" ? "iPhone app" : "Browser"), s.current ? h("span", { class: "pill green", text: "This Device" }) : null),
        h("td", { class: "small", text: FL.relative(s.last_seen_at) }),
        h("td", { class: "small hide-sm", text: FL.when(s.created_at) }),
        h("td", null, s.current ? null : h("button", { type: "button", class: "small danger", text: "Sign Out", onclick: async function () {
          try { await FL.api("DELETE", "/api/me/sessions/" + encodeURIComponent(s.id)); loadAccount(); } catch (err) { FL.fail(err); }
        } }))));
    });
  }

  async function saveProfile(e) {
    e.preventDefault();
    var f = FL.form(e.currentTarget);
    try {
      state.me = await FL.api("PATCH", "/api/me", {
        display_name: f.display_name,
        email: f.email || null,
        default_team_id: f.default_team_id || null
      });
      FL.toast("Saved.");
      loadMe();
    } catch (err) { FL.fail(err); }
  }

  async function addPasskey() {
    try {
      var started = await FL.api("POST", "/api/me/passkeys/options", {});
      var credential = await FL.passkeyCreate(started.options);
      await FL.api("POST", "/api/me/passkeys/verify", { challengeId: started.challengeId, credential: credential });
      FL.toast("Passkey added.");
      loadAccount();
    } catch (err) { FL.fail(err.name === "NotAllowedError" ? new Error("Passkey creation was cancelled.") : err); }
  }

  async function signOutOthers() {
    try { var data = await FL.api("DELETE", "/api/me/sessions"); FL.toast("Signed out " + data.revoked + " other session" + (data.revoked === 1 ? "" : "s") + "."); loadAccount(); } catch (err) { FL.fail(err); }
  }

  async function deleteAccount(e) {
    e.preventDefault();
    var value = e.currentTarget.confirm.value.trim().toLowerCase();
    if (value !== "delete my account") { FL.toast('Type "delete my account" to confirm.', "error"); return; }
    try { await FL.api("DELETE", "/api/me", { confirm: "delete my account" }); location.href = "/?deleted=1"; } catch (err) { FL.fail(err); }
  }

  // Wire up
  document.getElementById("share-scope").addEventListener("change", function () { state.scopePicked = true; loadShares(false).catch(FL.fail); loadAnalytics().catch(FL.fail); });
  document.getElementById("share-search").addEventListener("submit", function (e) { e.preventDefault(); loadShares(false); });
  document.getElementById("share-retry").addEventListener("click", function () { loadShares(retryAppend); });
  document.getElementById("share-more").addEventListener("click", function () { loadShares(true).catch(FL.fail); });
  document.getElementById("new-files").addEventListener("submit", uploadFiles);
  document.getElementById("new-link").addEventListener("submit", createLink);
  document.getElementById("token-form").addEventListener("submit", createToken);
  document.getElementById("team-form").addEventListener("submit", createTeam);
  document.getElementById("profile-form").addEventListener("submit", saveProfile);
  document.getElementById("add-passkey").addEventListener("click", addPasskey);
  document.getElementById("signout-others").addEventListener("click", signOutOthers);
  document.getElementById("delete-form").addEventListener("submit", deleteAccount);
  daysOptions(document.getElementById("new-files").days, "files");
  daysOptions(document.getElementById("new-link").days, "link");

  // Bots under this account
  async function loadBots() {
    var data = await FL.api("GET", "/api/bots");
    var body = document.getElementById("bot-rows");
    body.replaceChildren();
    document.getElementById("bot-summary").textContent = data.bots.length + " bot" + (data.bots.length === 1 ? "" : "s") +
      (data.fleet_owner ? " under your account, including the whole fleet.  They are admins of your Fleet team." : " under your account.");
    data.bots.forEach(function (b) { body.append(botRow(b)); });
    document.getElementById("bot-empty").hidden = data.bots.length > 0;
    renderBotDefaults();
    renderBotTeamOnly();
  }

  // The one place a bot token is ever shown:  once, at the top of the tab.
  function showBotSecret(b, made, follow) {
    document.getElementById("bot-secret").replaceChildren(h("div", { class: "notice ok" },
      h("p", { class: "small", text: "Shown once.  It acts as " + b.display_name + (follow ? ", with your limits as they change." : ", with the bot's own limits.") }), FL.secretBox(b.seat + " token", made.token)));
  }

  function botRow(b) {
    var active = b.status === "active";
    var base = "/api/bots/" + encodeURIComponent(b.id);
    var actions = h("div", { class: "actions" });
    if (active) actions.append(h("button", { type: "button", class: "small secondary", text: "New Token", onclick: async function () {
      var name = window.prompt("Name this token (where the bot runs).  Cancel stops without making a token.", b.seat + " token");
      if (!name) return;
      var choice = window.prompt("Which limits should this token use?  Type mine for your current file size, lifetime, and storage limits as they change, or bot for the bot's own, widest limits.  Cancel stops without making a token.", "bot");
      if (choice === null) return;
      var follow = /^(mine|my|manager)$/i.test(choice.trim());
      if (!follow && !/^(bot|own)$/i.test(choice.trim())) { FL.toast("Type mine or bot, or cancel to stop.", "error"); return; }
      try {
        var made = await FL.api("POST", base + "/tokens", { name: name, limits_from: follow ? "manager" : "own" });
        showBotSecret(b, made, follow);
        loadBots();
      } catch (err) { FL.fail(err); }
    } }));
    if (b.token_count) actions.append(h("button", { type: "button", class: "small secondary", text: "Revoke Tokens", onclick: async function () {
      if (!FL.confirm("Revoke every token " + b.display_name + " has?")) return;
      try {
        var list = await FL.api("GET", base + "/tokens");
        for (var i = 0; i < list.tokens.length; i++) await FL.api("DELETE", base + "/tokens/" + encodeURIComponent(list.tokens[i].id));
        FL.toast("Revoked.");
        loadBots();
      } catch (err) { FL.fail(err); }
    } }));
    actions.append(h("button", { type: "button", class: "small secondary", text: "Edit", title: "Name and limits", onclick: function () { openBotEditor(b, row); } }));
    actions.append(h("button", { type: "button", class: "small " + (active ? "danger" : "secondary"), text: active ? "Disable" : "Enable", onclick: async function () {
      if (active && !FL.confirm("Disable " + b.display_name + "?  It stops working everywhere until you enable it.")) return;
      try { await FL.api("PATCH", base, { status: active ? "disabled" : "active" }); loadBots(); } catch (err) { FL.fail(err); }
    } }));
    actions.append(h("button", { type: "button", class: "small danger", text: "Delete", onclick: async function () {
      var meId = state.me && state.me.user && state.me.user.id;
      var toManager = b.manager_id && b.manager_status === "active" && b.manager_id !== meId;
      if (!FL.confirm("Delete " + b.display_name + " (" + b.seat + ") for good?\u00a0 Its tokens and sessions die now, it leaves your teams, and it disappears from this list.\u00a0 Its " + b.usage.shares + " share" + (b.usage.shares === 1 ? "" : "s") + " move to " + (toManager ? "its owner's account" : "your account") + " and keep working, public links included.\u00a0 This cannot be undone.")) return;
      try {
        await FL.api("DELETE", base, { confirm: "delete " + b.seat });
        FL.toast(b.display_name + " deleted.");
        loadBots();
      } catch (err) { FL.fail(err); }
    } }));
    var limitNote = b.limit_mode === "manual"
      ? h("div", { class: "small muted", text: "Manual Maxes: " + botCapsText(b.limits || {}) })
      : b.limit_mode === "account"
        ? h("div", { class: "small muted", text: "Follows Your Account Limits" })
        : b.limit_mode === "inherit"
          ? h("div", { class: "small muted", text: "Follows Your Account Default (" + defaultModeLabel((state.me && state.me.bot_defaults ? state.me.bot_defaults.mode : "legacy")) + ")" })
          : h("div", { class: "small muted", text: "Widest Limits (Fleet Default)" });
    var row = h("tr", null,
      h("td", null, h("strong", { text: b.display_name }), h("div", { class: "small muted mono", text: b.seat }), limitNote),
      h("td", { class: "hide-sm" }, b.usage.shares + " · " + FL.bytes(b.usage.bytes)),
      h("td", null, String(b.token_count), b.token_last_used_at ? h("div", { class: "small muted", text: "used " + FL.relative(b.token_last_used_at) }) : null),
      h("td", null, h("span", { class: "pill" + (active ? " green" : " red"), text: b.status })),
      h("td", { class: "row-actions" }, h("button", { type: "button", class: "small secondary", text: "Rename", title: "Rename " + b.display_name, onclick: function () { openBotEditor(b, row); } }), rowMenu(actions, b.display_name)));
    return row;
  }

  var BOT_CAP_FIELDS = [
    ["max_file_mb", "Max file size (MB)"],
    ["max_share_mb", "Max share size (MB)"],
    ["max_share_files", "Max files per share"],
    ["max_file_days", "Max file share lifetime (days)"],
    ["max_link_days", "Max link lifetime (days)"],
    ["max_renewals", "Max renewals"],
    ["max_forever_mb", "Max never-expiring share size (MB)"]
  ];

  function defaultModeLabel(mode) {
    return mode === "account" ? "your account limits" : mode === "manual" ? "manual maxes" : "widest limits (fleet default)";
  }

  // The account-wide default policy that 'inherit' bots follow, saved on /api/me.
  function renderBotDefaults() {
    var box = document.getElementById("bot-defaults");
    if (!box) return;
    var current = (state.me && state.me.bot_defaults) || { mode: "legacy", limits: null };
    var mode = current.mode === "account" || current.mode === "manual" ? current.mode : "legacy";
    var caps = current.limits || {};
    var legacy = h("input", { type: "radio", name: "bot_default_mode", value: "legacy", checked: mode === "legacy" });
    var account = h("input", { type: "radio", name: "bot_default_mode", value: "account", checked: mode === "account" });
    var manual = h("input", { type: "radio", name: "bot_default_mode", value: "manual", checked: mode === "manual" });
    var capInputs = BOT_CAP_FIELDS.map(function (pair) {
      return field(pair[1], h("input", { type: "number", name: pair[0], min: "1", step: "1", value: caps[pair[0]] != null ? String(caps[pair[0]]) : "", placeholder: "Account max", disabled: mode !== "manual" }));
    });
    var defaultCapsBox = h("div", { class: "row" }, capInputs);
    defaultCapsBox.hidden = mode !== "manual";
    function syncCaps() {
      defaultCapsBox.hidden = !manual.checked;
      capInputs.forEach(function (wrap) {
        var input = wrap.querySelector("input");
        input.disabled = !manual.checked;

      });
    }
    legacy.addEventListener("change", syncCaps);
    account.addEventListener("change", syncCaps);
    manual.addEventListener("change", syncCaps);
    var save = h("button", { type: "submit", text: "Save Default" });
    var form = h("form", { onsubmit: saveBotDefaults },
      h("fieldset", null, h("legend", { text: "Bot default limits" }), h("div", { class: "row" },
        h("div", null, h("label", null, legacy, " Widest limits (fleet default)"), h("div", { class: "small muted", text: "New and inheriting bots keep the fleet's admin-tier maximums." })),
        h("div", null, h("label", null, account, " Follow my account limits"), h("div", { class: "small muted", text: "Inheriting bots always work with your current allowances, adjusting automatically.  Never wider than your own." })),
        h("div", null, h("label", null, manual, " Manual maxes"), h("div", { class: "small muted", text: "Caps on your account allowances for inheriting bots.  A cap only tightens." })))),
      defaultCapsBox,
      h("div", { class: "actions mt" }, save));
    box.replaceChildren(h("div", { class: "card" },
      h("h3", { text: "Default limits for your bots" }),
      h("p", { class: "small muted", text: "Bots set to follow the account default resolve this policy live.  Changing it reaches them at once;  a bot with its own mode keeps that instead.  Existing bots never change on their own." }),
      form));
  }

  // The account-wide team-only policy for bot posts, saved on /api/me.
  function renderBotTeamOnly() {
    var box = document.getElementById("bot-team-only");
    if (!box) return;
    var on = !!(state.me && state.me.bot_defaults && state.me.bot_defaults.team_only);
    var checkbox = h("input", { type: "checkbox", name: "bot_team_only", checked: on });
    var form = h("form", { onsubmit: saveBotTeamOnly },
      h("label", null, checkbox, " My bots always share new posts with a team"),
      h("div", { class: "small muted", text: "New files and links from your bots land in a team (the Fleet team by default), and a bot's personal post is refused.  Existing shares never change, and you can always move a share yourself.  Turn this off to let your bots post personal shares again." }),
      h("div", { class: "actions mt" }, h("button", { type: "submit", text: "Save Sharing" })));
    box.replaceChildren(h("div", { class: "card" },
      h("h3", { text: "Team sharing for your bots" }),
      form));
  }

  async function saveBotTeamOnly(e) {
    e.preventDefault();
    var form = e.currentTarget;
    var checked = form.querySelector("input[name=bot_team_only]").checked;
    var button = form.querySelector("button[type=submit]");
    FL.busy(button, true);
    try {
      var data = await FL.api("PATCH", "/api/me", { bot_team_only: checked });
      state.me = Object.assign({}, state.me, { bot_defaults: data.bot_defaults });
      FL.toast("Bot sharing saved.");
    } catch (err) {
      FL.fail(err);
    } finally {
      FL.busy(button, false);
    }
  }

  async function saveBotDefaults(e) {
    e.preventDefault();
    var form = e.currentTarget, f = FL.form(form);
    var mode = f.bot_default_mode === "account" || f.bot_default_mode === "manual" ? f.bot_default_mode : "legacy";
    var body = { bot_default_mode: mode };
    if (mode === "manual") {
      var limits = {};
      for (var i = 0; i < BOT_CAP_FIELDS.length; i++) {
        var key = BOT_CAP_FIELDS[i][0];
        var raw = String(f[key] || "").trim();
        if (!raw) { limits[key] = null; continue; }
        var n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) { FL.toast(BOT_CAP_FIELDS[i][1] + " needs a whole number above zero.", "error"); return; }
        limits[key] = n;
      }
      body.bot_default_limits = limits;
    }
    var button = form.querySelector("button[type=submit]");
    FL.busy(button, true);
    try {
      var data = await FL.api("PATCH", "/api/me", body);
      state.me = Object.assign({}, state.me, { bot_defaults: data.bot_defaults });
      FL.toast("Bot default saved.");
      loadBots().catch(FL.fail);
    } catch (err) {
      FL.fail(err);
    } finally {
      FL.busy(button, false);
    }
  }

  function botCapsText(limits) {
    var parts = [];
    BOT_CAP_FIELDS.forEach(function (pair) {
      if (limits[pair[0]] != null) {
        var val = pair[0].endsWith("_mb") ? FL.bytes(limits[pair[0]] * 1048576) : limits[pair[0]] + (pair[0].endsWith("_days") ? " days" : "");
        parts.push(pair[1].replace(/ \(.*\)/, "").toLowerCase() + " " + val);
      }
    });
    return parts.length ? parts.join(" · ") : "same as your account";
  }

  // One inline bot editor at a time, like the share editor.
  function openBotEditor(b, row) {
    document.querySelectorAll("tr.bot-editor-row").forEach(function (r) { r.remove(); });
    var mode = ["account", "manual", "inherit"].includes(b.limit_mode) ? b.limit_mode : "legacy";
    var caps = b.limits || {};
    var inherit = h("input", { type: "radio", name: "limit_mode", value: "inherit", checked: mode === "inherit" });
    var legacy = h("input", { type: "radio", name: "limit_mode", value: "legacy", checked: mode === "legacy" });
    var account = h("input", { type: "radio", name: "limit_mode", value: "account", checked: mode === "account" });
    var manual = h("input", { type: "radio", name: "limit_mode", value: "manual", checked: mode === "manual" });
    var capInputs = BOT_CAP_FIELDS.map(function (pair) {
      return field(pair[1], h("input", { type: "number", name: pair[0], min: "1", step: "1", value: caps[pair[0]] != null ? String(caps[pair[0]]) : "", placeholder: "Account max", disabled: mode !== "manual" }));
    });
    var capsBox = h("div", { class: "row" }, capInputs);
    capsBox.hidden = mode !== "manual";
    function syncCaps() {
      capsBox.hidden = !manual.checked;
      var on = manual.checked;
      capInputs.forEach(function (wrap) {
        var input = wrap.querySelector("input");
        input.disabled = !on;

      });
    }
    inherit.addEventListener("change", syncCaps);
    legacy.addEventListener("change", syncCaps);
    account.addEventListener("change", syncCaps);
    manual.addEventListener("change", syncCaps);
    var viewBox = h("input", { type: "checkbox", name: "manager_view", checked: b.manager_view === true });
    var save = h("button", { type: "submit", text: "Save Changes" });
    var form = h("form", { onsubmit: function (e) { saveBotEditor(e, b, editorRow, save); } },
      h("div", { class: "row" }, field("Display name", h("input", { type: "text", name: "display_name", value: b.display_name, maxlength: "64" }))),
      h("fieldset", null, h("legend", { text: "Bot limits" }), h("div", { class: "row" },
        h("div", null, h("label", null, inherit, " Account default"), h("div", { class: "small muted", text: "Follows the default limits for your bots (above), live.  Currently:  " + defaultModeLabel((state.me && state.me.bot_defaults ? state.me.bot_defaults.mode : "legacy")) + "." })),
        h("div", null, h("label", null, legacy, " Widest limits (fleet default)"), h("div", { class: "small muted", text: "The shipped behavior:  the bot keeps the fleet's admin-tier maximums.  Every existing bot works this way." })),
        h("div", null, h("label", null, account, " Follow my account limits"), h("div", { class: "small muted", text: "The bot always works with your current allowances, adjusting automatically when they change.  Never wider than your own." })),
        h("div", null, h("label", null, manual, " Manual maxes"), h("div", { class: "small muted", text: "Caps on your account allowances for this bot.  A cap only tightens;  it can never raise them." })))),
      capsBox,
      h("div", { class: "row" }, h("div", null, h("label", null, viewBox, " Let this bot read my account"), h("div", { class: "small muted", text: "Read-only:  it can list your shares, teams and traffic, never change anything, and cannot reach tokens, passkeys or admin pages." }))),
      h("div", { class: "actions mt" },
        save,
        h("button", { type: "button", class: "secondary", text: "Cancel", onclick: function () { editorRow.remove(); } })));
    var editorRow = h("tr", { class: "bot-editor-row" }, h("td", { colspan: "5" }, h("div", { class: "card" }, h("h3", { text: "Edit " + b.display_name }), form)));
    row.after(editorRow);
    var nameInput = editorRow.querySelector('input[name="display_name"]');
    if (nameInput) { nameInput.focus(); nameInput.select(); }
  }

  async function saveBotEditor(e, b, editorRow, button) {
    e.preventDefault();
    var form = e.currentTarget, f = FL.form(form);
    var body = {};
    var name = String(f.display_name || "").trim();
    if (!name) { FL.toast("A bot needs a display name.", "error"); return; }
    if (name !== b.display_name) body.display_name = name;
    var mode = ["account", "manual", "inherit"].includes(f.limit_mode) ? f.limit_mode : "legacy";
    if (mode !== (["account", "manual", "inherit"].includes(b.limit_mode) ? b.limit_mode : "legacy")) body.limit_mode = mode;
    if (mode === "manual") {
      var limits = {};
      for (var i = 0; i < BOT_CAP_FIELDS.length; i++) {
        var key = BOT_CAP_FIELDS[i][0];
        var raw = String(f[key] || "").trim();
        if (!raw) { limits[key] = null; continue; }
        var n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) { FL.toast(BOT_CAP_FIELDS[i][1] + " needs a whole number above zero.", "error"); return; }
        limits[key] = n;
      }
      body.limits = limits;
    }
    var wantView = !!form.querySelector('input[name="manager_view"]').checked;
    if (wantView !== (b.manager_view === true)) body.manager_view = wantView;
    if (!Object.keys(body).length) { FL.toast("Nothing changed."); return; }
    FL.busy(button, true);
    try {
      await FL.api("PATCH", "/api/bots/" + encodeURIComponent(b.id), body);
      FL.toast("Saved " + name + ".");
      editorRow.remove();
      loadBots().catch(FL.fail);
    } catch (err) {
      FL.fail(err);
    } finally {
      FL.busy(button, false);
    }
  }

  async function addBot(e) {
    e.preventDefault();
    var form = e.currentTarget, f = FL.form(form);
    var body = { seat: f.seat, first_token: true };
    if (f.display_name && f.display_name.trim()) body.display_name = f.display_name.trim();
    var addButton = form.querySelector('button[type="submit"]');
    FL.busy(addButton, true);
    try {
      var created = await FL.api("POST", "/api/bots", body);
      form.reset();
      // The server made the bot and its first token as one action.
      showBotSecret(created.bot, created.made, !!created.token_follows);
      FL.toast("Bot added - its first token is shown once at the top of this tab.");
    } catch (err) {
      // A failed add keeps nothing on the server, but a lost response can
      // leave both behind, so never claim either way:  the list says what exists.
      FL.toast("Adding the bot failed: " + (err && err.message ? err.message : "unknown error") + "\u00a0 Check the list before trying again.", "error");
    } finally {
      FL.busy(addButton, false);
      loadBots().catch(FL.fail);
    }
  }
  document.getElementById("bot-form").addEventListener("submit", addBot);

  document.querySelectorAll("#panel-shares th[data-sort]").forEach(function (th) {
    th.querySelector("button").addEventListener("click", function () {
      var k = th.dataset.sort;
      if (state.sortKey === k) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      } else {
        state.sortKey = k;
        state.sortDir = "asc";
      }
      renderShares();
    });
  });

  var selectAll = document.getElementById("share-select-all");
  if (selectAll) {
    selectAll.addEventListener("change", function () {
      document.querySelectorAll("#share-rows .share-select:not(:disabled)").forEach(function (box) {
        box.checked = selectAll.checked;
        var slug = box.dataset.slug;
        if (selectAll.checked) state.selected.add(slug); else state.selected.delete(slug);
      });
      selectAll.indeterminate = false;
      renderBulkBar();
    });
  }

  var chips = document.querySelectorAll("#share-chips .chip");
  chips.forEach(function (btn) {
    btn.addEventListener("click", function () {
      chips.forEach(function (c) {
        c.classList.toggle("active", c === btn);
        c.setAttribute("aria-pressed", String(c === btn));
      });
      state.filterChip = btn.dataset.filter;
      renderShares();
    });
  });

  var analyticsDays = document.getElementById("analytics-days");
  if (analyticsDays) analyticsDays.addEventListener("change", function () { loadAnalytics().catch(FL.fail); });
  var analyticsRefresh = document.getElementById("analytics-refresh");
  if (analyticsRefresh) analyticsRefresh.addEventListener("click", function () {
    loadShares(false).catch(FL.fail);
    loadMe().catch(FL.fail);
    loadAnalytics().catch(FL.fail);
  });
  var cfDays = document.getElementById("cf-days");
  if (cfDays) cfDays.addEventListener("change", function () { loadCloudflare().catch(FL.fail); });
  var cfRefresh = document.getElementById("cf-refresh");
  if (cfRefresh) cfRefresh.addEventListener("click", function () { loadCloudflare().catch(FL.fail); });

  var loaded = {};
  var show = FL.tabs(root, function (name) {
    if (loaded[name]) return;
    loaded[name] = true;
    if (name === "shares") loadAnalytics().catch(FL.fail);
    if (name === "tokens") loadTokens().catch(FL.fail);
    if (name === "teams") loadTeamsPanel().catch(FL.fail);
    if (name === "bots") loadBots().catch(FL.fail);
    if (name === "account") loadAccount().catch(FL.fail);
  });
  document.addEventListener("click", function (e) {
    var item = e.target && e.target.closest ? e.target.closest(".rowmenu .actions button, .rowmenu .actions a") : null;
    if (item) {
      var own = item.closest("details.rowmenu");
      if (own) {
        own.open = false;
        if (own.contains(document.activeElement)) own.querySelector("summary").focus();
      }
    }
    document.querySelectorAll("details.rowmenu[open]").forEach(function (d) { if (!d.contains(e.target)) d.open = false; });
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var menu = e.target.closest("details.rowmenu[open]");
    if (!menu) return;
    e.preventDefault();
    menu.open = false;
    menu.querySelector("summary").focus();
  });
  // An open row menu sits inside the table's horizontal scroll box, which
  // clips it, so while it is open it is positioned against the viewport.
  function positionRowMenu(menu) {
    var actions = menu.querySelector(".actions");
    var summary = menu.querySelector("summary");
    if (!actions || !summary) return;
    if (menu.open) {
      actions.style.position = "fixed";
      var r = summary.getBoundingClientRect();
      var w = actions.offsetWidth, hgt = actions.offsetHeight;
      var top = r.bottom + 4;
      if (top + hgt > window.innerHeight - 8 && r.top - hgt - 4 > 8) top = r.top - hgt - 4;
      var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
      actions.style.top = top + "px";
      actions.style.left = left + "px";
      actions.style.right = "auto";
    } else {
      actions.style.position = "";
      actions.style.top = "";
      actions.style.left = "";
      actions.style.right = "";
    }
  }
  document.addEventListener("toggle", function (e) {
    if (e.target.matches && e.target.matches("details.rowmenu")) positionRowMenu(e.target);
  }, true);
  // Tabbing to a menu action can scroll its table or the page.
  window.addEventListener("scroll", function () {
    document.querySelectorAll("details.rowmenu[open]").forEach(positionRowMenu);
  }, true);
  loadMe().then(loadTeams).catch(FL.fail).then(function () { return loadShares(false); }).catch(FL.fail);
  void show;
})();
`;
