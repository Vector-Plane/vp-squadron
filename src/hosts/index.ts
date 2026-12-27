import {
  existsSync,
  chmodSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { audit, enforce } from "../governance/index.js";
import { check, digest, id, safe } from "../policies/files.js";
import { Maestro } from "../maestro/index.js";
import { bundle } from "../runbook/index.js";
import type { Data } from "../domain/record.js";
import type { Journal } from "../storage/journal.js";
import { installations, harnesses } from "./discovery.js";
export {
  adapter,
  installations,
  harnesses,
  type HostAdapter,
  type Installation,
  type HostId,
} from "./discovery.js";

export function refreshPlan(db: Journal) {
  const host = enforce(db, "host.read", "installations");
  const harness = enforce(db, "harness.read", "application");
  const runtimes = installations(db.root),
    inventory = harnesses(db.root);
  const old = db.records.get("runtime/hosts.yaml")?.spec.installations ?? [];
  const changes = runtimes
    .filter(
      (row) =>
        old.find((r: Data) => r.id === row.id)?.fingerprint !== row.fingerprint,
    )
    .map((r) => r.id);
  const items = [
    audit(db, host),
    audit(db, harness),
    db.change(
      "runtime/hosts.yaml",
      "HostRecord",
      "host-inventory",
      {
        category: "inventory",
        status: "RECORDED",
        installations: runtimes,
        changes,
        platform: process.platform,
        architecture: process.arch,
        scope: "current process machine",
        observedAt: host.at,
      },
      "HOSTS_SCANNED",
    ),
    db.change(
      "harnesses/index.yaml",
      "HostRecord",
      "harness-inventory",
      {
        category: "harnesses",
        status: "RECORDED",
        harnesses: inventory,
        observedAt: harness.at,
        project: host.project,
        sourceRevision:
          db.records.get("discovery/inventory.yaml")?.spec.revision ??
          "UNKNOWN",
      },
      "HARNESS_SCANNED",
    ),
  ];
  return { items, runtimes, harnesses: inventory, changes };
}

const start = "<!-- squadron:repository-v1 -->";
const content =
  "\n\n" +
  start +
  "\nRead .squadron/SQUADRON.md after local instructions. Inspect runbook/index.yaml before planning. Keep new behavioral scenarios in the authorized sibling harness.\n<!-- /squadron:repository-v1 -->\n";

function managed(db: Journal, host: string, rollback: boolean, apply: boolean) {
  check(
    host === "repository" || host === "claude",
    "Select --id repository (AGENTS.md) or claude (CLAUDE.md)",
  );
  const name = host === "claude" ? "CLAUDE.md" : "AGENTS.md";
  const decision = enforce(
    db,
    rollback ? "host.rollback" : "host.configure",
    name,
  );
  const read = () => {
    const path = safe(db.root, name);
    if (!existsSync(path)) return null;
    const stat = statSync(path);
    check(
      stat.isFile() && stat.size <= 1024 * 1024,
      "Instruction file must be regular and below 1 MiB",
    );
    const bytes = readFileSync(path);
    check(
      isUtf8(bytes) && !bytes.includes(0),
      "Instruction file is not UTF-8 text",
    );
    return { bytes, hash: digest(bytes), mode: stat.mode & 0o777 };
  };
  const original = read(),
    before = original?.hash ?? null;
  const filename = "runtime/managed-" + host + ".yaml",
    old = db.records.get(filename)?.spec;
  const stable = old && ["APPLIED", "ROLLED_BACK"].includes(old.status);
  if (stable && old.status === "APPLIED")
    check(
      before === old.after,
      "Managed file changed. Review edits before rollback",
    );
  if (
    stable &&
    ((rollback && old.status === "ROLLED_BACK") ||
      (!rollback && old.status === "APPLIED"))
  )
    return { status: "UNCHANGED", name };
  const pending = old?.status === "APPLYING";
  if (pending)
    check(
      old.rollback === rollback &&
        (before === old.before || before === old.after),
      "Pending operation differs. Reconcile before changing scope",
    );
  if (rollback)
    check(
      old?.status === "APPLIED" || pending,
      "No managed pointer to roll back",
    );
  const already = pending && before === old.after;
  const prior = pending ? old.prior : rollback ? old!.prior : before;
  const text = original?.bytes.toString() ?? "";
  if (!already) {
    if (rollback) check(text.endsWith(content), "Pointer was edited");
    else
      check(
        !text.includes(start) && !text.includes(".squadron/SQUADRON.md"),
        "An unmanaged pointer exists. Keep the existing instructions",
      );
  }
  const target = already
    ? text
    : rollback
      ? text.slice(0, -content.length)
      : text + content;
  const after = rollback && prior === null ? null : digest(target);
  if (rollback)
    check(
      (prior !== null || target === "") && after === prior,
      "Managed prefix changed",
    );
  if (pending)
    check(after === old.after, "Pending operation no longer reproducible");
  const effect =
    after === null
      ? "remove managed-only file"
      : rollback
        ? "restore unchanged original prefix"
        : before === null
          ? "create managed file"
          : "append one pointer";
  const plan = {
    name,
    host,
    before: pending ? old.before : before,
    after,
    prior,
    rollback,
    effect,
  };
  if (!apply) return { status: "DRY_RUN", ...plan, pointer: content };
  const lease = db.lease(randomUUID(), 30000);
  try {
    const record = (status: string) =>
      db.change(
        filename,
        "HostRecord",
        "managed-" + host,
        { ...plan, category: "managed-pointer", status, fence: lease.fence },
        "POINTER_" + status,
      );
    db.commit([audit(db, decision), record("APPLYING")], lease);
    if (!already) {
      db.heartbeat(lease);
      enforce(db, decision.action, name);
      check(
        (read()?.hash ?? null) === before,
        "Instructions changed during review",
      );
      const file = safe(db.root, name);
      if (after === null) unlinkSync(file);
      else if (!original)
        writeFileSync(file, target, { mode: 0o600, flag: "wx", flush: true });
      else {
        const tmp = safe(db.root, ".squadron/pointer-" + randomUUID());
        writeFileSync(tmp, target, {
          mode: original.mode,
          flag: "wx",
          flush: true,
        });
        try {
          chmodSync(tmp, original.mode);
          check(read()?.hash === before, "Instructions changed during staging");
          db.heartbeat(lease);
          renameSync(tmp, file);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    }
    check(
      (read()?.hash ?? null) === after,
      "Postflight mismatch. Inspect workspace",
    );
    const status = rollback ? "ROLLED_BACK" : "APPLIED";
    db.commit([record(status)], lease);
    return { status, ...plan };
  } finally {
    db.release(lease);
  }
}
export async function hostsCommand(db: Journal, command: string, o: Data = {}) {
  const change = !!o.execute && !o.dry;
  const mission = o.mission;
  if (command.startsWith("session "))
    enforce(db, "mission.inspect", command, { mission });
  const isHarness = command.startsWith("harness ");
  enforce(db, isHarness ? "harness.read" : "host.read", command);
  switch (command) {
    case "host discover":
    case "harness discover": {
      const { items, ...result } = refreshPlan(db);
      if (!o.dry) db.commit(items);
      return { status: o.dry ? "DRY_RUN" : "RECORDED", ...result };
    }
    case "host inspect": {
      const item = installations(db.root).find((x) => x.id === o.id);
      check(item, "Use host list and supply a recognized --id");
      return item;
    }
    case "host configure":
    case "host rollback":
      return managed(db, o.id, command.endsWith("rollback"), change);
    case "host list":
    case "runtime list":
    case "runtime health":
    case "host capabilities":
      return installations(db.root);
    case "host doctor":
    case "host conformance":
      return {
        machine: { os: process.platform, architecture: process.arch },
        invokingEditor: "UNKNOWN",
        handoff: "repository files only",
        runtimes: installations(db.root),
        claims: [
          "Node process version observed",
          "No native session or provider auth checks",
          "Installation candidates require publisher verification before use",
        ],
      };
    case "harness list":
      return harnesses(db.root);
    case "harness inspect":
    case "harness plan":
    case "harness report": {
      const item = harnesses(db.root).find(
        (x) => x.id === (o.id ?? "application"),
      );
      check(item, "Use harness list to select an --id");
      const evidence = [...db.records.values()]
        .filter((r) => r.kind === "Evidence")
        .map((r) => ({
          id: r.metadata.id,
          method: r.spec.method,
          status: r.spec.status,
        }));
      return {
        harness: item,
        mode: "metadata only",
        projectEvidence: evidence,
        plan:
          item.id === "application"
            ? "Confirm mapping, inspect the sibling and its scripts. Run the reviewed sibling CLI on a disposable loopback target. Verify observations separately."
            : "Inspect the listed operations and scope before use.",
      };
    }
    case "session list":
      return [...db.records.values()]
        .filter(
          (r) =>
            r.kind === "Session" &&
            (mission === undefined || r.spec.mission === mission),
        )
        .map((r) => ({
          id: r.metadata.id,
          mission: r.spec.mission,
          state: r.spec.state,
          type: "Squadron",
          native: "UNKNOWN",
        }));
    case "session export-handoff": {
      const key = id(o.id ?? "session-" + db.seq);
      enforce(db, "handoff.export", key);
      return change
        ? bundle(db, key)
        : {
            status: "DRY_RUN",
            key,
            sequence: db.seq,
            classification: "PRIVATE",
          };
    }
    case "session resume": {
      const key = id(o.mission ?? "demo");
      enforce(db, "mission.resume", key, { mission: key });
      const maestro = new Maestro(db, key);
      return change
        ? maestro.run(true)
        : { status: "DRY_RUN", mission: key, state: maestro.status().state };
    }
    case "session cancel":
      return {
        status: "BLOCKED",
        reason:
          "Native cancellation is unavailable. Use mission pause for active local observations.",
      };
    default:
      throw Error("Unknown host or session command");
  }
}
