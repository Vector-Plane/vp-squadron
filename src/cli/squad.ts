import type { Data } from "../domain/record.js";
import { mayInspect } from "../control-api/state.js";
import { enforce } from "../governance/index.js";
import { recorded } from "../maestro/steady.js";
import { check } from "../policies/files.js";
import {
  identity,
  proposed,
  redrawn,
  saveSquad,
  SquadRefusal,
} from "../squad/identity.js";
import type { Journal } from "../storage/journal.js";

const keep =
  "Another draw gives other names, also with --execute. To record these, save version and squad in .squadron/squad.yaml and use squad set --file .squadron/squad.yaml --execute";

export function squadCommand(
  db: Journal,
  command: string,
  { execute, input }: { execute: boolean; input: () => Data },
) {
  // The page asks for the same before it shows or changes the squad.
  const inspect = () => {
    const { policyHash } = enforce(db, "mission.inspect", "journal");
    check(mayInspect(db), "Aggregate access restricted by policy");
    return policyHash;
  };
  const policy = inspect();
  if (command === "squad show") {
    const view = recorded(db, () => {
      const { version, squad } = identity(db);
      return { status: version ? "CHOSEN" : "DRAWN", version, squad };
    });
    check(inspect() === policy, "Stale policy");
    return view;
  }
  const { version, squad } = identity(db);
  try {
    const wanted: Data =
      command === "squad draw" ? { version, squad: redrawn(squad) } : input();
    if (Object.keys(wanted).some((k) => !["version", "squad"].includes(k)))
      throw new SquadRefusal("Use only version and squad in the file.");
    return execute
      ? saveSquad(db, wanted.version, wanted.squad)
      : {
          status: "DRY_RUN",
          version: wanted.version,
          squad: proposed(db, wanted.squad),
          ...(command === "squad draw" ? { next: keep } : {}),
        };
  } catch (error) {
    if (error instanceof SquadRefusal)
      return { status: "BLOCKED", reason: error.message };
    throw error;
  }
}
