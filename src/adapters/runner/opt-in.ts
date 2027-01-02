import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  checkProperties,
  checkSettings,
  type CheckSettings,
} from "../../delivery/check-settings.js";
import { lazySchema } from "../../policies/schema.js";
import {
  chatClients,
  chatMinutes,
  type ChatClient,
} from "../../domain/chat.js";
import { agentOptIn as optInFile } from "../../domain/execution.js";
import { loadBytes, type Data } from "../../domain/record.js";
import {
  digest,
  readBounded,
  safe,
  unchangedFile,
} from "../../policies/files.js";
import { isProtected } from "../../policies/protected.js";
import { boundaries, type AgentProgram } from "./programs.js";

const scopePath = "^[A-Za-z0-9_][\\w.-]*(?:/[A-Za-z0-9_][\\w.-]*)*$";
// A pattern, a negation or a relative step would silently protect nothing.
// Brackets stay: they are ordinary in route folder names.
const protectedEntry =
  "^(?!!)(?:(?!\\.{1,2}(?:/|$))[^/\\\\*?{}\\p{C}]+(?:/(?!$)|$))+$";
const model = {
  type: "object",
  additionalProperties: false,
  required: ["model"],
  properties: {
    model: { type: "string", pattern: "^[A-Za-z0-9][\\w.-]{0,63}$" },
    // Accepts a program that cannot stop itself at the call ceiling.
    allowUncapped: { type: "boolean" },
  },
};
// Every chat is named. Absent or empty, the settings are refused.
const chat = {
  type: "object",
  additionalProperties: false,
  required: ["clients"],
  properties: {
    clients: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: chatClients },
    },
    maxMinutes: { type: "integer", minimum: 1, maximum: chatMinutes.max },
  },
};
const optInSchema = lazySchema({
  type: "object",
  additionalProperties: false,
  required: [
    "version",
    "enabled",
    "data",
    "totalUsd",
    "perCallUsd",
    "maxWallMs",
    "maxOutputBytes",
    "paths",
    "require",
    "agents",
  ],
  properties: {
    version: { const: 1 },
    enabled: { type: "boolean" },
    // The provider receives the committed files. Only synthetic data for now.
    data: { const: "SYNTHETIC" },
    totalUsd: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
    perCallUsd: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
    maxWallMs: { type: "integer", minimum: 1000, maximum: 300000 },
    maxOutputBytes: { type: "integer", minimum: 1024, maximum: 16777216 },
    paths: {
      type: "array",
      minItems: 1,
      maxItems: 32,
      items: { type: "string", maxLength: 200, pattern: scopePath },
    },
    // Adds to the built-in protected paths. It cannot remove one.
    protect: {
      type: "array",
      maxItems: 64,
      items: { type: "string", maxLength: 200, pattern: protectedEntry },
    },
    require: {
      type: "array",
      uniqueItems: true,
      items: { type: "string", enum: [...boundaries] },
    },
    agents: {
      type: "object",
      additionalProperties: false,
      properties: { claude: model, codex: model, chat },
    },
    // Text from the journal that may go to the provider. Off unless stated.
    context: {
      type: "object",
      additionalProperties: false,
      properties: {
        decisions: { type: "boolean" },
        lessons: { type: "boolean" },
        // Lets an agent suggest a lesson. The operator decides about it.
        proposals: { type: "boolean" },
      },
    },
    // Commands that check a delivery. The agent can never supply them.
    ...checkProperties,
  },
});
export interface OptIn {
  // What the operator states about the content of the project.
  data: string;
  totalMicroUsd: number;
  perCallMicroUsd: number;
  maxWallMs: number;
  maxOutputBytes: number;
  paths: string[];
  protect: string[];
  require: (typeof boundaries)[number][];
  agents: Partial<
    Record<AgentProgram["id"], { model: string; allowUncapped?: boolean }>
  >;
  // Null: no task may go to the chat of an editor.
  chat: { clients: ChatClient[]; maxMinutes: number } | null;
  context: { decisions: boolean; lessons: boolean; proposals: boolean };
  // Null: no delivery can become ready.
  delivery: CheckSettings | null;
  digest: string;
}
// For a call that must not receive or ask for any text of the journal.
export const noJournalText = {
  decisions: false,
  lessons: false,
  proposals: false,
};
export const micro = (value: number) => Math.round(value * 1e6);

// Returns the limits that the project states, or the reason to refuse them.
export function optIn(root: string, authorize?: () => void): OptIn | string {
  const file = safe(root, optInFile);
  if (!existsSync(file)) return "PROJECT_OPT_IN_MISSING";
  const stat = lstatSync(file, { bigint: true });
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    stat.uid !== BigInt(uid) ||
    stat.mode & 0o022n ||
    !stat.isFile() ||
    stat.nlink !== 1n
  )
    return "PROJECT_OPT_IN_UNTRUSTED";
  // Early refusals only. The operator consent outside the project is what stops
  // a cloned repository from authorizing spending.
  if (
    [".squadron", ".squadron/policies"].some((dir) =>
      lstatSync(join(root, dir, ".git"), { throwIfNoEntry: false }),
    )
  )
    return "PROJECT_STATE_FROM_REPOSITORY";
  authorize?.();
  const listed = spawnSync(
    "/usr/bin/git",
    ["ls-files", "--stage", "-z", "--", ".squadron"],
    {
      cwd: root,
      timeout: 4000,
      env: { PATH: "/usr/bin:/bin", GIT_OPTIONAL_LOCKS: "0" },
    },
  );
  authorize?.();
  if (
    listed.status !== 0 ||
    listed.stdout
      .toString("utf8")
      .split("\0")
      .some(
        (row) => row.startsWith("160000 ") || row.endsWith("\t" + optInFile),
      )
  )
    return "PROJECT_OPT_IN_TRACKED_OR_NO_REPOSITORY";
  // Consent covers the exact bytes interpreted below, even during a rewrite.
  const bytes = readBounded(file, 16_000_000, stat);
  const value = loadBytes(bytes);
  if (!optInSchema(value)) return "PROJECT_OPT_IN_INVALID";
  const v = value as Data;
  const { checks, dependencies } = v;
  const delivery = checkSettings({ checks, dependencies: dependencies ?? [] });
  if (!delivery && (checks ?? dependencies)) return "PROJECT_OPT_IN_INVALID";
  if (!v.enabled) return "PROJECT_OPT_IN_DISABLED";
  const { chat, ...agents } = v.agents;
  if (
    !unchangedFile(
      stat,
      lstatSync(file, { bigint: true, throwIfNoEntry: false }),
    )
  )
    return "PROJECT_OPT_IN_UNTRUSTED";
  return {
    ...(v as Pick<
      OptIn,
      "data" | "maxWallMs" | "maxOutputBytes" | "paths" | "require"
    >),
    agents,
    chat: chat ? { maxMinutes: chatMinutes.default, ...chat } : null,
    context: {
      ...noJournalText,
      ...v.context,
    },
    protect: v.protect ?? [],
    delivery,
    totalMicroUsd: micro(v.totalUsd),
    perCallMicroUsd: micro(v.perCallUsd),
    digest: digest(bytes),
  };
}

export const inScope = (path: string, limits: OptIn) =>
  new RegExp(scopePath).test(path) &&
  !isProtected(path, limits.protect) &&
  limits.paths.some((c) => path === c || path.startsWith(c + "/"));
