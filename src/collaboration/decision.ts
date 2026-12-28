import { check, id } from "../policies/files.js";

export const questions = new Map([
  ["architecture", "Which architecture constraint needs review for this task?"],
  ["database", "Which data boundary needs review before this task proceeds?"],
  ["product", "Which acceptance criterion needs clarification?"],
  ["security", "Which permission needs independent security review?"],
  ["integration", "Which interface contract needs clarification?"],
  ["platform", "Which runtime constraint needs clarification?"],
]);

type Flags = Record<string, string | boolean | undefined>;
export function parseDecision(command: string, flags: Flags) {
  const allowed = ["target", "json", "non-interactive", "offline", "mission"];
  const value = (key: string) => {
    const v = flags[key];
    check(typeof v === "string" && !!v.trim(), "Missing value");
    return v as string;
  };
  if (flags.target !== undefined) value("target");
  const mission = id(value("mission"));
  check(mission.length <= 32, "Invalid mission");
  const execute = flags.execute === true;
  const hex = (key: string) => {
    const v = value(key);
    check(/^[a-f0-9]{64}$/.test(v), "Invalid reference");
    return v;
  };
  function finish<T>(input: T, ...keys: string[]) {
    check(
      Object.keys(flags).every((k) => allowed.includes(k) || keys.includes(k)),
      "Unexpected option",
    );
    return { ...input, mission, execute };
  }
  switch (command) {
    case "decision status":
    case "decision inbox":
      return finish({
        kind: "inbox" as const,
        summary: command === "decision status",
      });
    case "decision inspect":
      return finish({ kind: "inspect" as const, id: hex("id") }, "id");
    case "decision request": {
      const task = id(value("task")),
        topic = value("topic");
      check(questions.has(topic), "Invalid topic");
      return finish(
        {
          kind: "request" as const,
          task,
          topic,
          digest: execute ? hex("digest") : null,
        },
        "task",
        "topic",
        ...(execute ? ["digest", "execute"] : ["dry-run"]),
      );
    }
    case "decision respond": {
      const action = value("action");
      check(
        execute &&
          value("version") === "1" &&
          ["clarify", "defer", "abstain"].includes(action),
        "Invalid advisory action",
      );
      return finish(
        { kind: "respond" as const, id: hex("id"), action },
        "action",
        "id",
        "version",
        "execute",
      );
    }
    default:
      throw Error("Unknown decision command");
  }
}
export type DecisionCommand = ReturnType<typeof parseDecision>;
