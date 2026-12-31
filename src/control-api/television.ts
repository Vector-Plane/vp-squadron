import { randomUUID } from "node:crypto";
import { digest } from "../policies/files.js";
import type { Data } from "../domain/record.js";
import type { workbenchView } from "./workbench.js";
import { random } from "./pairing.js";

const most = 3;
const hour = 3600000;
interface Screen {
  id: string;
  startedAt: number;
  expiresAt: number;
  // Chosen at the start, for this session only. The view sends no code yet.
  code: boolean;
  // Elapsed time of the process, so moving the clock back adds no time.
  opened: number;
}

// The only requests that a television may send, whatever other routes exist.
export const forTelevision = (method: string | undefined, url: string) =>
  (method === "GET" && url === "/api/tv-view") ||
  (method === "POST" && url === "/api/logout");

export function televisionRequest(
  body: Data | null,
):
  | { action: "start"; hours: number; code: boolean }
  | { action: "end"; id?: string }
  | null {
  if (!body) return null;
  const { action, hours, code = false, id, ...rest } = body;
  if (Object.keys(rest).length) return null;
  if (action === "start" && id === undefined)
    return Number.isInteger(hours) &&
      hours >= 1 &&
      hours <= 12 &&
      typeof code === "boolean"
      ? { action, hours, code }
      : null;
  return action === "end" &&
    hours === undefined &&
    body.code === undefined &&
    (id === undefined || (typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)))
    ? { action, id }
    : null;
}

// Sessions that can only show the room. They live in memory and nothing renews
// them, so they end with the service. Kept by the digest of their token.
export class Televisions {
  private readonly screens = new Map<string, Screen>();
  // Null when the places are taken.
  open({ hours, code }: { hours: number; code: boolean }) {
    this.expire();
    if (this.screens.size >= most) return null;
    const session = random(),
      id = randomUUID(),
      startedAt = Date.now(),
      expiresAt = startedAt + hours * hour;
    this.screens.set(digest(session), {
      ...{ id, startedAt, expiresAt, code },
      opened: performance.now(),
    });
    return { session, id, code, expiresAt: new Date(expiresAt).toISOString() };
  }
  find(key: string) {
    this.expire();
    return this.screens.get(key);
  }
  keys() {
    this.expire();
    return [...this.screens.keys()];
  }
  list() {
    this.expire();
    return [...this.screens.values()].map(
      ({ id, code, startedAt, expiresAt }) => ({
        ...{ id, code },
        startedAt: new Date(startedAt).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
      }),
    );
  }
  close(key: string) {
    this.screens.delete(key);
  }
  // Without an id, all of them. Returns the keys that ended.
  end(id?: string) {
    const ended = this.keys().filter(
      (key) => id === undefined || this.screens.get(key)!.id === id,
    );
    for (const key of ended) this.screens.delete(key);
    return ended;
  }
  private expire() {
    for (const [key, s] of this.screens)
      if (
        Date.now() >= s.expiresAt ||
        performance.now() - s.opened >= s.expiresAt - s.startedAt
      )
        this.screens.delete(key);
  }
}

type Snapshot = ReturnType<typeof workbenchView>;
export const showsRoom = ({ modules }: Snapshot) =>
  modules.some((m) => m.id === "squad-room");
const code = (v: unknown) =>
  typeof v === "string" && /^[A-Z][A-Z_]{0,31}$/.test(v) ? v : undefined;
const count = (v: unknown) =>
  Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
// Codes, times, counts and tasks of the same mission. What is absent or has
// another form stays out, so no recorded text comes from here.
function facts(
  { since, blocked, waits, checks, attempt }: Data,
  ids: string[],
) {
  const time = typeof since === "string" ? Date.parse(since) : NaN,
    waiting = code(waits?.for),
    [of, passed, failed] = [
      code(checks?.of),
      count(checks?.passed),
      count(checks?.failed),
    ];
  return {
    attempt: count(attempt),
    since: Number.isFinite(time) ? new Date(time).toISOString() : undefined,
    blocked: code(blocked),
    waits: waiting && {
      for: waiting,
      why: code(waits.why),
      by: Array.isArray(waits.by)
        ? ids.filter((id) => waits.by.includes(id)).slice(0, 8)
        : undefined,
    },
    checks:
      of && passed !== undefined && failed !== undefined
        ? { of, passed, failed }
        : undefined,
  };
}
// What the room shows of a mission, field by field, so a new field of the
// snapshot does not reach a television by itself.
export function televisionView(
  { at, sequence, squad, missions }: Snapshot,
  { code, expiresAt }: Screen,
) {
  return {
    ...{ version: 1, code },
    ...{ at, sequence, expiresAt: new Date(expiresAt).toISOString() },
    squad: {
      name: squad.name,
      operator: { title: squad.operator.title },
      members: squad.members.map(({ id, name, area, title, at, former }) => ({
        ...{ id, name, area, title, at, former },
      })),
    },
    missions: missions.map(({ id, state, maxAttempts, tasks }) => {
      const ids = tasks.map((t) => t.id);
      return {
        ...{ id, state, maxAttempts },
        tasks: tasks.map((t) => ({
          ...{ id: t.id, state: t.state, action: t.action },
          ...{ role: t.role, owner: t.owner, depends: t.depends },
          ...{ activeUntil: t.activeUntil, person: t.person, area: t.area },
          ...facts(t, ids),
        })),
      };
    }),
  };
}
