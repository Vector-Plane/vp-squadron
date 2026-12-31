import { randomUUID } from "node:crypto";
import { storable, type Data } from "../domain/record.js";
import type { Lease } from "../domain/journal.js";
import { audit, decide } from "../governance/index.js";
import type { Journal } from "../storage/journal.js";
import { draw } from "./names.js";

export const areas = [
  "FRONT_END",
  "BACK_END",
  "QA",
  "DATA",
  "INFRA",
  "DOCS",
  "GENERALIST",
] as const;
export type Area = (typeof areas)[number];
export interface Member {
  // Never given to another person.
  id: string;
  name: string;
  area: Area;
  // Written by the owner for the plate. It says nothing about capability.
  title: string;
}
// How the squad is presented. No permission, route or decision reads it.
export interface Squad {
  name: string;
  operator: { title: string };
  members: Member[];
}
export const identityPath = "operations/squad/identity.yaml";
export const mostMembers = 12;

export class SquadRefusal extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 409 = 400,
  ) {
    super(message);
  }
}
function accept(ok: unknown, message: string): asserts ok {
  if (!ok) throw new SquadRefusal(message);
}
const only = (value: unknown, keys: string[]): value is Data =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((k) => keys.includes(k));
const memberId = /^p[1-9]\d{0,3}$/;

function text(value: unknown, most: number, what: string) {
  const shown =
    typeof value === "string"
      ? value.normalize("NFC").replace(/^ +| +$/g, "")
      : "";
  // Characters that nobody sees could leave a plate blank or make two names
  // look the same. Many marks on one letter would cover what is around it.
  accept(
    [...shown].length <= most &&
      !/\p{Default_Ignorable_Code_Point}|\p{M}{4}/u.test(shown) &&
      /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'’-]*$/u.test(shown),
    `${what}: use 1 to ${most} letters, numbers, spaces, periods, hyphens or apostrophes.`,
  );
  return shown;
}

// `next` gives an ID to a member that has none.
function squadOf(value: unknown, next: () => string): Squad {
  accept(
    only(value, ["name", "operator", "members"]) &&
      only(value.operator, ["title"]) &&
      Array.isArray(value.members),
    "Use name, operator.title and members.",
  );
  const members = (value.members as unknown[]).map((m): Member => {
    accept(
      only(m, ["id", "name", "area", "title"]) &&
        (m.id === undefined ||
          (typeof m.id === "string" && memberId.test(m.id))),
      "Each member has a name, an area and an optional title.",
    );
    accept(
      areas.includes(m.area),
      "Use one of these areas: " + areas.join(", "),
    );
    return {
      id: m.id ?? next(),
      name: text(m.name, 20, "Member name"),
      area: m.area,
      title:
        m.title === undefined || m.title === ""
          ? ""
          : text(m.title, 24, "Plate title"),
    };
  });
  accept(
    members.length >= 1 && members.length <= mostMembers,
    `Use 1 to ${mostMembers} members.`,
  );
  for (const key of ["id", "name"] as const)
    accept(
      new Set(members.map((m) => m[key].toLowerCase())).size === members.length,
      "Two members have the same " + key + ".",
    );
  const squad = {
    name: text(value.name, 24, "Squad name"),
    operator: { title: text(value.operator.title, 24, "Operator title") },
    members,
  };
  accept(storable(squad), "This looks like a password or key.");
  return squad;
}

const start: Area[] = [
  ...(["FRONT_END", "BACK_END", "BACK_END", "QA"] as const),
  ...(["DATA", "INFRA", "DOCS", "GENERALIST"] as const),
];
// Until someone chooses, the squad follows from the first event. So reading
// records nothing, and the same history gives the same squad anywhere.
export function firstSquad({ events }: Pick<Journal, "events">): Squad {
  const drawn = draw(events[0]?.spec.digest ?? "");
  return {
    name: drawn.name,
    operator: { title: "Tech Lead" },
    members: start.map((area, i) => ({
      ...{ id: "p" + (i + 1), name: drawn.people[i] },
      ...{ area, title: "" },
    })),
  };
}
// A record from elsewhere can have another form. It must not close the page.
export function recorded(spec: Data): Squad | null {
  try {
    return squadOf(spec.value, () => {
      throw new SquadRefusal("Missing ID");
    });
  } catch {
    return null;
  }
}
export function identity(db: Pick<Journal, "events" | "records">) {
  const record = db.records.get(identityPath);
  return {
    version: record?.metadata.version ?? 0,
    squad: (record && recorded(record.spec)) ?? firstSquad(db),
  };
}

function highestId(db: Pick<Journal, "events">) {
  let highest = start.length;
  for (const { spec } of db.events)
    if (spec.path === identityPath)
      for (const { id } of recorded(spec.record.spec)?.members ?? [])
        highest = Math.max(highest, Number(id.slice(1)));
  return highest;
}
// What a save would record.
export function proposed(db: Pick<Journal, "events">, value: unknown) {
  const highest = highestId(db);
  let last = highest;
  const squad = squadOf(value, () => "p" + ++last);
  const given = (value as Data).members as Data[];
  accept(
    given.every((m) => m.id === undefined || Number(m.id.slice(1)) <= highest),
    "A member has an ID that no one had. Leave it out for a new member.",
  );
  return squad;
}

export const newDraw = () => draw(randomUUID());
export function redrawn(squad: Squad): Squad {
  const { name, people } = newDraw();
  return {
    ...squad,
    name,
    members: squad.members.map((m, i) => ({ ...m, name: people[i] })),
  };
}

// `lease` belongs to a mission that this process runs.
export function saveSquad(
  db: Journal,
  version: unknown,
  value: unknown,
  lease?: Lease,
) {
  const before = identity(db);
  const squad = proposed(db, value);
  const decision = decide(db, "report.write", "squad");
  if (decision.decision !== "ALLOW")
    throw new SquadRefusal(
      "The project policy does not allow this change.",
      403,
    );
  if (version !== before.version)
    throw new SquadRefusal("The squad changed meanwhile. Load it again.", 409);
  if (JSON.stringify(squad) === JSON.stringify(before.squad))
    return { status: "UNCHANGED", ...before };
  const writer = db.writerStatus();
  if (!lease && writer && writer.expires > Date.now())
    throw new SquadRefusal(
      "Another program runs a mission now. Save again when it ends.",
      409,
    );
  db.commit(
    [
      audit(db, decision),
      db.change(
        identityPath,
        "Operation",
        "squad-identity",
        { version: 1, steps: ["save"], value: squad },
        "SQUAD_UPDATED",
      ),
    ],
    lease,
  );
  return { status: "RECORDED", ...identity(db) };
}
