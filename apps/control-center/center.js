"use strict";
const $ = (selector) => document.querySelector(selector);
const icons = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  projects: "M3 5h7l2 3h9v12H3z M3 11h18",
  missions: "M2 10 22 2l-8 20-3-9z M11 13l11-11",
  sessions: "M3 13h4l3-8 4 14 3-6h4",
  runtimes: "M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4",
  agents:
    "M8 12a4 4 0 1 1 0-8 4 4 0 0 1 0 8 M2 21v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M15 4q7 4 0 8 M17 14q5 1 5 7",
  harnesses: "M8 3h8 M10 3v7l-6 10q-1 2 2 2h12q3 0 2-2l-6-10V3 M8 14h8",
  extensions: "M4 4h6v6H4z M15 3l5 5-5 5-5-5z M4 14h6v6H4z M14 15h6v6h-6z",
  knowledge: "M2 5q6-2 10 1 4-3 10-1v15q-6-2-10 1-4-3-10-1z M12 6v15",
  evidence: "M20 12a8 8 0 1 1-5-7 M8 11l4 4 9-11",
  governance: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 11l3 3 5-5",
  runbook: "M5 3h14v18H5z M9 3v18 M12 8h4 M12 12h4",
  settings: "M4 7h4m4 0h8 M4 17h9m4 0h3 M8 4h4v6H8z M13 14h4v6h-4z",
  theme: "M20 14a8 8 0 0 1-10-10 9 9 0 1 0 10 10z",
  logout: "M9 4H3v16h6 M10 12h12 M17 7l5 5-5 5",
  next: "M9 5l7 7-7 7",
  previous: "M15 5l-7 7 7 7",
  close: "M6 6l12 12M18 6 6 18",
  menu: "M4 6h16M4 12h16M4 18h16",
  search: "M16 16l5 5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  add: "M12 5v14M5 12h14",
  refresh:
    "M4 11a8 8 0 0 1 14-4l2 2 M20 4v5h-5 M20 13a8 8 0 0 1-14 4l-2-2 M4 20v-5h5",
};
const pages = {
  overview: "Overview",
  missions: "Missions",
  sessions: "Sessions",
  projects: "Project",
  runtimes: "Runtimes",
  agents: "Agents & squads",
  harnesses: "Harnesses",
  extensions: "Skills & plugins",
  knowledge: "Knowledge & docs",
  evidence: "Evidence & quality",
  governance: "Governance",
  runbook: "Runbook & releases",
  settings: "Diagnostics",
};
const groups = {
  overview: "Workspace",
  runtimes: "Operations",
  knowledge: "Assurance",
};
const icon = (k) =>
  '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="' +
  icons[k] +
  '"/></svg>';
const esc = (v) =>
  String(v ?? "—").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const mono = (v) => '<span class="mono">' + esc(v) + "</span>";
const human = (v) =>
  String(v || "unknown")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^./, (a) => a.toUpperCase());
const badge = (v) =>
  '<span class="badge ' +
  ([
    "VERIFIED",
    "READY",
    "FINISHED",
    "COMPLETED",
    "ACTIVE",
    "APPLIED",
    "ALLOW",
    "TEMPLATE_MATCH",
  ].includes(v)
    ? "ok"
    : [
          "BLOCKED",
          "PARTIAL",
          "QUARANTINED",
          "REVIEW_REQUIRED",
          "SUSPENDED",
          "REQUIRED",
        ].includes(v)
      ? "warn"
      : ["FAILED", "REJECTED", "DENY", "REVOKED", "VIOLATED"].includes(v)
        ? "fail"
        : "") +
  '"><i class="dot"></i>' +
  esc(human(v)) +
  "</span>";
const stamp = (v) =>
  v
    ? new Date(v).toLocaleString("en-GB", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const clock = (v) => new Date(v).toLocaleTimeString("en-GB", { hour12: false });
const versionHint = (r) =>
  r.observedVersion && r.identity !== "VERIFIED"
    ? r.observedVersion + " · Unverified"
    : r.observedVersion;
const link = (k, v = "View all") =>
  '<a class="link" href="#' + k + '">' + v + " →</a>";
const button = (action, title, mission = "", glyph = "", primary = false) =>
  '<button class="' +
  (primary ? "primary" : "") +
  '" data-do="' +
  action +
  '" data-mission="' +
  esc(mission) +
  '">' +
  (glyph ? icon(glyph) : "") +
  title +
  "</button>";
const heading = (title, sub, actions = "") =>
  '<div class="head"><div><h1>' +
  esc(title) +
  "</h1><p>" +
  esc(sub) +
  '</p></div><div class="actions">' +
  actions +
  "</div></div>";
const section = (title, inside, action = "") =>
  '<section class="box"><div class="bar"><h2>' +
  esc(title) +
  "</h2>" +
  action +
  "</div>" +
  inside +
  "</section>";
const empty = (text) => '<p class="empty">' + esc(text) + "</p>";
const row = (title, sub = "", end = "") =>
  '<div data-row class="row"><div><strong>' +
  esc(title) +
  "</strong>" +
  (sub ? "<p>" + esc(sub) + "</p>" : "") +
  "</div>" +
  end +
  "</div>";
const table = (title, cols, rows, none = "No records yet", extra = "") =>
  section(
    title,
    rows.length
      ? '<div class="scroll" tabindex="0" role="region" aria-label="' +
          esc(title) +
          '"><table role="table"><thead role="rowgroup"><tr role="row">' +
          cols
            .map(
              (c) => '<th role="columnheader" scope="col">' + esc(c) + "</th>",
            )
            .join("") +
          '</tr></thead><tbody role="rowgroup">' +
          rows
            .map(
              (r) =>
                '<tr role="row" data-row>' +
                r
                  .map(
                    (c, i) =>
                      '<td role="cell" data-label="' +
                      esc(cols[i]) +
                      '">' +
                      c +
                      "</td>",
                  )
                  .join("") +
                "</tr>",
            )
            .join("") +
          "</tbody></table></div>"
      : empty(none),
    extra,
  );
const listing = (title, items) =>
  table(
    title,
    ["Record", "Revision", "State", "Updated"],
    items.map((r) => [
      mono(r.id),
      mono("v" + r.version),
      badge(r.status),
      stamp(r.at),
    ]),
  );
const stats = (items) =>
  '<div class="box stats">' +
  items
    .map(
      ([key, n, title, sub]) =>
        '<a href="#' +
        key +
        '"><span class="muted">' +
        esc(title) +
        "</span><strong>" +
        esc(n) +
        "</strong><small>" +
        esc(sub) +
        "</small></a>",
    )
    .join("") +
  "</div>";
let session = "",
  s = null,
  events = [],
  catalog = null,
  acting = false,
  details,
  serial = 0,
  refreshId = 0,
  online = false,
  service = { status: "CHECKING" },
  refreshing = false;
const route = () =>
  Object.hasOwn(pages, location.hash.slice(1))
    ? location.hash.slice(1)
    : "overview";
function notice(text = "", tone = "") {
  $("#notice").hidden = !text;
  $("#notice").textContent = text;
  $("#notice").dataset.tone = tone;
}
function actionLink(m) {
  if (m.state === "RUNNING") return button("pause", "Pause", m.id);
  const c = m.continuity;
  if (c?.schemaVersion !== 1 || c.unresolvedCommands !== 0) return "";
  if (m.state === "PLANNING") return button("run", "Start", m.id);
  return c.resumeRefusal === null ? button("resume", "Resume", m.id) : "";
}
const unseen = (m) => m.failure && !m.failure.seen;
const seenNote = (m) =>
  m.failure?.seen
    ? '<div class="top"><p>Failure seen ' +
      esc(stamp(m.failure.seen.at)) +
      (m.failure.seen.reason ? " · " + esc(m.failure.seen.reason) : "") +
      ". The mission is still blocked.</p></div>"
    : "";
function hero(m) {
  if (!m)
    return '<div class="hero"><div class="tag">Mission queue</div><h2>No missions planned</h2><p>Plan a local inventory, fingerprint and timer observation to begin.</p></div>';
  const c = m.continuity;
  const checkpoint = c?.schemaVersion === 1 && c.checkpoint;
  const continuity = checkpoint
    ? '<div class="top"><div class="legend" role="group" aria-label="Mission continuity">' +
      "<span>Checkpoint " +
      (checkpoint.sequence == null ? "" : esc(checkpoint.sequence) + " · ") +
      "<b>" +
      esc(human(checkpoint.status)) +
      "</b></span><span>Next action <b>" +
      esc(human(c.nextAction)) +
      "</b></span><span>Unresolved commands <b>" +
      esc(c.unresolvedCommands ?? "Unknown") +
      "</b></span><span>Independent acceptance <b>" +
      esc(human(c.independentAcceptance)) +
      "</b></span></div></div>"
    : "";
  return (
    '<section data-row class="hero"><div class="top"><div><div class="tag">Mission · ' +
    esc(stamp(m.at)) +
    "</div><strong>" +
    esc(m.id) +
    '</strong></div><div class="actions">' +
    badge(m.state) +
    actionLink(m) +
    (unseen(m) ? button("acknowledge", "Mark as seen", m.id) : "") +
    "</div></div>" +
    seenNote(m) +
    '<div class="flow" aria-label="Inspect mission tasks">' +
    m.tasks
      .map(
        (t, i) =>
          (i
            ? '<span class="next" aria-hidden="true">' +
              (t.depends.includes(m.tasks[i - 1].id) ? "→" : "·") +
              "</span>"
            : "") +
          '<button data-detail="' +
          esc(m.id) +
          '" data-task="' +
          i +
          '" class="node ' +
          (t.state === "COMPLETED" ? "complete" : "") +
          '">' +
          icon(t.state === "COMPLETED" ? "evidence" : "missions") +
          esc(t.id) +
          "<small>" +
          esc(human(t.state)) +
          "</small></button>",
      )
      .join("") +
    "</div>" +
    continuity +
    '<div class="top"><div class="legend"><span><b>' +
    m.tasks.filter((t) => t.state === "COMPLETED").length +
    " / " +
    m.tasks.length +
    "</b> tasks</span><span><b>" +
    m.waves +
    "</b> waves</span><span>Parallel limit <b>" +
    m.parallel +
    "</b></span><span>Attempts <b>" +
    m.maxAttempts +
    "</b></span></div>" +
    (route() !== "missions" ? link("missions", "All missions") : "") +
    "</div></section>"
  );
}
function journal(limit) {
  return (
    '<div class="logs">' +
    events
      .slice(-limit)
      .reverse()
      .map(
        (e) =>
          '<div class="row" data-row><div><strong>' +
          esc(human(e.action)) +
          "</strong><p>" +
          esc(e.kind) +
          " · " +
          esc(clock(e.at)) +
          "</p></div>" +
          mono("#" + e.sequence) +
          "</div>",
      )
      .join("") +
    "</div>"
  );
}
function render() {
  if (!s) return;
  const p = route(),
    q = s.project,
    k = s.knowledge;
  $("#section").textContent = pages[p];
  document.title = pages[p] + " · Squadron";
  document
    .querySelectorAll("nav a")
    .forEach((a) =>
      a.hash === "#" + p
        ? a.setAttribute("aria-current", "page")
        : a.removeAttribute("aria-current"),
    );
  $("#project").innerHTML =
    icon("projects") +
    "<div><small>Active project</small>" +
    esc(q.id) +
    "</div>";
  const plan = button("plan", "New mission", "", "add", true);
  const refresh = button("refresh", "Refresh inventory", "", "refresh");
  const handoff = button("handoff", "Export handoff");
  const missions = s.missions,
    active = missions.filter((m) => m.state === "RUNNING"),
    detected = s.runtimes.filter((r) => r.installation === "DETECTED"),
    blocked = s.quality.filter((g) => g.status === "BLOCKED"),
    failures = missions.filter(unseen),
    waiting = [
      ...failures.map((m) => row(m.id, "Mission failure", badge(m.state))),
      ...blocked.map((g) =>
        row(human(g.name), "Review required", badge(g.status)),
      ),
    ];
  const parts = [];
  switch (p) {
    case "overview":
      parts.push(heading("Mission control", "Local workspace · " + q.id, plan));
      parts.push(
        stats([
          ["missions", missions.length, "Missions", active.length + " running"],
          [
            "runtimes",
            detected.length,
            "Detected installations",
            s.runtimes.filter((r) => r.health === "READY").length +
              " ready locally",
          ],
          [
            "sessions",
            s.checkpoints.length,
            "Checkpoints",
            "Recorded milestones",
          ],
          [
            "evidence",
            s.evidence.length,
            "Evidence records",
            blocked.length + " blocked gates",
          ],
        ]),
      );
      parts.push(
        '<div class="grid">' +
          hero(active[0] ?? missions[0]) +
          section(
            "Recent activity",
            journal(6),
            link("sessions", "Open timeline"),
          ) +
          "<div>" +
          section(
            "Needs attention",
            (waiting.slice(0, 3).join("") ||
              empty("No blocked gates or unseen failures")) +
              // Failures come first, so hidden ones are all on Missions.
              (waiting.length > 3
                ? '<p class="empty">' +
                  link(
                    failures.length > 3 ? "missions" : "evidence",
                    waiting.length - 3 + " more",
                  ) +
                  "</p>"
                : ""),
            link("evidence", "All gates"),
          ) +
          section(
            "Local installations",
            detected
              .map((r) =>
                row(r.id, versionHint(r) || human(r.kind), badge(r.health)),
              )
              .join("") || empty("No installations in scope"),
            link("runtimes"),
          ) +
          "</div></div>",
      );
      break;
    case "missions":
      parts.push(
        heading(
          "Missions",
          "Inspect local observations, dependencies and execution limits.",
          plan,
        ),
        '<div class="grid">' +
          (missions.length ? missions.map(hero).join("") : hero()) +
          "</div>",
      );
      break;
    case "projects":
      parts.push(
        heading(
          "Project",
          "This service is scoped to a single adopted workspace.",
          refresh,
        ),
        section(
          "Workspace",
          Object.entries(q)
            .map(([key, value]) => row(human(key), "", mono(value)))
            .join(""),
        ),
        section(
          "Workspace registry",
          row(
            "Group",
            "The service stays bound to this project.",
            mono(s.federation.workspace),
          ) +
            s.federation.members
              .map((m) =>
                row(
                  m.id,
                  m.current
                    ? "Current directory"
                    : m.active
                      ? "Selected in CLI"
                      : "Registered alias",
                  badge(m.status),
                ),
              )
              .join(""),
        ),
        section(
          "Changing projects",
          row(
            "Use a separate local process",
            "Adopt another authorized workspace through the CLI. Start its Control Center on another loopback port.",
          ),
        ),
      );
      break;
    case "runtimes":
      parts.push(
        heading(
          "Runtimes",
          "Detected tools require separate permission before use.",
          refresh,
        ),
        table(
          "Local candidates",
          [
            "Tool",
            "Installation",
            "Kind",
            "Version",
            "Health",
            "Identity",
            "Authentication",
            "Permission",
            "Integration",
            "Path trust",
          ],
          s.runtimes.map((r) => [
            esc(r.id),
            badge(r.installation),
            esc(r.kind),
            mono(versionHint(r) ?? "Unknown"),
            badge(r.health),
            badge(r.identity),
            badge(r.authentication),
            badge(r.permission),
            badge(r.integration),
            badge(r.pathTrust),
          ]),
        ),
        section(
          "Native control",
          row(
            "External execution unavailable",
            "Keep your current editor. Use the project pointer and a private file handoff for continuation.",
            handoff,
          ),
        ),
      );
      break;
    case "sessions":
      parts.push(
        heading(
          "Sessions",
          "Squadron session records. Native editor sessions are outside the service.",
          handoff,
        ),
        table(
          "Local sessions",
          ["Session", "Mission", "State", "Updated"],
          s.sessions.map((t) => [
            mono(t.id.slice(0, 12)),
            esc(t.mission),
            badge(t.state),
            stamp(t.at),
          ]),
        ),
        table(
          "Checkpoints",
          ["Event", "Mission", "Completed", "Pending", "Time"],
          s.checkpoints.map((t) => [
            mono("#" + t.sequence),
            esc(t.mission),
            esc(t.completed),
            esc(t.pending),
            stamp(t.at),
          ]),
        ),
        section("Latest journal events", journal(50)),
      );
      break;
    case "agents":
      parts.push(
        heading(
          "Agents & squads",
          "Profiles describe minimum grades. Critical assignments require independently verified qualifications.",
        ),
        table(
          "Specialist profiles",
          ["Role", "Domain", "Required grade", "Tools"],
          s.agents.map((a) => [
            esc(a.role),
            esc(a.domain),
            mono(a.minimum),
            esc(a.tools.join(", ")),
          ]),
        ),
      );
      break;
    case "harnesses":
      parts.push(
        heading(
          "Harnesses",
          "A template match covers five files. Review the harness before running it.",
          refresh,
        ),
        table(
          "Harness inventory",
          ["Type", "Discovery", "Scope", "Health", "Operations"],
          s.harnesses.map((a) => [
            esc(a.name),
            badge(a.status),
            esc(a.scope),
            badge(a.health),
            mono(a.operations.join(", ") || "—"),
          ]),
        ),
        section(
          "Behavioral observations",
          row(
            "Use the reviewed sibling CLI",
            "Inspect scope and run the sibling only against a disposable environment. Verify outcomes separately.",
            link("evidence", "Evidence"),
          ),
        ),
      );
      break;
    case "extensions":
      parts.push(
        heading(
          "Skills & plugins",
          "Active records and verified current metadata have separate lifecycles.",
          refresh,
        ),
      );
      if (!catalog) parts.push(empty("Loading local catalogs…"));
      else
        parts.push(
          table(
            "Skills",
            ["ID", "Version", "Grade", "Mode", "Status", "Digest"],
            (catalog.skills || []).map((i) => [
              esc(i.id),
              mono(i.version),
              mono(i.grade),
              esc(i.mode),
              badge(i.status),
              mono(i.digest),
            ]),
            "No permitted skill metadata available",
          ),
          table(
            "Plugins",
            ["ID", "Version", "Status", "Trust", "Claims", "Digest"],
            (catalog.plugins || []).map((i) => [
              esc(i.id),
              mono(i.version),
              badge(i.status),
              badge(i.trust),
              esc(i.claims),
              mono(i.digest),
            ]),
            "No permitted plugin metadata available",
          ),
        );
      parts.push(
        table(
          "Journal history",
          ["Engine", "Record", "Category", "Status"],
          s.extensions.map((e) => [
            esc(e.engine),
            mono(e.id),
            esc(e.category),
            badge(e.status),
          ]),
        ),
      );
      break;
    case "knowledge":
      parts.push(
        heading(
          "Knowledge & docs",
          "Scope and freshness from the latest stack snapshot. Recheck before acting.",
        ),
        stats([
          [
            "knowledge",
            k.total,
            "Technology records",
            k.exact + " exact versions",
          ],
          [
            "knowledge",
            k.verified,
            "Usable references",
            k.unresolved + " unresolved",
          ],
          ["knowledge", k.stale, "Stale references", "At last refresh"],
          ["knowledge", k.consultations, "Consultations", "Private task packs"],
        ]),
        table(
          "Source coverage",
          ["Technology", "Version", "Match", "Method", "State", "Retrieved"],
          s.sources.map((r) => [
            esc(r.id),
            mono(r.version),
            badge(r.match),
            esc(human(r.method)),
            badge(
              r.expires && Date.parse(r.expires) <= Date.now()
                ? "STALE"
                : r.status,
            ),
            stamp(r.at),
          ]),
        ),
      );
      break;
    case "evidence":
      parts.push(
        heading(
          "Evidence & quality",
          "Local observations do not constitute release approval.",
        ),
        section(
          "Acceptance gates",
          s.quality
            .map((g) => row(human(g.name), "", badge(g.status)))
            .join(""),
          badge(s.acceptance),
        ),
        table(
          "Evidence",
          ["Record", "Result", "Observations", "Digest", "Recorded"],
          s.evidence.map((e) => [
            esc(e.id),
            badge(e.status),
            esc(e.observations),
            mono(e.digest),
            stamp(e.at),
          ]),
        ),
      );
      break;
    case "governance":
      parts.push(
        heading(
          "Governance",
          "The local console cannot issue restricted grants or approve its own work.",
        ),
        listing("Approval records", s.approvals),
        table(
          "Recent policy decisions",
          ["Action", "Decision", "Reference", "Time"],
          s.decisions.map((d) => [
            esc(d.action),
            badge(d.decision),
            mono(d.id.slice(0, 24)),
            stamp(d.at),
          ]),
        ),
      );
      break;
    case "runbook":
      parts.push(
        heading(
          "Runbook & releases",
          "Recorded editions, changes and proposed releases.",
          handoff,
        ),
        listing("Specifications", s.specs),
        listing("Architecture decisions", s.adrs),
        listing("Builds", s.builds),
        listing("Releases", s.releases),
      );
      break;
    case "settings":
      parts.push(
        heading(
          "Diagnostics",
          "Local runtime and integration boundaries.",
          refresh,
        ),
        section(
          "Setup and recovery",
          Object.entries(s.setup)
            .map(([key, value]) =>
              row(
                key === "freeMiB" ? "Free space (MiB)" : human(key),
                "",
                mono(value),
              ),
            )
            .join("") +
            row(
              "Release 3.0.0",
              "Local setup, workspace selection and snapshot recovery. Review CHANGELOG.md before upgrades.",
            ) +
            row(
              "Update preview",
              "Use the CLI with a reviewed local bundle.",
              mono("squadron update --dry-run"),
            ),
        ),
        section(
          "Service",
          Object.entries(s.platform)
            .map(([a, b]) => row(human(a), "", mono(b)))
            .join("") +
            row(
              "Connection",
              "One loopback project · No remote telemetry",
              badge(online ? "READY" : "UNKNOWN"),
            ) +
            row(
              "Model cost and tokens",
              "No approved usage source",
              badge("UNKNOWN"),
            ) +
            row(
              "Journal cursor",
              s.truncated
                ? "Latest 50 events visible. Inspect the full local runbook for earlier history."
                : "Persistent local journal",
              mono(s.sequence),
            ),
        ),
      );
  }
  $("#content").dataset.view = p;
  $("#content").innerHTML =
    parts.join("") +
    '<p id="empty-filter" class="empty" hidden>No matching rows. Clear the filter to show everything.</p>';
  guardActions();
  filter();
}
// Filter the entire authorized snapshot before slicing each independent group.
const offsets = new Map();
const pageSize = 12;
function pager(title, total, offset) {
  const pages = Math.ceil(total / pageSize);
  const start = offset * pageSize + 1,
    end = Math.min(total, start + pageSize - 1);
  const control = document.createElement("div");
  control.dataset.pagination = "";
  control.setAttribute("role", "group");
  control.setAttribute("aria-label", title + " pages");
  const summary = document.createElement("small");
  summary.setAttribute("aria-live", "polite");
  summary.textContent =
    (start === end ? start : start + "–" + end) + " of " + total;
  control.append(summary);
  if (pages < 2) return control;
  function change(next, part) {
    offsets.set(title, next);
    filter();
    const replacement = [
      ...document.querySelectorAll("[data-pagination]"),
    ].find((el) => el.getAttribute("aria-label") === title + " pages");
    const focus =
      replacement?.querySelector('[data-page="' + part + '"]:not(:disabled)') ??
      replacement?.querySelector("select");
    focus?.focus();
  }
  function arrow(dir, delta) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.page = dir;
    b.disabled = offset + delta < 0 || offset + delta >= pages;
    b.title = human(dir) + " page";
    b.setAttribute("aria-label", b.title);
    b.innerHTML = icon(dir);
    b.onclick = () => change(offset + delta, dir);
    return b;
  }
  const index = document.createElement("select");
  index.dataset.page = "jump";
  index.setAttribute("aria-label", "Jump to page");
  for (let i = 0; i < pages; i++)
    index.add(new Option(i + 1 + " / " + pages, String(i)));
  index.value = String(offset);
  index.onchange = () => change(Number(index.value), "jump");
  control.append(arrow("previous", -1), index, arrow("next", 1));
  return control;
}
function filter() {
  const content = $("#content"),
    q = $("#search").value.toLowerCase().trim();
  content
    .querySelectorAll("[data-pagination]")
    .forEach((control) => control.remove());
  const groups = new Map();
  for (const row of content.querySelectorAll("[data-row]")) {
    const owner = row.closest(".box") ?? row.closest(".grid");
    if (!groups.has(owner)) groups.set(owner, []);
    row.hidden = true;
    if (row.textContent.toLowerCase().includes(q)) groups.get(owner).push(row);
  }
  let count = 0;
  for (const [owner, rows] of groups) {
    if (!rows.length) continue;
    count += rows.length;
    const name = owner.querySelector(".bar h2")?.textContent ?? "Missions";
    const page = Math.min(
      offsets.get(name) ?? 0,
      Math.ceil(rows.length / pageSize) - 1,
    );
    offsets.set(name, page);
    for (const row of rows.slice(page * pageSize, (page + 1) * pageSize))
      row.hidden = false;
    if (owner.classList.contains("box") || rows.length > pageSize)
      owner.append(pager(name, rows.length, page));
  }
  $("#empty-filter").hidden = !q || count > 0;
}
const labels = {
  READY: "Connected",
  CHECKING: "Checking",
  STALE: "Not updated",
  DEGRADED: "Degraded",
  STOPPING: "Stopping",
  STOPPED: "Stopped",
  UNREACHABLE: "No response",
};
const age = (from) => {
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(from)) / 1000),
  );
  if (seconds < 60) return seconds + " s ago";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + " min ago"
    : Math.floor(minutes / 60) + " h " + (minutes % 60) + " min ago";
};
// Only a full answer that is still recent counts as current data.
const fresh = () =>
  service.status === "READY" ||
  (service.status === "DEGRADED" && service.reads === true);
function write(selector, text) {
  if ($(selector).textContent !== text) $(selector).textContent = text;
}
function setService(next) {
  const recovered =
    next.status === "READY" && !["READY", "CHECKING"].includes(service.status);
  service = next;
  online = next.status === "READY";
  $("#connection").dataset.live = online ? "yes" : "no";
  write("#connection", labels[next.status]);
  $("#service").dataset.state = next.status;
  // The text is a live region, so it changes only with the reason.
  write(
    "#service-text",
    [next.message, next.next].filter((v) => typeof v === "string").join(" "),
  );
  if (recovered) notice("Connected again. The data is current.", "ok");
  guardActions();
  reviewValidity();
  showAge();
}
function showAge() {
  if (!s) return;
  const old = !fresh();
  write(
    "#updated",
    old
      ? "Stale · Last sync " + clock(s.at) + " · " + age(s.at)
      : "Synced " + clock(s.at),
  );
  $("#service-age").hidden = !old;
  if (old)
    write(
      "#service-age",
      "Showing old data from " + clock(s.at) + " · " + age(s.at),
    );
}
function guardActions() {
  if (!s) return;
  const focused = document.activeElement;
  for (const b of document.querySelectorAll("[data-do]")) {
    const allowed = s.permissions[b.dataset.do] === true;
    b.disabled = !online || !allowed;
    b.title = !allowed
      ? "Project policy restricts this action"
      : online
        ? ""
        : "Unavailable until the service is ready";
  }
  if (!online) $("#confirm").disabled = true;
  if (focused?.disabled)
    (panel.hidden ? $("#content") : $("#action-title")).focus({
      preventScroll: true,
    });
}
// What a failed read proves. A lost connection is an operator stop only after
// this service said that it was stopping.
function explain(e) {
  if (e.service) return e.service;
  const leaving = ["STOPPING", "STOPPED"].includes(service.status);
  if (e.lost === "connection" && leaving)
    return service.status === "STOPPED"
      ? service
      : {
          status: "STOPPED",
          message:
            "The operator stopped this service at " + clock(Date.now()) + ".",
          next: "Start it again and pair to continue.",
        };
  if (e.lost)
    return leaving
      ? service
      : {
          status: "UNREACHABLE",
          message: "No response from the local service. It may have crashed.",
          next: "Check its terminal. This page keeps trying.",
        };
  return {
    status: "STALE",
    message: "The service answered but this view was not updated.",
    next: e.message,
  };
}
function reset(message = "") {
  ++serial;
  ++refreshId;
  online = false;
  service = { status: "CHECKING" };
  refreshing = false;
  session = "";
  s = null;
  catalog = null;
  events = [];
  acting = false;
  closePanel(false);
  offsets.clear();
  $("#shell").hidden = true;
  $("#content").replaceChildren();
  $("#project").replaceChildren();
  $("#cursor").textContent = "";
  $("#updated").textContent = "";
  $("#connection").textContent = "";
  $("#connection").dataset.live = "no";
  $("#service").dataset.state = "";
  $("#service-text").textContent = "";
  $("#service-age").textContent = "";
  $("#search").value = "";
  $("#mission").value = "";
  $("#action-warning").textContent = "";
  $("#rail").classList.remove("open");
  $("#menu").setAttribute("aria-expanded", "false");
  $("#pairing").hidden = false;
  $("#auth-error").textContent = message;
  notice();
  $("#key").focus();
}
const lost = (e) =>
  Object.assign(Error("No response from the local service."), {
    lost: e.name === "TimeoutError" ? "time" : "connection",
  });
async function request(route, payload) {
  const g = serial;
  const res = await fetch("/api/" + route, {
    method: payload ? "POST" : "GET",
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(payload ? 120000 : 18000),
    headers: {
      ...(session ? { Authorization: "Bearer " + session } : {}),
      ...(payload
        ? { "Content-Type": "application/json", "X-Squadron": "1" }
        : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  }).catch((e) => {
    throw lost(e);
  });
  if (route === "logout") return res.ok || res.status === 401;
  if (g !== serial) throw Error("Session changed");
  if (session && res.status === 401) {
    reset("Session ended. Pair again using the current file.");
    throw Error("Session ended");
  }
  if (res.status === 403 && route.startsWith("state?")) {
    void disconnect(
      "Project access was denied. Review local policy before pairing again.",
    );
    throw Error("Access denied");
  }
  const data = await res.json().catch((e) => {
    throw e.name === "SyntaxError" ? Error("Unreadable answer.") : lost(e);
  });
  if (g !== serial) throw Error("Session changed");
  if (!res.ok)
    throw Object.assign(
      Error(data.error || "Review the local service status"),
      res.status === 503 && Object.hasOwn(labels, data.service?.status)
        ? { service: data.service }
        : {},
    );
  return data;
}
async function loadCatalog() {
  const g = serial;
  try {
    catalog = await request("extensions");
  } catch (e) {
    if (g !== serial) return;
    // The next read explains a service that cannot answer.
    if (e.service || e.lost) return;
    catalog = {};
    notice(
      "Could not load the extension registry. Check local policy.",
      "error",
    );
  }
  if (s && route() === "extensions") render();
}
// Inventory and grants are live observations. They can change without a commit.
function viewChanged(data) {
  const diff = (key) => JSON.stringify(s[key]) !== JSON.stringify(data[key]);
  const page = route();
  return (
    diff("permissions") ||
    ((page === "runtimes" || page === "overview") && diff("runtimes")) ||
    (page === "harnesses" && diff("harnesses"))
  );
}
function refreshView() {
  const focused = document.activeElement;
  const tables = [...document.querySelectorAll("#content .scroll")].map(
    (el) => ({
      label: el.getAttribute("aria-label"),
      left: el.scrollLeft,
      focused: el === focused,
    }),
  );
  render();
  for (const el of document.querySelectorAll("#content .scroll")) {
    const previous = tables.find(
      (t) => t.label === el.getAttribute("aria-label"),
    );
    if (!previous) continue;
    el.scrollLeft = previous.left;
    if (previous.focused) el.focus({ preventScroll: true });
  }
  // Rendering replaces the buttons, so give focus back to the same one.
  if (
    focused?.isConnected ||
    !focused?.matches("button[data-do], button[data-detail]")
  )
    return;
  const { do: action, mission, detail, task } = focused.dataset;
  const same = [...document.querySelectorAll("#content button")].find(
    (b) =>
      b.dataset.do === action &&
      b.dataset.mission === mission &&
      b.dataset.detail === detail &&
      b.dataset.task === task &&
      !b.disabled,
  );
  (same ?? $("#content")).focus({ preventScroll: true });
}
async function sync(force = false) {
  if (!session || (refreshing && !force)) return;
  const id = ++refreshId;
  refreshing = true;
  try {
    const data = await request("state?after=" + (s?.sequence || 0));
    if (id !== refreshId || !session || (s && s.sequence > data.sequence))
      return;
    const change =
      force || !fresh() || s?.sequence !== data.sequence || viewChanged(data);
    const known = new Map(
      [...events, ...data.events].map((e) => [e.sequence, e]),
    );
    events = [...known.values()].slice(-50);
    s = data;
    setService(document.hidden ? { status: "CHECKING" } : data.service);
    $("#cursor").textContent = "Journal #" + s.sequence + " · " + s.project.id;
    if (change) {
      refreshView();
      if (route() === "extensions") loadCatalog();
    }
  } catch (e) {
    if (id !== refreshId) return;
    if (s) {
      setService(explain(e));
      // The service closes soon after this answer.
      if (service.status === "STOPPING") setTimeout(sync, 1000);
    } else if (session)
      void disconnect(
        e.service
          ? e.message
          : "Cannot read this project. Check service access and try again.",
      );
  } finally {
    if (id === refreshId) refreshing = false;
  }
}
function navigation() {
  closePanel(false);
  offsets.clear();
  $("#rail").classList.remove("open");
  $("#menu").setAttribute("aria-expanded", "false");
  $("#search").value = "";
  if (s) {
    render();
    $("#content").focus({ preventScroll: true });
    window.scrollTo(0, 0);
    if (route() === "extensions") loadCatalog();
  }
}
$("#menu").innerHTML = icon("menu");
$("#dismiss").innerHTML = icon("close");
$("#search-icon").innerHTML = icon("search");
$("#theme").innerHTML = icon("theme");
$("#logout").innerHTML = icon("logout");
$("#nav").innerHTML = Object.entries(pages)
  .map(
    ([k, name]) =>
      (groups[k] ? '<div class="tag">' + groups[k] + "</div>" : "") +
      '<a href="#' +
      k +
      '">' +
      icon(k) +
      esc(name) +
      "</a>",
  )
  .join("");
$("#search").oninput = () => {
  offsets.clear();
  filter();
};
$("#theme").onclick = () => document.documentElement.classList.toggle("dark");
$("#menu").onclick = () =>
  $("#menu").setAttribute(
    "aria-expanded",
    String($("#rail").classList.toggle("open")),
  );
$("#nav").onclick = () => {
  $("#rail").classList.remove("open");
  $("#menu").setAttribute("aria-expanded", "false");
};
window.onhashchange = navigation;
window.onkeydown = (e) => {
  if (!s || e.isComposing || e.defaultPrevented) return;
  if (!panel.hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      closePanel();
    }
    return;
  }
  if (
    e.key === "/" &&
    e.target.tagName !== "INPUT" &&
    !e.ctrlKey &&
    !e.metaKey
  ) {
    e.preventDefault();
    $("#search").focus();
  }
  if (e.key === "Escape") {
    $("#search").value = "";
    offsets.clear();
    filter();
    $("#rail").classList.remove("open");
    $("#menu").setAttribute("aria-expanded", "false");
  }
};
$("#pair").onsubmit = async (e) => {
  e.preventDefault();
  const g = serial;
  const file = $("#key").files[0],
    button = $("#pair button");
  button.disabled = true;
  $("#auth-error").textContent = "Connecting…";
  try {
    if (!file || file.size !== 64 || file.name !== "center.key")
      throw Error("Select the center.key file from this project.");
    const key = await file.text();
    if (!/^[0-9a-f]{64}$/.test(key)) throw Error("Invalid pairing file.");
    session = (await request("pair", { key })).session;
    await sync(true);
    if (g === serial && s) {
      $("#auth-error").textContent = "";
      $("#pairing").hidden = true;
      $("#shell").hidden = false;
      window.scrollTo(0, 0);
      $("#content").focus({ preventScroll: true });
    }
  } catch (e) {
    if (g === serial) reset(e.message);
  } finally {
    $("#pair").reset();
    button.disabled = false;
  }
};
async function disconnect(message) {
  // Send with the departing session, then clear the view before waiting for I/O.
  const ended = request("logout", {}).catch(() => false);
  reset(message);
  const g = serial;
  if (!(await ended) && g === serial && !session)
    $("#auth-error").textContent =
      message + " Service logout was not confirmed.";
}
$("#logout").onclick = () => disconnect("Local view cleared.");
const descriptions = {
  refresh:
    "Read local installation and sibling metadata and append the observations to the private journal. No binaries will run.",
  plan: "Create a local inventory, fingerprint and timer plan. Execution requires a separate start action.",
  run: "Execute the planned local observations and record their results and checkpoints.",
  resume:
    "Recheck workspace drift, leases and pinned versions. Continue eligible unfinished observations.",
  acknowledge:
    "Stop the alert for this failure only. The mission stays blocked. Nothing is resolved, resumed or retried. A new failure alerts again.",
  pause: "Request a cooperative pause at the next scheduling boundary.",
  handoff:
    "Write a private YAML bundle under .squadron. Transfer only through an approved channel. No native chat history is included.",
};
const panel = $("#action-panel");
let trigger = null;
function closePanel(restore = true) {
  if (panel.hidden) return;
  panel.hidden = true;
  details = null;
  $("#prompt").reset();
  $("#description").textContent = "";
  $("#action-title").textContent = "";
  $("#action-warning").hidden = true;
  $("#confirm").disabled = true;
  if (restore)
    (trigger?.isConnected ? trigger : $("#content")).focus({
      preventScroll: true,
    });
  trigger = null;
}
function reviewValidity() {
  if (panel.hidden || !details) return;
  const valid =
    online &&
    s?.sequence === details.sequence &&
    s.permissions[details.action] &&
    (!acting || details.action === "pause");
  $("#confirm").disabled = !valid;
  $("#action-warning").hidden = valid;
  if (!valid)
    $("#action-warning").textContent =
      "Local state or access changed. Close this panel and review the current action.";
}
$("#content").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b || (!b.dataset.do && !b.dataset.detail)) return;
  if (!panel.hidden) {
    $("#action-title").focus();
    return;
  }
  const { do: action, mission, detail, task } = b.dataset;
  const field = $("#mission");
  field.value = "";
  field.disabled = action !== "plan";
  field.required = !field.disabled;
  $("#mission-field").hidden = field.disabled;
  $("#reason-field").hidden = action !== "acknowledge";
  $("#confirm").hidden = !action;
  $("#cancel").textContent = action ? "Cancel" : "Close";
  if (action) {
    if (
      !Object.hasOwn(descriptions, action) ||
      !s.permissions[action] ||
      (acting && action !== "pause") ||
      !online
    ) {
      notice("Wait for the current operation or reconnect before acting.");
      return;
    }
    details = {
      action,
      id: crypto.randomUUID(),
      sequence: s.sequence,
      ...(mission ? { mission } : {}),
      ...(action === "acknowledge"
        ? { failure: s.missions.find((m) => m.id === mission).failure.digest }
        : {}),
    };
    $("#action-title").textContent = b.textContent.trim();
    $("#description").textContent =
      (mission ? "Mission " + mission + "\n\n" : "") +
      descriptions[action] +
      "\n\nJournal #" +
      s.sequence;
    $("#confirm").textContent = action === "plan" ? "Create plan" : "Continue";
  } else if (detail) {
    details = null;
    const m = s.missions.find((m) => m.id === detail),
      t = m.tasks[Number(task)];
    $("#action-title").textContent = t.id;
    $("#description").textContent = [
      "Mission · " + m.id,
      "Action · " + t.action,
      "State · " + human(t.state),
      "Prerequisites · " + (t.depends.join(", ") || "None"),
      "Write resources · " + t.resources,
      "Attempt · " + t.attempt + " / " + m.maxAttempts,
      "Deadline · " + m.deadlineMs + " ms",
      "Documentation · " + human(t.documentation),
    ].join("\n");
  } else return;
  trigger = b;
  panel.hidden = false;
  panel.scrollTop = 0;
  reviewValidity();
  (field.disabled ? $("#action-title") : field).focus({ preventScroll: true });
};
$("#cancel").onclick = $("#dismiss").onclick = () => closePanel();
$("#prompt").onsubmit = async (e) => {
  e.preventDefault();
  reviewValidity();
  if (
    !details ||
    panel.hidden ||
    $("#confirm").disabled ||
    e.submitter !== $("#confirm")
  )
    return;
  const command = { ...details };
  const g = serial;
  if (details.action === "plan") command.mission = $("#mission").value;
  if (details.action === "acknowledge" && $("#reason").value.trim())
    command.reason = $("#reason").value;
  closePanel();
  if (command.action !== "pause") acting = true;
  notice("Checking policy and journal sequence…");
  try {
    const result = await request("action", command);
    if (g !== serial) return;
    notice(
      human(result.status) +
        (result.file ? " · " + result.file : "") +
        " · Journal #" +
        result.sequence,
      ["BLOCKED", "FAILED", "REJECTED", "REVIEW_REQUIRED"].includes(
        result.status,
      )
        ? "error"
        : "ok",
    );
    if (command.action === "plan" && result.status === "RECORDED")
      location.hash = "missions";
  } catch (e) {
    if (g !== serial) return;
    notice(
      e.message + " Check the journal before repeating an action.",
      "error",
    );
  } finally {
    if (g === serial) {
      if (command.action !== "pause") acting = false;
      if (!document.hidden) await sync(true);
    }
  }
};
setInterval(() => {
  if (session && !document.hidden) sync();
}, 6000);
setInterval(() => {
  if (!s) return;
  // Two missed reads, or a suspended machine, end the claim of current data.
  if (fresh() && Date.now() - Date.parse(s.at) > 15000)
    setService({ status: "CHECKING" });
  showAge();
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (!session || !s) return;
  if (fresh()) setService({ status: "CHECKING" });
  if (document.hidden) {
    ++refreshId;
    refreshing = false;
  } else sync(true);
});
