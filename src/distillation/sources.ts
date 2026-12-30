import {
  requestId,
  requestOf,
  requestPath,
  successors,
} from "../assurance/history.js";
import { deliveries, grantPath } from "../domain/delivery.js";
import type { Data, Entry } from "../domain/record.js";
import { specOf, type History } from "./family.js";

const inventory = "discovery/inventory.yaml";
// The recorded inventory, while it differs from the plan of an open mission.
export function movedInventory({ records, events }: History, name: string) {
  const plan = records.get("missions/" + name + "/mission.yaml")?.spec;
  const now = records.get(inventory)?.spec;
  if (!plan || !now || plan.state === "FINISHED") return undefined;
  return now.revision === plan.revision && now.fingerprint === plan.fingerprint
    ? undefined
    : events.findLast((e) => e.spec.path === inventory);
}
const released = (history: History) =>
  history.events.findLast((e) => e.spec.action === "CUSTODY_RELEASED");

// Every event that the summary of this mission depends on. One that no family
// describes is reported as unknown.
export function eventsOf(history: History, name: string): Entry[] {
  const { records, events } = history;
  const own = [
    "requirements/" + name + ".yaml",
    ...["budgets", "drift", "autonomy"].map(
      (part) => "operations/" + part + "/" + name + ".yaml",
    ),
  ];
  const request = requestOf(records, name);
  const origin = request?.supersedes?.change;
  const refs = new Set(
    (request?.requirements ?? []).map((r: Data) => r.decisionRef),
  );
  // Changes of the request, and the change that created it.
  const targets = new Set([requestId(name)]);
  for (const [path, { kind, metadata, spec }] of records)
    if (
      kind === "Change" &&
      path.startsWith("requirements/changes/") &&
      (spec.target === requestId(name) || metadata.id === origin)
    )
      targets.add(metadata.id);
  const linked = ({ path, record: { kind, metadata, spec } }: Data) =>
    kind === "Change"
      ? path.startsWith("requirements/") &&
        (targets.has(metadata.id) ||
          (targets.has(spec.target) &&
            (spec.target !== origin || spec.successor?.mission === name)))
      : kind === "ADR" && refs.has(metadata.id);
  const lessonOf = ({ origin }: Data) =>
    origin?.kind === "mission"
      ? origin.id === name
      : origin?.kind === "run" &&
        records.get("operations/agent-runs/" + origin.id + ".yaml")?.spec
          .mission === name;
  // A revoked approval names no mission.
  const grants = deliveries(records)
    .filter(({ delivery }) => delivery.mission === name)
    .map(({ id }) => grantPath(id));
  const next = successors(records, name).map(requestPath);
  const places = new Set([...own, ...next, ...grants]);
  const single = new Set([movedInventory(history, name), released(history)]);
  return events.filter(
    (event) =>
      event.spec.path.startsWith("missions/" + name + "/") ||
      places.has(event.spec.path) ||
      specOf(event).mission === name ||
      specOf(event).inspects?.mission === name ||
      linked(event.spec) ||
      (event.spec.path.startsWith("operations/schedules/") &&
        specOf(event).last?.mission === name) ||
      (event.spec.path.startsWith("knowledge/lessons/") &&
        lessonOf(specOf(event))) ||
      single.has(event),
  );
}

const folders = new Set([
  "architecture/decisions",
  "discovery",
  "documentation/consultations",
  "governance/approvals",
  "governance/decisions",
  "knowledge/lessons",
  "operations/agent-runs",
  "operations/autonomy",
  "operations/budgets",
  "operations/center",
  "operations/decisions",
  "operations/deliveries",
  "operations/drift",
  "operations/invocations",
  "operations/schedules",
  "requirements",
  "requirements/changes",
  "requirements/decisions",
]);
const roots = new Set(["missions", "operations", "skills", "plugins"]);
for (const folder of folders) roots.add(folder.split("/")[0]);
// Where to look for a record. An imported path can hold any words, so only the
// folders that the product uses are named.
export function folderOf(path: string, name: string) {
  const parts = path.split("/").slice(0, -1);
  const folder = parts.join("/");
  const own = ["", "/checkpoints", "/sessions", "/tasks"];
  if (folders.has(folder) || own.some((p) => folder === "missions/" + name + p))
    return folder;
  return [
    ...parts.slice(0, 1).filter((p) => roots.has(p)),
    "UNLISTED_FOLDER",
  ].join("/");
}

// The events that the header rests on.
export function headerEvents(history: History, name: string): Entry[] {
  const { records, events } = history;
  const paths = [
    "missions/" + name + "/mission.yaml",
    ...(requestOf(records, name) ? [requestPath(name)] : []),
    ...successors(records, name).map(requestPath),
  ];
  return [
    ...paths.map((path) => events.findLast((e) => e.spec.path === path)),
    released(history),
  ].filter((event) => event !== undefined);
}
