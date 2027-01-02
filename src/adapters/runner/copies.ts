import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isGuided, outOfTime, type ChatTools } from "../../domain/chat.js";
import { agentMarginMs } from "../../domain/execution.js";
import type { Data } from "../../domain/record.js";
import { check, digest, safe } from "../../policies/files.js";
import { escaped } from "./execution.js";
import { active, type RunLedger } from "./ledger.js";
import { scopeState } from "./sandbox.js";
import { startingFiles } from "./sources.js";
import { SourceDenied } from "../../maestro/source.js";
import type { Entry } from "./usage.js";
import {
  files,
  restoreAccess,
  Worktree,
  type Change,
  type Item,
} from "./workspace.js";

// The separate working copies of one project. A copy belongs to one run, and a
// run ID is used once, so a late owner can never reach the copy of another run.
// The run record is the lease: there is no second one that could disagree.

export type Holder = "HELD" | "EXPIRED" | "LEFT_BEHIND" | "UNKNOWN";

// Expiry frees nothing by itself. A living owner may still write.
export function holder(
  entries: Entry[],
  directory: string,
  expires: number | null,
  spec: Data = {},
): Holder {
  // No process of Squadron works in the copy of a chat. Its record and the clock
  // decide, and only a release ends an expired one.
  if (isGuided(spec))
    return spec.status !== "RESERVED"
      ? "LEFT_BEHIND"
      : outOfTime(spec)
        ? "EXPIRED"
        : "HELD";
  const scope = scopeState(join(directory, "workspace"));
  if (entries.some(active) || scope === "ACTIVE")
    return expires !== null && Date.now() > expires ? "EXPIRED" : "HELD";
  return scope === "UNKNOWN" || !entries.length ? "UNKNOWN" : "LEFT_BEHIND";
}

const expiryOf = (spec: Data) => {
  const { reservedAt, wallMs, expiresAt } = spec;
  const at = isGuided(spec)
    ? Date.parse(expiresAt)
    : Date.parse(reservedAt) + Number(wallMs) + agentMarginMs;
  return Number.isFinite(at) ? at : null;
};

const advice: Record<Holder, (run: string) => string> = {
  HELD: () => "Its run is working. Wait for it",
  EXPIRED: () =>
    "Its owner is past its time and still alive. Let it record the result, or end that process first",
  LEFT_BEHIND: (run) => "agents clean --id " + run,
  UNKNOWN: () =>
    "No run or no process state is known for it. Review the directory yourself",
};

// `directory` gives the place of one run. Its parent holds those of the project.
function survey(ledger: RunLedger, directory: (run: string) => string) {
  const place = dirname(directory("run"));
  const present = lstatSync(place, { throwIfNoEntry: false })
    ? readdirSync(place).filter((run) => Worktree.leftover(join(place, run)))
    : [];
  const { entries } = ledger.spending();
  const working = [...entries.values()]
    .filter(active)
    .flatMap(({ run }) => run ?? []);
  const chats = ledger
    .specs()
    .filter((spec) => isGuided(spec) && spec.status === "RESERVED")
    .map(({ run }) => String(run));
  return [...new Set([...present, ...working, ...chats])].sort().map((run) => {
    const known = ledger.matching(run).map(({ entry }) => entry);
    const spec = ledger.find(run) ?? {};
    const expires = expiryOf(spec);
    const state = holder(known, directory(run), expires, spec);
    return {
      // Only a directory that Squadron did not create can change here.
      run: escaped(run),
      state,
      mission: known[0]?.mission ?? null,
      task: known[0]?.task ?? null,
      agent: known[0]?.agent ?? null,
      owner: known[0]?.owner ?? null,
      reservedAt: known[0]?.at ?? null,
      expiresAt: expires === null ? null : new Date(expires).toISOString(),
      baseRevision: spec.baseRevision ?? null,
      directory: join(place, escaped(run), "workspace"),
      present: present.includes(run),
      next:
        isGuided(spec) && state !== "LEFT_BEHIND"
          ? "Its chat may still work. To end that: agents release --id " + run
          : advice[state](run),
      place: join(place, run),
    };
  });
}

export const listCopies = (...of: Parameters<typeof survey>) =>
  survey(...of).map(({ place: _, ...copy }) => copy);

// Disk space of these directories. Null if a part of them cannot be read.
function diskBytes(paths: string[]) {
  const { status, stdout } = spawnSync(
    "/usr/bin/du",
    ["--summarize", "--total", "--block-size=1", "--", ...paths],
    {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      timeout: 5000,
    },
  );
  const total = /(\d+)\ttotal\n$/.exec(stdout ?? "")?.[1];
  return status === 0 && total ? Number(total) : null;
}

export const unknownCopies = {
  keptCopies: { count: null, bytes: null, next: "agents copies" },
};

// What the status views say about copies that nobody works in. Nothing removes
// them and nothing limits how many there are.
export function keptCopies(
  ledger: RunLedger,
  directory: (run: string) => string,
  mission?: string,
) {
  try {
    const kept = survey(ledger, directory).filter(
      (copy) =>
        copy.present &&
        ["LEFT_BEHIND", "UNKNOWN"].includes(copy.state) &&
        (mission === undefined || copy.mission === mission),
    );
    if (!kept.length) return {};
    const bytes = diskBytes(kept.map(({ place }) => place));
    return {
      keptCopies: { count: kept.length, bytes, next: "agents copies" },
    };
  } catch {
    return unknownCopies;
  }
}

function compare(before: Map<string, Item>, after: Map<string, Item>) {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  return paths.flatMap((path): (Change & { mark: string })[] => {
    const old = before.get(path),
      now = after.get(path);
    if (old?.kind === now?.kind && old?.mark === now?.mark) return [];
    const change = !old ? "ADDED" : now ? "MODIFIED" : "DELETED";
    return [{ path, change, mark: now ? now.kind + now.mark : "" }];
  });
}

// The files of Squadron in the copy of a chat, also of a change that stopped.
const recordedTools = ({ tools, change }: Data): ChatTools[] =>
  [tools, change?.from, change?.to].filter((t) => !!t);

// What a copy holds beyond its starting point. Null if that cannot be told,
// which never means that it holds nothing.
export function uncommitted(
  project: string,
  data: string,
  directory: (run: string) => string,
  spec: Data | undefined,
  authorize?: () => void,
) {
  try {
    check(spec?.context && spec.baseRevision, "No recorded starting point");
    const accepted = (spec.inputs ?? []).map(({ run, diffDigest }: Data) => {
      const bytes = readFileSync(
        safe(directory(run), join(directory(run), "changes.diff")),
      );
      check(digest(bytes) === diffDigest, "Accepted diff changed");
      return bytes;
    });
    const { reach, files: offered } = spec.context;
    const before = startingFiles(
      ...([project, data, spec.baseRevision, accepted] as const),
      reach === "commit" ? undefined : offered.map((f: Data) => f.path),
      authorize,
    );
    const path = join(directory(spec.run), "workspace");
    // Incomplete, so no chat ever saw it.
    if (isGuided(spec) && !Worktree.copied(directory(spec.run)))
      return { changes: [], digest: digest("[]") };
    check(lstatSync(path).isDirectory(), "Not a working copy");
    restoreAccess(path);
    const after = files(path, undefined, { whole: true });
    if (isGuided(spec)) {
      // The copy had no repository, and this reading leaves one out.
      check(
        !lstatSync(join(path, ".git"), { throwIfNoEntry: false }),
        "Repository of the chat",
      );
      for (const tools of recordedTools(spec))
        if (after.get(tools.path)?.mark.slice(1) === tools.digest)
          after.delete(tools.path);
    }
    // Its content has no digest, so a later change of it would not be seen.
    check(
      ![...after.values()].some(({ kind }) => kind === "other"),
      "Not comparable",
    );
    const changes = compare(before, after);
    return { changes, digest: digest(JSON.stringify(changes)) };
  } catch (error) {
    if (error instanceof SourceDenied) throw error;
    return null;
  }
}
