import { parseDecision } from "../collaboration/decision.js";
import { parseArgs } from "node:util";
import { check, id } from "../policies/files.js";

const missionOptions: ReadonlyMap<string, readonly string[]> = new Map([
  ["mission plan", ["file", "dry-run", "plan", "execute"]],
  ["mission simulate", ["file", "dry-run", "plan"]],
  ["mission run", ["execute"]],
  ["mission resume", ["execute"]],
  ["mission pause", ["execute", "cancel-agents"]],
  ["mission decide", ["task", "answer", "reason", "digest", "execute"]],
  ["mission autonomy", ["mode", "execute", "confirm"]],
  ["mission advance", ["file", "wait", "execute"]],
  ["mission acknowledge", ["execute", "confirm", "reason"]],
  ["mission status", []],
  ["mission summary", ["max-bytes", "at", "file", "task"]],
  ["mission context", []],
  ["mission inbox", []],
  ["mission handoff", ["execute"]],
  ["mission drift", ["execute"]],
  ["mission passport", []],
  ["mission validation-plan", []],
  ["checkpoint list", []],
]);

export function assuranceReader(command: string) {
  return (
    command === "mission passport" || command === "mission validation-plan"
  );
}

// Null for a value outside 1 to 240 minutes.
export function waitMinutes(value: unknown) {
  const minutes = /^[1-9]\d{0,2}$/.test(String(value)) ? Number(value) : 0;
  return minutes >= 1 && minutes <= 240 ? minutes : null;
}
const summaryLimit = (value: string | boolean) =>
  /^[1-9]\d{3,4}$/.test(String(value)) &&
  Number(value) >= 4096 &&
  Number(value) <= 65536;

// A saved copy is checked with its own limit, at its own sequence. The text for
// an agent has its own limit and is the one of now.
const validSummaryArgs = (
  flags: Record<string, string | boolean | undefined>,
) =>
  (flags["max-bytes"] === undefined || summaryLimit(flags["max-bytes"])) &&
  (flags.at === undefined || /^[1-9]\d{0,8}$/.test(String(flags.at))) &&
  ((flags.file ?? flags.task) === undefined ||
    (flags["max-bytes"] === undefined &&
      flags.at === undefined &&
      (flags.file === undefined || flags.task === undefined)));

function validMissionArgs(
  raw: string,
  flags: Record<string, string | boolean | undefined>,
) {
  const extra = missionOptions.get(raw);
  if (
    !extra ||
    ((assuranceReader(raw) || /^mission (context|handoff)$/.test(raw)) &&
      !flags.mission) ||
    (raw === "mission advance" &&
      (!flags.mission ||
        ((flags.file ?? flags.wait) !== undefined && !flags.execute) ||
        (flags.wait !== undefined && !waitMinutes(flags.wait)))) ||
    (raw === "mission autonomy" &&
      (!flags.mission ||
        (!flags.mode && !!flags.execute) ||
        (!flags.execute && flags.confirm !== undefined))) ||
    (raw === "mission acknowledge" &&
      (!flags.mission || !!flags.execute !== (flags.confirm !== undefined))) ||
    (raw === "mission inbox" && flags.mission !== undefined) ||
    (raw === "mission summary" && !validSummaryArgs(flags)) ||
    (flags.plan && flags["dry-run"]) ||
    (flags.execute && (flags.plan || flags["dry-run"]))
  )
    return false;
  const allowed = new Set([
    "target",
    "profile",
    "json",
    "offline",
    "non-interactive",
    "mission",
    ...extra,
  ]);
  if (
    Object.keys(flags).some((k) => !allowed.has(k)) ||
    Object.values(flags).some(
      (value) => typeof value === "string" && !value.trim(),
    )
  )
    return false;
  try {
    return id(String(flags.mission ?? "demo")).length <= 32;
  } catch {
    return false;
  }
}

function keyOptions(raw: string, flags: Record<string, unknown>) {
  const user = {
    encrypt: ["backup create"],
    identity: ["backup verify", "backup restore", "backup drill"],
    output: ["backup key create"],
  };
  return Object.entries(user).every(
    ([k, commands]) => flags[k] === undefined || commands.includes(raw),
  );
}

const missionName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
function validIntentArgs(raw: string, flags: Record<string, unknown>) {
  const decision = ["execute", "dry-run", "plan", "id", "digest"];
  const extra: Record<string, string[]> = {
    "intent approve": [...decision, "successor"],
    "intent reject": decision,
    "intent history": [],
  };
  const allowed = [
    "target",
    "json",
    "offline",
    "non-interactive",
    "mission",
    ...(extra[raw] ?? []),
  ];
  return (
    Object.keys(flags).every((k) => allowed.includes(k)) &&
    Object.values(flags).every((x) => typeof x !== "string" || x.trim()) &&
    missionName.test(String(flags.mission ?? "")) &&
    (flags.successor === undefined || missionName.test(String(flags.successor)))
  );
}

function validLessonArgs(raw: string, flags: Record<string, unknown>) {
  const uses: Record<string, { required: string[]; optional?: string[] }> = {
    "lesson list": { required: [] },
    "lesson evidence": { required: [], optional: ["run-id", "mission"] },
    "lesson propose": { required: ["file"], optional: ["execute"] },
    "lesson approve": { required: ["id"], optional: ["execute", "confirm"] },
    "lesson revoke": { required: ["id"], optional: ["execute"] },
  };
  const use = Object.hasOwn(uses, raw) ? uses[raw] : null;
  const shared = ["target", "json", "offline", "non-interactive"];
  return (
    use !== null &&
    use.required.every((k) => flags[k] !== undefined) &&
    Object.keys(flags).every((k) =>
      [...shared, ...use.required, ...(use.optional ?? [])].includes(k),
    ) &&
    Object.values(flags).every((x) => typeof x !== "string" || x.trim()) &&
    (raw !== "lesson evidence" ||
      (flags["run-id"] === undefined) !== (flags.mission === undefined)) &&
    (raw !== "lesson approve" || !!flags.execute || !flags.confirm)
  );
}

const deliveryName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
function validDeliveryArgs(raw: string, flags: Record<string, unknown>) {
  const extra: Record<string, string[]> = {
    "delivery prepare": ["mission", "file", "id", "execute"],
    "delivery check": ["id", "execute"],
    "delivery commit": ["id", "execute"],
    "delivery reconcile": ["id", "execute"],
    "delivery discard": ["id", "execute"],
    "delivery revert": ["id", "file", "execute"],
    "delivery status": ["id"],
  };
  if (!Object.hasOwn(extra, raw)) return false;
  const allowed = ["target", "json", "offline", "non-interactive"];
  allowed.push(...extra[raw]);
  const preparing = raw === "delivery prepare";
  return (
    Object.keys(flags).every((k) => allowed.includes(k)) &&
    Object.values(flags).every((x) => typeof x !== "string" || x.trim()) &&
    (flags.id === undefined
      ? preparing || raw === "delivery status"
      : deliveryName.test(String(flags.id))) &&
    (!preparing ||
      (missionName.test(String(flags.mission ?? "")) &&
        flags.file !== undefined))
  );
}

const recurrence = ["start", "every", "window", "until", "runs"];
// Options that only some commands accept. One list, because --window is shared.
const reserved: Record<string, string[]> = {
  ...Object.fromEntries(recurrence.map((k) => [k, ["schedule plan"]])),
  window: ["schedule plan", "agents limit"],
  calls: ["agents limit"],
  client: ["agents chat"],
  chat: ["mcp serve"],
  external: ["approval revoke"],
  wait: ["mission advance"],
  reason: ["mission acknowledge", "mission decide", "agents review"],
  "max-bytes": ["mission summary"],
  at: ["mission summary"],
};
const scheduleOptions: Record<string, string[]> = {
  "schedule list": [],
  "schedule plan": ["id", "file", ...recurrence],
  "schedule activate": ["id"],
  "schedule hold": ["id"],
  "schedule end": ["id"],
};
function validScheduleArgs(raw: string, flags: Record<string, unknown>) {
  const required = scheduleOptions[raw];
  if (!required) return false;
  const allowed = ["target", "json", "offline", "non-interactive", ...required];
  if (required.length) allowed.push("execute");
  if (raw === "schedule activate") allowed.push("confirm");
  return (
    required.every((k) => String(flags[k] ?? "").trim()) &&
    Object.keys(flags).every((k) => allowed.includes(k)) &&
    (raw !== "schedule activate" ||
      !!flags.execute ||
      flags.confirm === undefined)
  );
}

const options: Record<
  string,
  { type: "boolean" | "string"; multiple?: boolean }
> = { project: { type: "string", multiple: true } };
for (const k of [
  "help",
  "encrypt",
  "preview",
  "optimize",
  "consensus",
  "quick",
  "local",
  "live",
  "plan",
  "all",
  "step",
  "non-interactive",
  "json",
  "dry-run",
  "execute",
  "incremental",
  "illustrate",
  "critical",
  "sample",
  "strict",
  "offline",
  "online",
  "force",
  "cancel-agents",
  "external",
])
  options[k] = { type: "boolean" };
for (const k of [
  "workspace",
  "agent",
  "origin",
  "kind",
  "channel",
  "config",
  "digest",
  "sha256",
  "confirm",
  "profile",
  "target",
  "component",
  "technology",
  "version",
  "topic",
  "task",
  "legacy",
  "destination",
  "contract",
  "path",
  "intent",
  "source",
  "type",
  "capability",
  "action",
  "environment",
  "after",
  "due-at",
  "latest-start",
  "start",
  "every",
  "window",
  "until",
  "runs",
  "id",
  "mission",
  "mode",
  "provider",
  "role",
  "scope",
  "domain",
  "effort",
  "budget",
  "exclude",
  "port",
  "file",
  "identity",
  "output",
  "reason",
  "run-id",
  "text",
  "useful",
  "successor",
  "calls",
  "wait",
  "max-bytes",
  "at",
  "answer",
  "decision",
  "reach",
  "files",
  "base",
  "lessons",
  "client",
  "chat",
])
  options[k] = { type: "string" };

export function parseInvocation(argv: string[]) {
  function rejectArguments(reason: string) {
    // A failed parse can contain arbitrary private input. Never surface the
    // parser's message or write a CLI refusal into an MCP response stream.
    if (argv.includes("mcp") && argv.includes("serve"))
      throw Error("MCP startup refused. Check arguments and project scope.");
    return { status: "BLOCKED" as const, reason };
  }
  const parse = () =>
    parseArgs({ args: argv, allowPositionals: true, options, tokens: true });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch {
    return rejectArguments(
      "Invalid arguments. Use --help or -- before a question beginning with a dash.",
    );
  }
  const { values, positionals, tokens } = parsed;
  // The only repeatable option. Every other value stays a single one.
  const { project: projects, ...single } = values;
  const v = single as Record<string, string | boolean | undefined>;
  const asking = positionals[0] === "ask";
  const agentRun =
    /^agents (run|inspect|findings|allow|settle|clean|copies|review|limit|usage|chat|release)$/.test(
      positionals.join(" "),
    );
  if (
    !asking &&
    ["preview", "optimize", "consensus", "agent"].some(
      (key) => Object.hasOwn(v, key) && !(agentRun && key === "agent"),
    )
  )
    return rejectArguments("ASK flags require the ask command.");
  const raw = asking ? "ask" : positionals.join(" ");
  if (v.provider !== undefined && raw !== "agents recommend")
    return rejectArguments("Provider scope requires agents recommend.");
  if (
    (v.reach ?? v.files ?? v.base ?? v.lessons) !== undefined &&
    raw !== "agents run"
  )
    return rejectArguments(
      "Reach, files, base and lessons require agents run.",
    );
  const timed = v["due-at"] !== undefined || v["latest-start"] !== undefined;
  if (timed && (raw !== "maestro submit" || !v["due-at"] || !v["latest-start"]))
    return rejectArguments(
      "Use both UTC window arguments with maestro submit.",
    );
  const duplicateOption =
    tokens.filter((t) => t.kind === "option").length !== Object.keys(v).length;

  if (
    projects !== undefined &&
    (!["update", "rollback"].includes(raw) ||
      !Array.isArray(projects) ||
      projects.some((p) => !String(p).trim()))
  )
    return rejectArguments("Use --project DIR only with update or rollback.");

  if (raw === "route explain" && duplicateOption)
    return rejectArguments("Specify each routing option once.");

  if (agentRun) {
    const allowed = ["target", "json", "non-interactive", "execute"];
    const extra: Record<string, string[]> = {
      run: [
        ...["agent", "file", "files", "reach", "path", "budget", "id"],
        ...["base", "lessons", "offline", "dry-run"],
      ],
      inspect: ["id", "agent", "budget", "offline", "dry-run"],
      findings: ["id"],
      allow: ["digest"],
      settle: ["id", "budget", "confirm", "agent"],
      clean: ["id", "digest", "confirm"],
      copies: [],
      review: ["id", "decision", "reason", "digest"],
      limit: ["budget", "confirm", "agent", "window", "calls"],
      usage: ["mission"],
      chat: ["mission", "client"],
      release: ["id"],
    };
    const required: Record<string, string[]> = {
      run: ["agent", "file"],
      inspect: ["id", "agent"],
      findings: ["id"],
      allow: [],
      settle: ["id", "budget"],
      clean: ["id"],
      copies: [],
      review: v.execute ? ["id", "decision"] : ["id"],
      limit: ["agent", "window", "calls"].some((k) => v[k] !== undefined)
        ? ["agent", "window", "calls"]
        : v.execute
          ? ["budget"]
          : [],
      usage: [],
      chat: ["mission"],
      release: ["id"],
    };
    const action = positionals[1];
    allowed.push(...extra[action]);
    if (
      duplicateOption ||
      positionals.length !== 2 ||
      required[action].some((k) => v[k] === undefined) ||
      Object.keys(v).some((k) => !allowed.includes(k)) ||
      Object.values(v).some((x) => typeof x === "string" && !x.trim()) ||
      (["usage", "copies", "findings"].includes(action) && v.execute) ||
      (action === "limit" && v.calls !== undefined && v.budget !== undefined)
    )
      return rejectArguments("Use the documented agent run arguments once.");
  }
  const stray = Object.keys(reserved).find(
    (k) => v[k] !== undefined && !reserved[k].includes(raw),
  );
  if (stray)
    return rejectArguments(
      "--" + stray + " requires " + reserved[stray].join(" or ") + ".",
    );

  if (
    (/^intent (approve|reject|history)\b/.test(raw) &&
      (duplicateOption || !validIntentArgs(raw, v))) ||
    (v.successor !== undefined && raw !== "intent approve")
  )
    return rejectArguments(
      "Use the documented intent arguments once. A given --digest has to be exact.",
    );

  if (
    /^delivery\b/.test(raw) &&
    (duplicateOption || !validDeliveryArgs(raw, v))
  )
    return rejectArguments(
      "Use the documented delivery arguments once. See --help.",
    );

  const local = ["target", "offline", "json", "non-interactive"];
  if (raw === "maestro autoresume") {
    if (
      duplicateOption ||
      positionals.length !== 2 ||
      (v.mode === undefined && !!v.execute) ||
      (v.mode !== undefined && v.mode !== "ON" && v.mode !== "OFF") ||
      (v.target !== undefined && !String(v.target).trim()) ||
      Object.keys(v).some((k) => ![...local, "mode", "execute"].includes(k))
    )
      return rejectArguments(
        "Use maestro autoresume [--mode ON|OFF [--execute]] once.",
      );
  } else if (/^maestro\b/.test(raw)) {
    const job = raw === "maestro submit" || raw === "maestro resume";
    if (
      !/^maestro (serve|status|doctor|submit|resume|pause|drain|stop)$/.test(
        raw,
      ) ||
      duplicateOption ||
      positionals.length !== 2 ||
      !v.offline ||
      !!v.execute !== (raw !== "maestro status" && raw !== "maestro doctor") ||
      (job
        ? !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(String(v.mission ?? ""))
        : v.mission !== undefined) ||
      Object.keys(v).some(
        (k) =>
          ![
            "offline",
            "execute",
            "json",
            "non-interactive",
            "mission",
            "due-at",
            "latest-start",
          ].includes(k),
      )
    )
      return rejectArguments(
        "Use the documented local Maestro arguments once.",
      );
  }

  if (
    (raw === "recovery release" || raw === "recovery settle") &&
    (duplicateOption ||
      positionals.length !== 2 ||
      (!v.execute && v.confirm !== undefined) ||
      (raw === "recovery release"
        ? v.id !== undefined
        : v.execute && v.id === undefined) ||
      (v.target !== undefined && !String(v.target).trim()) ||
      Object.keys(v).some(
        (k) =>
          ![
            "id",
            "target",
            "execute",
            "confirm",
            "dry-run",
            "plan",
            "json",
            "offline",
            "non-interactive",
          ].includes(k),
      ))
  )
    return rejectArguments(
      `Preview ${raw} first, then repeat with --execute. --confirm DIGEST is optional there.`,
    );
  if (
    ["encrypt", "identity", "output"].some((k) => v[k] !== undefined) &&
    (duplicateOption || !keyOptions(raw, v))
  )
    return rejectArguments(
      "Use --encrypt with backup create, --identity FILE with backup verify, restore or drill, and --output FILE with backup key create.",
    );
  if (
    v.text !== undefined &&
    (raw !== "knowledge query" ||
      duplicateOption ||
      Object.keys(v).some((k) => ![...local, "text", "kind"].includes(k)))
  )
    return rejectArguments(
      "Use knowledge query --text WORDS with an optional --kind, once each.",
    );
  if (
    (raw === "docs rate" || v.useful !== undefined) &&
    (raw !== "docs rate" ||
      duplicateOption ||
      !v.id ||
      !["yes", "no"].includes(String(v.useful)) ||
      Object.keys(v).some(
        (k) => ![...local, "id", "useful", "dry-run"].includes(k),
      ))
  )
    return rejectArguments("Use docs rate --id CONSULTATION --useful yes|no.");
  if (
    v.mode !== undefined &&
    !["mission autonomy", "maestro autoresume"].includes(raw)
  )
    return rejectArguments("Use --mode with mission autonomy or maestro autoresume.");
  if (/^lesson\b/.test(raw) && (duplicateOption || !validLessonArgs(raw, v)))
    return rejectArguments(
      "Use the documented lesson arguments once. --confirm DIGEST is optional with lesson approve --execute.",
    );
  if (/^decision\b/.test(raw)) {
    try {
      if (duplicateOption || positionals.length !== 2) throw Error();
      parseDecision(raw, v);
    } catch {
      return rejectArguments(
        "Use the documented local advisory arguments once.",
      );
    }
  }
  if (
    /^(mission|checkpoint)\b/.test(raw) &&
    (positionals.length !== 2 || duplicateOption || !validMissionArgs(raw, v))
  ) {
    return {
      status: "BLOCKED" as const,
      reason: "Use the documented mission and checkpoint arguments once.",
    };
  }
  if (
    /^schedule\b/.test(raw) &&
    (duplicateOption || !validScheduleArgs(raw, v))
  )
    return rejectArguments("Use the documented schedule arguments once.");
  if (raw === "setup" || raw.startsWith("config ") || !raw) {
    const allowed = new Set(["non-interactive", "json", "dry-run", "plan"]);
    if (!raw) allowed.add("target");
    if (["setup", "config apply", "config restore"].includes(raw))
      allowed.add("execute");
    if (
      ["setup", "config apply", "config plan", "config validate"].includes(raw)
    )
      allowed.add("config");
    if (["setup", "config apply", "config plan"].includes(raw))
      allowed.add("quick");
    if (
      duplicateOption ||
      Object.keys(v).some((key) => !allowed.has(key)) ||
      (v.config !== undefined && (!String(v.config).trim() || v.quick)) ||
      (v.target !== undefined && !String(v.target).trim())
    )
      return rejectArguments(
        "Use each documented setup or config option once. Choose a profile in the wizard or a reviewed --config file.",
      );
  }
  // Reserve reader namespaces before resolving paths or opening the writer.
  // A misplaced question may have been consumed as an option value.
  const readerCommand =
    asking ||
    assuranceReader(raw) ||
    [
      "agents capabilities",
      "agents recommend",
      "architecture fitness",
      "git worktree-plan",
      "kernel status",
      "observe status",
      "observe review",
      "observe watch",
      "runtime status",
      "mcp serve",
      "session list",
    ].includes(raw);
  const first = tokens.find((t) => t.kind === "positional")?.index ?? Infinity;
  // A leading string option can swallow the verb and expose the remaining
  // words as an unrelated command. Use --name=value for ambiguous values.
  if (
    !readerCommand &&
    tokens.some(
      (t) =>
        t.kind === "option" &&
        t.index < first &&
        t.inlineValue === false &&
        (missionOptions.has(t.value + " " + raw) ||
          (t.value === "git" && /^worktree\b/.test(raw)) ||
          [
            "exchange",
            "runtime",
            "ask",
            "agents",
            "architecture",
            "kernel",
            "maestro",
            "observe",
            "decision",
            "mcp",
            "session",
            "setup",
            "config",
          ].includes(t.value)),
    )
  )
    return rejectArguments(
      "Use --name=value before a command for ambiguous values.",
    );
  if (
    readerCommand ||
    raw === "git" ||
    /^git worktree\b/.test(raw) ||
    (/^observe\b/.test(raw) && !/^observe (timeline|trace)$/.test(raw)) ||
    (/^runtime\b/.test(raw) && !/^runtime (list|health)$/.test(raw)) ||
    (raw !== "agents list" &&
      !agentRun &&
      /^(ask|agents|architecture|kernel|mcp)\b/.test(raw)) ||
    (/^session\b/.test(raw) &&
      !/^session (export-handoff|resume|cancel)$/.test(raw))
  ) {
    const allowed = ["target", "offline", "json", "non-interactive"];
    if (asking)
      allowed.push("preview", "agent", "optimize", "consensus", "budget");
    if (raw === "agents recommend")
      allowed.push("role", "provider", "task", "effort", "critical", "exclude");
    if (assuranceReader(raw)) allowed.push("mission");
    if (raw === "mcp serve") allowed.push("profile", "chat");
    if (raw === "session list")
      allowed.push("profile", "mission", "dry-run", "plan");
    if (
      !readerCommand ||
      positionals.length !== 2 ||
      duplicateOption ||
      (v.target !== undefined && !String(v.target).trim()) ||
      Object.keys(v).some((flag) => !allowed.includes(flag))
    )
      return rejectArguments("Use the documented read-only arguments.");
  }
  if (/^squad\b/.test(raw)) {
    const extra: Record<string, string[]> = {
      "squad show": [],
      "squad draw": ["execute"],
      "squad set": ["file", "execute"],
    };
    const allowed = ["target", "json", "offline", "non-interactive"];
    if (
      !extra[raw] ||
      duplicateOption ||
      (raw === "squad set") !== (v.file !== undefined) ||
      (v.target !== undefined && !String(v.target).trim()) ||
      Object.keys(v).some((k) => ![...allowed, ...extra[raw]].includes(k))
    )
      return rejectArguments("Use squad show, draw or set --file FILE.yaml.");
  }
  if (v.plan) v["dry-run"] = true;
  check(!(v.live && v.local), "Choose one UI mode");
  const isExchange = positionals[0] === "exchange";
  const prefix =
    isExchange && ["registry", "pack"].includes(positionals[1]) ? 3 : 2;
  const command = ["ui", "start"].includes(raw)
    ? "control-center start"
    : isExchange
      ? positionals.slice(0, prefix).join(" ")
      : raw;
  const exchangeRead =
    isExchange &&
    /^exchange (search|info|list|audit|doctor|outdated|validate|registry list|pack export)$/.test(
      command,
    );
  if (isExchange) {
    const term = positionals[prefix];
    if (
      duplicateOption ||
      positionals.length > prefix + 1 ||
      (term !== undefined && (!term.trim() || v.id !== undefined)) ||
      Object.values(v).some(
        (value) => typeof value === "string" && !value.trim(),
      )
    )
      return rejectArguments(
        "Supply one package selector and each Exchange option once.",
      );
    if (exchangeRead) {
      const allowed = new Set([
        "target",
        "offline",
        "json",
        "non-interactive",
        "plan",
        "dry-run",
      ]);
      if (/^exchange (search|info|list|outdated)$/.test(command))
        for (const filter of ["kind", "origin", "channel"]) allowed.add(filter);
      if (/^exchange (search|info|validate)$/.test(command)) allowed.add("id");
      if (command === "exchange validate") {
        allowed.add("all");
        allowed.add("channel");
      }
      const selector = term ?? v.id;
      if (
        (selector !== undefined && (!allowed.has("id") || v.all)) ||
        (command === "exchange info" && selector === undefined) ||
        Object.keys(v).some((key) => !allowed.has(key))
      )
        return rejectArguments(
          "Use the documented read-only Exchange arguments.",
        );
    }
  }

  return {
    command,
    raw,
    flags: v,
    options: {
      ...v,
      project: projects,
      dry: !!v["dry-run"],
      execute: !!v.execute,
    },
    option: (name: string, fallback = "") => String(v[name] ?? fallback),
    positionals,
    prefix,
    readerCommand,
    exchangeRead,
    isExchange,
    asking,
  };
}
export type Invocation = Extract<
  ReturnType<typeof parseInvocation>,
  { command: string }
>;
