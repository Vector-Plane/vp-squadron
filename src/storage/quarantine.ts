import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hideFromGit } from "./private-folder.js";
import type { Entry } from "../domain/record.js";
import { check, safe } from "../policies/files.js";
import {
  type Custody,
  importCustody,
  type ImportKind,
  type Marker,
  markerFile,
  markerTarget,
} from "../recovery/inspect.js";

export { importCustody };

const next =
  "Reads stay available. Review squadron recovery release before any write.";
const taken =
  "Another import already holds this target. Review squadron recovery release. If it reports an incomplete import or a conflict, use a new checkout or empty target";
const unusable =
  "Preserve this copy and import again into a new empty target. Never edit or move the marker.";

function persist(path: string) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export const heldCustody = (root: string) => {
  const held = importCustody(root);
  return held && { custody: held.status };
};

// Held only by the importer that published the marker and by a release.
export class ImportPermit {
  constructor(
    readonly marker: Marker,
    readonly digest: string,
  ) {}
  matches(events: readonly Entry[]) {
    const { sequence, head } = this.marker.source;
    return (
      events.length >= sequence && events[sequence - 1].spec.digest === head
    );
  }
}

export function refusal(custody: Custody) {
  return custody.status === "QUARANTINED"
    ? {
        status: "BLOCKED",
        reason: "IMPORT_QUARANTINED",
        next,
      }
    : {
        status: "BLOCKED",
        reason: "IMPORT_CUSTODY_UNREADABLE",
        next: unusable,
      };
}

export function admitWriter(root: string, permit?: ImportPermit) {
  const custody = importCustody(root);
  if (!custody) {
    check(!permit, "Import custody disappeared. Preserve and review this copy");
    return;
  }
  check(
    custody.status === "QUARANTINED",
    "Import custody marker is unreadable or belongs to another target. " +
      unusable,
  );
  check(
    permit?.digest === custody.digest,
    "Project is quarantined after an import. " + next,
  );
}

export function reviewPermit(root: string) {
  const custody = importCustody(root);
  check(custody?.status === "QUARANTINED", "No readable import custody");
  return new ImportPermit(custody.marker, custody.digest);
}

function publish(root: string, marker: Marker) {
  // Linking a complete file fails if another import published first.
  const file = join(root, markerFile);
  const draft = file + "." + marker.importId + ".tmp";
  writeFileSync(draft, JSON.stringify(marker), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  try {
    linkSync(draft, file);
  } catch (error) {
    check(!existsSync(file), taken);
    throw error;
  } finally {
    unlinkSync(draft);
  }
}

// Publishes custody before the importer creates a database, pin or extension.
export function beginImport(
  root: string,
  kind: ImportKind,
  events: readonly Entry[],
) {
  check(process.getuid, "Import custody requires a POSIX host");
  const folder = safe(root, ".squadron");
  const source = {
    sequence: events.length,
    head: String(events.at(-1)?.spec.digest),
  };
  const held = importCustody(root);
  if (held) {
    // Only an in-place runbook restore can continue its own interrupted import.
    if (held.status === "QUARANTINED" && kind === "runbook") {
      const permit = new ImportPermit(held.marker, held.digest);
      if (
        held.marker.kind === kind &&
        held.marker.source.sequence === source.sequence &&
        permit.matches(events)
      ) {
        admitWriter(root, permit);
        hideFromGit(root, true);
        return permit;
      }
    }
    check(held.status !== "QUARANTINED", taken);
    admitWriter(root);
  }
  const database = safe(root, ".squadron/state.sqlite");
  const absent = () =>
    check(!existsSync(database), "Database exists. Use reconcile");
  absent();
  if (kind !== "runbook" || !existsSync(folder))
    mkdirSync(folder, { mode: 0o700 });
  // Cover the custody marker itself, before publishing any import metadata.
  admitWriter(root);
  hideFromGit(root, true);
  persist(root);
  const marker: Marker = {
    version: 1,
    state: "QUARANTINED",
    importId: randomUUID(),
    kind,
    createdAt: new Date().toISOString(),
    target: markerTarget(root),
    source,
  };
  publish(root, marker);
  const permit = reviewPermit(root);
  try {
    // Another import may have finished and been released since the first check.
    absent();
  } catch (error) {
    endCustody(root, permit);
    throw error;
  }
  persist(folder);
  return permit;
}

export function endCustody(root: string, permit: ImportPermit) {
  admitWriter(root, permit);
  unlinkSync(join(root, markerFile));
  persist(safe(root, ".squadron"));
}
