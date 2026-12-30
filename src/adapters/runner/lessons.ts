import { enforce } from "../../governance/index.js";
import type { Sources } from "../../knowledge/context.js";
import { activeLessons } from "../../knowledge/lessons.js";
import type { Journal } from "../../storage/journal.js";
import type { OptIn } from "./opt-in.js";

interface Wanted {
  // The files that the agent receives. Absent: the whole revision.
  offered?: readonly string[];
  // Digests of the lessons that the operator saw. Absent: this is what is shown.
  reviewed?: readonly string[];
}
export type LessonOffer = NonNullable<ReturnType<typeof lessonsFor>>;

// The approved lessons for one call, or null while the opt-in sends none. A
// lesson counts only if the revision still has its files as they were approved.
export function lessonsFor(
  db: Journal,
  { context }: OptIn,
  sources: () => Sources,
  { offered, reviewed }: Wanted,
) {
  if (!context.lessons) return null;
  enforce(db, "docs.read", "lessons");
  let digests: Map<string, string> | undefined;
  const digestOf = (path: string) => {
    digests ??= new Map(sources().files.map((f) => [f.path, f.sha256]));
    return digests.get(path) ?? null;
  };
  const found = activeLessons(db, digestOf, { paths: offered, reviewed });
  const omitted: Record<string, number> = {};
  for (const { reason } of found.omitted)
    omitted[reason] = (omitted[reason] ?? 0) + 1;
  return { sent: found.lessons, omitted, digest: found.digest };
}
