import { Feed, type Gap } from "./feed.js";
import { reader, type Observation } from "./observation.js";
import { fit, fullScreen, runScreen, type Line } from "./screen.js";

type Mission = Observation["missions"][number];
type Event = Observation["events"][number] | Gap;
const titles = {
  control: "Squadron / Mission Control",
  events: "Squadron / Live transcript",
};
export type Panel = keyof typeof titles;
// The runbook limit comes first so that it survives a narrow terminal.
const title = (panel: Panel, value: Observation | null) =>
  titles[panel] +
  "  #" +
  (value?.sequence ?? " unknown") +
  "  runbook not checked  read-only";

const word = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === "UNKNOWN"
    ? "unknown"
    : String(value).toLowerCase().replaceAll("_", " ");
// Identifiers keep their case. Only a missing one is spelled out.
const name = (value: string) => (value === "UNKNOWN" ? "unknown" : value);
function age(at: string | number | null, now: number) {
  const seconds = Math.floor(
    (now - (typeof at === "string" ? Date.parse(at) : (at ?? NaN))) / 1000,
  );
  // Another clock can be ahead of this one.
  if (!Number.isFinite(seconds) || seconds < -1) return "age unknown";
  if (seconds < 60) return Math.max(seconds, 0) + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}
const stamp = (at: string | null) =>
  at ? at.slice(0, 19).replace("T", " ") + "Z" : "unknown time";

function row(cells: string[], widths: number[]) {
  return cells
    .map((cell, i) => fit(cell, widths[i]).padEnd(widths[i]))
    .join(" ")
    .trimEnd();
}

function progress({ tasks, waves }: Mission) {
  const done = (i: number) => tasks[i]?.state === "COMPLETED";
  return {
    tasks: tasks.filter((_, i) => done(i)).length + "/" + tasks.length,
    waves: waves
      ? waves.filter((w) => w.every(done)).length + "/" + waves.length
      : "unknown",
  };
}

function missionRow(mission: Mission, selected: boolean, columns: number) {
  const { tasks, waves } = progress(mission);
  const width = Math.max(12, Math.min(34, columns - 48));
  return row(
    [
      (selected ? "> " : "  ") + name(mission.id),
      word(mission.state),
      waves,
      tasks,
      word(mission.continuity.checkpoint.status),
    ],
    [width, 10, 7, 7, 20],
  );
}

function missionHeading(columns: number) {
  const width = Math.max(12, Math.min(34, columns - 48));
  return row(
    ["  MISSION", "STATE", "WAVES", "TASKS", "CHECKPOINT"],
    [width, 10, 7, 7, 20],
  );
}

function missionDetail(mission: Mission, now: number): Line[] {
  const { checkpoint, nextAction, unresolvedCommands, externalEffects } =
    mission.continuity;
  return [
    { text: "Mission " + name(mission.id), tone: "title" },
    { text: "Next action   " + word(nextAction) },
    {
      text:
        "Checkpoint    " +
        word(checkpoint.status) +
        (checkpoint.sequence === null
          ? ""
          : " at #" + checkpoint.sequence + ", " + word(checkpoint.reason)),
    },
    {
      text:
        "Unresolved    " +
        unresolvedCommands +
        " commands, external effects " +
        word(externalEffects),
    },
    {
      text:
        "State change  " +
        age(mission.at, now) +
        " (" +
        stamp(mission.at) +
        ")",
    },
  ];
}

function taskRows(mission: Mission, columns: number, now: number): Line[] {
  const waves = new Map(
    mission.waves?.flatMap((at, i) => at.map((task) => [task, i + 1] as const)),
  );
  const width = Math.max(14, Math.min(40, columns - 46));
  return mission.tasks
    .map((task, i) => ({ task, wave: waves.get(i) }))
    .sort((a, b) => (a.wave ?? 999) - (b.wave ?? 999))
    .map(({ task, wave }) => {
      // Recorded progress is not proof of a live process.
      const state =
        task.state === "IN_PROGRESS"
          ? task.activeUntil && task.activeUntil > now
            ? "in progress, live"
            : "in progress, unseen"
          : word(task.state);
      return {
        text: row(
          [
            "  " + (wave ?? "?"),
            name(task.id),
            state,
            word(task.attempt),
            word(task.action),
          ],
          [5, width, 20, 7, 10],
        ),
        tone: task.state === "BLOCKED" ? "warning" : undefined,
      };
    });
}

function taskHeading(columns: number): Line {
  const width = Math.max(14, Math.min(40, columns - 46));
  return {
    text: row(
      ["WAVE", "TASK", "STATE", "TRY", "ACTION"],
      [5, width, 20, 7, 10],
    ),
    tone: "muted",
  };
}

function eventRow(event: Event, columns: number) {
  if ("skipped" in event)
    return (
      "  ... " +
      event.skipped +
      " skipped. events replay --after " +
      (event.sequence - event.skipped)
    );
  const wide = columns >= 100;
  return row(
    [
      "#" + (event.sequence ?? "?"),
      wide ? stamp(event.at) : stamp(event.at).slice(11),
      word(event.action),
      name(event.kind),
      ...(wide ? [name(event.correlation).slice(0, 8)] : []),
    ],
    [8, wide ? 20 : 9, Math.max(20, Math.min(46, columns - 36)), 14, 8],
  );
}

// Text for pipes, dumb terminals and the console's plain mode.
export function report(value: Observation, columns: number, panel: Panel) {
  const now = Date.now();
  const lines = [title(panel, value), "Observed " + stamp(value.observedAt)];
  const latest = value.missions[0];
  if (panel === "control") {
    lines.push("");
    if (latest)
      lines.push(
        missionHeading(columns),
        ...value.missions.map((m) => missionRow(m, m === latest, columns)),
        "",
        ...missionDetail(latest, now).map((l) => l.text),
        "",
        taskHeading(columns).text,
        ...taskRows(latest, columns, now).map((l) => l.text),
      );
    else lines.push("No missions recorded.");
  }
  lines.push(
    "",
    "Latest events",
    ...value.events
      .slice(panel === "events" ? -40 : -10)
      .map((e) => eventRow(e, columns)),
  );
  return lines.map((l) => fit(l, columns)).join("\n");
}

export async function openWatch(root: string, first: Panel) {
  const feed = new Feed(root);
  let panel = first;
  let selected: string | null = null;
  let scroll = 0;
  // Null follows new events. A number holds the last visible sequence.
  let held: number | null = null;
  let page = 10;

  const missions = () => feed.observation?.missions ?? [];
  const index = () =>
    Math.max(
      missions().findIndex((m) => m.id === selected),
      0,
    );
  function freshness(now: number): Line {
    const seen = feed.observation;
    const observed = seen
      ? "Observed " +
        age(seen.observedAt, now) +
        " (" +
        stamp(seen.observedAt) +
        "). "
      : "";
    if (feed.failure)
      return {
        text:
          observed +
          "Read failed: " +
          feed.failure +
          (feed.failure === "READER_STOPPED" ? ". Reopen." : ". Retrying."),
        tone: "warning",
      };
    if (!seen) return { text: "Reading the journal. Values are unknown." };
    return {
      text:
        observed +
        (feed.pending
          ? "New activity, reading soon."
          : "No change, checked " + age(feed.checkedAt, now) + "."),
    };
  }
  function control(columns: number, rows: number, now: number): Line[] {
    if (!feed.observation) return [];
    const list = missions();
    if (!list.length) return [{ text: "No missions recorded." }];
    const at = index();
    const height = Math.min(list.length, Math.max(2, Math.floor(rows / 4)));
    const from = Math.max(0, Math.min(at - 1, list.length - height));
    const lines: Line[] = [
      { text: missionHeading(columns), tone: "muted" },
      ...list.slice(from, from + height).map((m, i): Line => ({
        text: missionRow(m, from + i === at, columns),
        tone: from + i === at ? "selected" : undefined,
      })),
    ];
    if (list.length > height)
      lines.push({
        text: "  mission " + (at + 1) + " of " + list.length,
        tone: "muted",
      });
    lines.push({ text: "" }, ...missionDetail(list[at], now), { text: "" });
    const tasks = taskRows(list[at], columns, now);
    page = Math.max(rows - lines.length - 1, 1);
    scroll = Math.max(0, Math.min(scroll, tasks.length - page));
    lines.push(taskHeading(columns), ...tasks.slice(scroll, scroll + page));
    return lines;
  }
  function transcript(columns: number, rows: number): Line[] {
    page = Math.max(rows - 1, 1);
    const { events } = feed;
    const position =
      held === null
        ? events.length
        : events.findLastIndex((e) => (e.sequence ?? 0) <= held!) + 1;
    const end = Math.max(position, Math.min(page, events.length));
    const newer = events.length - end;
    return [
      {
        text:
          feed.notice +
          (held === null
            ? "Following new events."
            : "Held. " + newer + " newer. End resumes."),
        tone: "muted",
      },
      ...events
        .slice(Math.max(0, end - page), end)
        .map((e): Line => ({ text: eventRow(e, columns) })),
    ];
  }
  function move(step: number) {
    if (panel === "control") {
      if (Math.abs(step) === 1) {
        selected = missions()[Math.max(index() + step, 0)]?.id ?? selected;
        scroll = 0;
      } else scroll = Math.max(0, scroll + step);
      return;
    }
    const { events } = feed;
    if (!events.length) return;
    const now =
      held === null
        ? events.length - 1
        : events.findLastIndex((e) => (e.sequence ?? 0) <= held!);
    const next = Math.max(now + step, Math.min(page, events.length) - 1);
    held = next >= events.length - 1 ? null : events[next].sequence;
  }
  await runScreen<void>({
    close: () => feed.close(),
    connect: (repaint) => feed.onChange(repaint),
    tick: () => feed.poll(),
    frame(columns, rows) {
      const now = Date.now();
      const body = Math.max(rows - 4, 1);
      const lines: Line[] = [
        {
          text: title(panel, feed.observation),
          tone: "title",
        },
        freshness(now),
        { text: "" },
        ...(panel === "control"
          ? control(columns, body, now)
          : transcript(columns, body)
        ).slice(0, body),
      ];
      while (lines.length < rows - 1) lines.push({ text: "" });
      // On a very short terminal keep the way out visible.
      return [
        ...lines.slice(0, Math.max(rows - 1, 0)),
        {
          text:
            panel === "control"
              ? "q exit  Tab transcript  Up/Down mission  PgUp/PgDn tasks"
              : "q exit  Tab missions  Up/Down PgUp/PgDn scroll  End follow",
          tone: "muted",
        },
      ];
    },
    key({ name: key, ctrl }, done) {
      if (key === "q" || key === "escape" || (ctrl && key === "c")) done();
      else if (key === "tab")
        panel = panel === "control" ? "events" : "control";
      else if (key === "up" || key === "k") move(-1);
      else if (key === "down" || key === "j") move(1);
      else if (key === "pageup") move(-Math.max(page, 2));
      else if (key === "pagedown") move(Math.max(page, 2));
      else if (key === "home") {
        if (panel === "control") {
          selected = null;
          scroll = 0;
        } else move(-feed.events.length);
      } else if (key === "end") {
        if (panel === "control") {
          selected = missions().at(-1)?.id ?? null;
          scroll = 0;
        } else held = null;
      }
    },
  });
}

// Returns a refusal, or undefined after showing the requested panel.
export async function show(root: string, panel: Panel, screen = fullScreen()) {
  if (screen) return openWatch(root, panel);
  const reading = reader(root)(null);
  if ("failure" in reading)
    return { status: "BLOCKED", reason: reading.failure };
  console.log(report(reading.value, process.stdout.columns || 120, panel));
}

export async function watch(
  root: string,
  flags: Record<string, string | boolean | undefined>,
) {
  if (flags.json) {
    const reading = reader(root)(null);
    return "failure" in reading
      ? { status: "BLOCKED", reason: reading.failure }
      : reading.value;
  }
  return show(
    root,
    "control",
    fullScreen() && !flags["non-interactive"] && !process.env.CI,
  );
}
