// Turns a reading into plain text. Project text passes through plain() and is
// never interpreted as Markdown, an icon, a link or a command.
import {
  failures,
  isMissionId,
  totals,
  type Failure,
  type MissionDetail,
  type Observation,
  type Outcome,
} from "./squadron";

export interface Row {
  label: string;
  description?: string;
  tooltip?: string;
  mission?: string;
  // CLI arguments offered for review. Always a reading or a preview.
  prepare?: string[];
}
export interface Status {
  // Only fixed words and checked codes. The status bar expands $(icon).
  text: string;
  // Zero has nothing to report, so it does not take space in the status bar.
  rank: number;
}

export function plain(value: string, limit = 200) {
  const characters = [...value.replace(/[\p{C}\u2028\u2029]/gu, "\uFFFD")];
  return characters.length > limit
    ? characters.slice(0, limit).join("") + "…"
    : characters.join("");
}

const words = (code: string) => {
  const text = code.toLowerCase().replaceAll("_", " ");
  return text[0].toUpperCase() + text.slice(1);
};

export function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than 1 min";
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}

const isSetup = (reason: Failure) =>
  reason === "NOT_INITIALIZED" || reason === "DATABASE_MISSING";

const watchCommand = ["recovery", "watch", "--offline", "--json"];
const failureCommands: Partial<Record<Failure, string[]>> = {
  NOT_INITIALIZED: ["init", "--target", ".", "--dry-run"],
  DATABASE_MISSING: ["runbook", "restore"],
  FAILED: watchCommand,
  INVALID_OUTPUT: watchCommand,
  TIMED_OUT: watchCommand,
};

function missionRow(
  mission: string | null,
  state: string,
  reason: string,
): Row {
  const row: Row = {
    label: mission === null ? "Unnamed mission" : plain(mission, 80),
    description: `${words(state)} · ${words(reason)}`,
  };
  if (!isMissionId(mission))
    return { ...row, tooltip: "This ID cannot be used in a command." };
  return {
    ...row,
    mission,
    prepare: ["mission", "status", "--mission", mission, "--offline"],
  };
}

export function rows(reading: Outcome<Observation>, now: number): Row[] {
  if (!reading.ok) {
    const setup = isSetup(reading.reason);
    return [
      {
        label: setup ? words(reading.reason) : "Unavailable",
        description: setup ? undefined : words(reading.reason),
        tooltip: failures[reading.reason],
        prepare: failureCommands[reading.reason],
      },
      { label: failures[reading.reason] },
    ];
  }
  const o = reading.value;
  const result: Row[] = [
    {
      label: words(o.state),
      description: [
        words(o.reason),
        o.observedAt === null
          ? "not dated"
          : `checked ${duration(Math.max(0, now - o.observedAt))} ago`,
      ].join(" · "),
      tooltip: plain(o.guidance, 600),
      prepare:
        o.reason === "IMPORT_QUARANTINED"
          ? ["recovery", "release"]
          : watchCommand,
    },
    { label: plain(o.guidance, 600) },
  ];
  const attention = o.attention ?? [];
  if (o.mission !== null && !attention.some((a) => a.mission === o.mission))
    result.push(missionRow(o.mission, o.state, o.reason));
  for (const a of attention.slice(0, 100))
    result.push(missionRow(a.mission, a.state, a.reason));
  if (attention.length > 100)
    result.push({ label: `${attention.length - 100} more need attention` });
  const { missions, queue } = o;
  if (missions)
    result.push({
      label: "Missions",
      description: totals
        .map((name) => `${missions[name]} ${name}`)
        .join(" · "),
    });
  if (queue)
    result.push({
      label: "Queue",
      description:
        `${queue.pending} pending` +
        (queue.nextDueAt === null
          ? ""
          : ` · next at ${new Date(queue.nextDueAt).toISOString()}`),
    });
  if (o.lastEventAgeMs !== null)
    result.push({
      label: "Last recorded event",
      description: `${duration(o.lastEventAgeMs)} before the check`,
    });
  return result;
}

export function status(
  reading: Outcome<Observation> | undefined,
  now: number,
): Status {
  if (!reading) return { text: "Squadron: not read yet", rank: 0 };
  if (!reading.ok)
    return isSetup(reading.reason)
      ? {
          text: `Squadron: ${words(reading.reason)}`,
          rank: reading.reason === "NOT_INITIALIZED" ? 0 : 1,
        }
      : { text: "$(question) Squadron: Unavailable", rank: 2 };
  const { status, state, reason, attention, observedAt } = reading.value;
  const calm = status === "OBSERVED";
  const age = observedAt === null ? 0 : now - observedAt;
  return {
    text:
      `$(${calm ? "check" : status === "UNKNOWN" ? "question" : "warning"}) Squadron: ${reason === "IMPORT_QUARANTINED" ? "In quarantine" : words(state)}` +
      (attention?.length ? ` · ${attention.length} to review` : "") +
      (age >= 60_000 ? ` · ${duration(age)} ago` : ""),
    rank: calm ? 1 : 2,
  };
}

export function detail(mission: MissionDetail, now: number) {
  return [
    `Mission: ${mission.mission}`,
    `State: ${words(mission.state)}`,
    `Checkpoint: ${words(mission.checkpoint)}`,
    `Next action: ${words(mission.nextAction)}`,
    `Read at: ${new Date(now).toISOString()}. This text does not update by itself.`,
    "",
    "Tasks",
    ...mission.tasks.flatMap((t) => [
      `- ${plain(t.task, 80)}: ${words(t.state)}, attempt ${t.attempt}`,
      `  ${plain(t.objective, 600)}`,
    ]),
    "",
  ].join("\n");
}
