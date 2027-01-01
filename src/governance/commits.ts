import { deliveryAt } from "../domain/delivery.js";
import type { ProjectView } from "../domain/journal.js";
import { readsGit, withheld } from "./index.js";

// Apply only to an outbound JSON view. Never use the result as command
// input, journal content or the subject of a digest.
const hexRun = /[0-9a-f]{12,}/gi;
const fullId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export function withoutCommits<T>(
  db: ProjectView,
  answer: T,
  mission?: string,
): T {
  if (readsGit(db, mission)) return answer;
  // Journal digests and Git object IDs can both be 64 hex characters.
  // Gather identities from source records and the view before replacing
  // embedded mentions, including those that precede the named fields.
  const prefixes = new Set<string>();
  const remember = (value: unknown) => {
    if (typeof value === "string" && fullId.test(value))
      prefixes.add(value.slice(0, 12).toLowerCase());
  };
  // A fresh scan may report a revision absent from the planned inventory.
  const rememberDrift = (alert: unknown) => {
    if (
      !alert ||
      typeof alert !== "object" ||
      !("kind" in alert) ||
      alert.kind !== "SOURCE_CHANGED"
    )
      return;
    const { expected, observed } = alert as Record<string, unknown>;
    for (const source of [expected, observed])
      if (source && typeof source === "object" && "revision" in source)
        remember(source.revision);
  };
  for (const [path, record] of db.records) {
    const { kind, spec } = record;
    if (
      kind === "Mission" ||
      kind === "Checkpoint" ||
      kind === "Discovery" ||
      (kind === "Knowledge" && path === "knowledge/source.yaml")
    )
      remember(spec.revision);
    if (kind !== "Operation") continue;
    if (path.startsWith("operations/drift/") && Array.isArray(spec.alerts))
      spec.alerts.forEach(rememberDrift);
    remember(spec.baseRevision);
    remember(spec.startTree);
    const subject = deliveryAt(path, record)?.delivery;
    if (subject) {
      remember(subject.commit);
      remember(subject.base);
      remember(subject.tree);
    }
  }
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(collect);
    if (!value || typeof value !== "object") return;
    const view = value as Record<string, unknown>;
    rememberDrift(view);
    remember(view.baseRevision);
    remember(view.startTree);
    // A dry delivery has its parent but no commit until it is prepared.
    if (
      view.status === "PREVIEW" &&
      view.applied === false &&
      Array.isArray(view.paths) &&
      (typeof view.reverts === "string" || Array.isArray(view.runs))
    )
      remember(view.base);
    // A skill's base is a fingerprint. A checkpoint parent is a record
    // name. Only a delivery identifies its Git parent and tree this way.
    if (typeof view.commit === "string" && fullId.test(view.commit)) {
      remember(view.commit);
      remember(view.base);
      remember(view.parent);
      remember(view.tree);
    }
    if (
      view.type === "PLANNED" &&
      view.project &&
      typeof view.project === "object" &&
      "revision" in view.project
    )
      remember(view.project.revision);
    Object.values(view).forEach(collect);
  };
  collect(answer);
  // Abbreviations can touch other hex characters in free-form text.
  // Inspect each window once, independent of the number of revisions.
  const redact = (text: string) =>
    text.replace(hexRun, (token) => {
      if (token.length === 40) return withheld;
      const hex = token.toLowerCase();
      for (let i = 0; i <= hex.length - 12; i++)
        if (prefixes.has(hex.slice(i, i + 12))) return withheld;
      return token;
    });
  const project = (value: unknown): unknown => {
    if (typeof value === "string") return redact(value);
    if (Array.isArray(value)) return value.map(project);
    if (!value || typeof value !== "object") return value;
    const keys = new Set<string>();
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        const shown = redact(key);
        if (keys.has(shown))
          throw new Error("Git visibility prevents a unique response");
        keys.add(shown);
        return [shown, project(item)];
      }),
    );
  };
  return project(answer) as T;
}
